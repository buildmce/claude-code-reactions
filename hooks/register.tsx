import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Reaction } from '../types'

const KEEP = 100
const EMOJIS = ['👍', '❤️', '😕', '❌'] as const
type Emoji = (typeof EMOJIS)[number]

// These go to Claude as soon as they are pressed. They are sent without
// `consent`, so a press never counts as the user approving a risky action.
const INSTANT: Partial<Record<Emoji, string>> = {
  '👍':
    'It means "yes, go ahead": carry on with what that reply proposed. It is not approval to send, post, pay, share or delete anything; ask for those in words. If the reply proposed nothing, answer in a few words.',
  '😕':
    'It means "What? I am confused, explain briefly": say what that reply meant in plainer words, in a few short sentences, starting with the main point. Only explain: do not start or continue anything it proposed.',
  '❌':
    'It means "stop, wrong direction": do not continue with what that reply proposed or started. Undo nothing. Ask one short question about what to change.',
}

const reactions = atom({ plugin: 'reactions', key: 'reactions' } as const, [], {
  shape: 'reactions-1',
})
const finals = atom({ plugin: 'reactions', key: 'finals' } as const, [], {
  shape: 'finals-1',
})

// What the chat shows for a sent press. Claude still reads the full text.
const SHORT: Partial<Record<Emoji, string>> = {
  '👍': '👍 Go ahead',
  '😕': '😕 What?',
  '❌': '❌ Stop',
}
const SENT = /^(?:The reactions plugin sent a message:\s*)?The user clicked (👍|😕|❌) on your reply/

const squash = (text: string) => text.replace(/\s+/g, ' ').trim()
const endOf = (text: string) => squash(text).slice(-160)
const startOf = (text: string) => {
  const flat = squash(text)
  return flat.length > 160 ? `${flat.slice(0, 160)}...` : flat
}

const TYPED = new Set(['composer', 'bridge', 'sdk', 'unclassified'])

type Press = { id: string; emoji: Emoji; about: string; meaning: string }

let runningTurn: string | undefined
// A 👍 or 😕 pressed while Claude works is held here, so a later ❌ can cancel it.
let held: Press | undefined
// The last instant press taken for each reply, set before any wait, so a
// double-click sends once.
const taken = new Map<string, Emoji>()

const put = ($: EngineInterface, one: Reaction) =>
  update(
    $,
    reactions,
    list => [...list.filter(r => r.id !== one.id), one].slice(-KEEP),
    { lasts: 'transcript' },
  )

const drop = ($: EngineInterface, id: string, emoji: string) =>
  update(
    $,
    reactions,
    list => list.filter(r => r.id !== id || r.emoji !== emoji),
    { lasts: 'transcript' },
  )

const giveUp = async ($: EngineInterface, one: Press, why: string) => {
  if (taken.get(one.id) === one.emoji) taken.delete(one.id)
  await drop($, one.id, one.emoji)
  $.ui.toast(why)
}

const sendNow = async ($: EngineInterface, one: Press) => {
  try {
    if (one.emoji === '❌' && runningTurn !== undefined) {
      // The turn may have ended a moment ago; then there is nothing to stop.
      await $.turn.abort({ turnId: runningTurn }).catch(() => undefined)
    }
    const sent = await $.prompt.submit({
      text: `The user clicked ${one.emoji} on your reply that starts: "${one.about}"\n${one.meaning}`,
    })
    if (sent.drop === undefined) return
  } catch {
    // Falls through to the same clean-up as a refused prompt.
  }
  await giveUp($, one, `${one.emoji} didn't reach Claude. Try again.`)
}

const press = async (
  $: EngineInterface,
  id: string,
  emoji: Emoji,
  text: string,
) => {
  const about = startOf(text)
  const meaning = INSTANT[emoji]

  if (meaning === undefined) {
    if (held?.id === id) {
      held = undefined
      taken.delete(id)
    }
    const current = (await read($, reactions)).find(r => r.id === id)
    return current?.emoji === emoji
      ? drop($, id, emoji)
      : put($, { id, emoji, about, isSent: false })
  }

  const isRepeat = taken.get(id) === emoji
  taken.set(id, emoji)
  if (isRepeat) return put($, { id, emoji, about, isSent: true })

  const one: Press = { id, emoji, about, meaning }
  const cancelled = held
  held = emoji !== '❌' && runningTurn !== undefined ? one : undefined
  const isHeld = held !== undefined

  if (cancelled !== undefined && cancelled.id !== id) {
    taken.delete(cancelled.id)
    await drop($, cancelled.id, cancelled.emoji)
  }
  await put($, { id, emoji, about, isSent: true })
  // Not awaited: it resolves only once the prompt has entered the session.
  if (!isHeld) void sendNow($, one)
}

export const register: Register = on => {
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) runningTurn = e.turnId
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      if (runningTurn === e.turnId) runningTurn = undefined
      const waiting = held
      held = undefined
      if (waiting !== undefined) {
        if (e.isAborted) {
          await giveUp($, waiting, `${waiting.emoji} not sent, because Claude was stopped.`)
        } else {
          void sendNow($, waiting)
        }
      }
      const end = endOf(e.answer)
      if (end !== '') {
        await update(
          $,
          finals,
          list => [...list.filter(one => one !== end), end].slice(-KEEP),
          { lasts: 'transcript' },
        )
      }
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta || e.command || !TYPED.has(e.origin.kind)) return next(e)

    const waiting = (await read($, reactions)).filter(r => !r.isSent)
    if (waiting.length === 0) return next(e)

    const lines = waiting.map(r => `- ${r.emoji} on the reply that starts: "${r.about}"`)
    const note = `The user also reacted to earlier replies of yours. Take it as feedback; no need to answer it.\n${lines.join('\n')}`
    const entered = await next({ ...e, context: [...(e.context ?? []), note] })

    if (entered.drop === undefined) {
      await update(
        $,
        reactions,
        list =>
          list.map(r =>
            waiting.some(w => w.id === r.id && w.emoji === r.emoji)
              ? { ...r, isSent: true }
              : r,
          ),
        { lasts: 'transcript' },
      )
    }
    return entered
  })

  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { origin, text, isExpanded } = e.props
    if (origin.kind !== 'plugin' || origin.name !== 'reactions') return next(e)
    // The terminal's full transcript view keeps the whole message.
    if (e.surface === 'terminal' && isExpanded) return next(e)
    const short = SHORT[SENT.exec(text)?.[1] as Emoji]
    if (short === undefined) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{short}</Text>
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    // A reply split in blocks ends with its last one, so compare the endings.
    const end = endOf(e.props.text)
    const isFinal = end !== '' && (await read($, finals)).some(one => one.endsWith(end))
    if (!isFinal) return next(e)

    const { Box, Button } = $.ui.resolve(e)
    const id = e.requestId
    const text = e.props.text
    const mine = (await read($, reactions)).find(r => r.id === id)?.emoji

    return (
      <Box flexDirection="column">
        {await next(e)}
        <Box gap="sm">
          {EMOJIS.map(emoji => (
            <Button
              key={`react-${emoji}`}
              label={emoji}
              variant={mine === emoji ? 'primary' : 'secondary'}
              dimColor={mine !== emoji}
              onPress={() => press($, id, emoji, text)}
            />
          ))}
        </Box>
      </Box>
    )
  })
}
