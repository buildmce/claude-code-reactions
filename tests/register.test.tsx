import { expect, test } from 'claude-code/testing'

const ANSWER = 'I can build the banner next. Want me to start?'
const row = (surface: 'desktop' | 'mobile' | 'terminal' | 'vscode', text = ANSWER, requestId = 'm1') =>
  ({ plugin: 'reactions', component: 'AssistantMessage', requestId, surface, props: { text, isFirstOfReply: true } }) as const

const engine = (on: any, log: { submits: any[]; aborts: string[]; toasts: string[] }, refuse = false) => {
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>reply</Text>
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('turn.abort', (_: any, e: any) => { log.aborts.push(e.turnId); return { value: undefined } })
  on('ui.toast', (_: any, e: any) => { log.toasts.push(e.text); return { value: undefined } })
  on('prompt.submit', (_: any, e: any) => {
    log.submits.push(e)
    return refuse ? { drop: 'no' } : { text: e.text, context: e.context }
  })
}
const fresh = () => ({ submits: [] as any[], aborts: [] as string[], toasts: [] as string[] })
const finish = ($: any) =>
  $.turn.complete({ answer: ANSWER, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

test('only the final reply gets a row, on every surface', async ($, on) => {
  engine(on, fresh())
  await finish($)
  for (const surface of ['desktop', 'mobile', 'terminal', 'vscode'] as const) {
    const ui = await $.ui.mount(row(surface))
    expect(await ui.find({ key: 'react-👍' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /reply/ })).toBeDefined()
    await ui.unmount()
    const other = await $.ui.mount(row(surface, 'Checking the file.', 'm0'))
    expect(await other.find({ key: 'react-👍' })).toBeUndefined()
    await other.unmount()
  }
})

test('thumbs up sends once, without consent', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await ui.press({ key: 'react-👍' })
  await ui.press({ key: 'react-👍' })
  expect(log.submits.length).toBe(1)
  expect(log.submits[0].text).toMatch(/yes, go ahead/)
  expect(log.submits[0].text).toMatch(/banner/)
  expect(log.submits[0].consent).toBeUndefined()
  expect(log.aborts.length).toBe(0)
  expect((await ui.find({ key: 'react-👍' }))?.props.variant).toBe('primary')
  await ui.unmount()
})

test('X stops the running turn, then sends', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  await $.turn.start({ text: 'go', turnId: 't2' })
  const ui = await $.ui.mount(row('desktop'))
  await ui.press({ key: 'react-❌' })
  expect(log.aborts).toEqual(['t2'])
  expect(log.submits.length).toBe(1)
  expect(log.submits[0].text).toMatch(/wrong direction/)
  await ui.unmount()
})

test('confused asks for a short explanation, after any running turn, without stopping it', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await $.turn.start({ text: 'go', turnId: 't2' })
  await ui.press({ key: 'react-😕' })
  expect(log.submits.length).toBe(0)
  expect(log.aborts.length).toBe(0)
  await $.turn.complete({ answer: 'Other answer.', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  expect(log.submits.length).toBe(1)
  expect(log.submits[0].text).toMatch(/explain briefly/)
  expect(log.submits[0].consent).toBeUndefined()
  await ui.unmount()
})

test('a heart waits, rides along once, and can be taken back', async ($, on) => {
  const typed = (text: string) => ($ as any).prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await ui.press({ key: 'react-❤️' })
  await ui.press({ key: 'react-❤️' })
  await typed('taken back')
  expect(log.submits[0].context).toBeUndefined()
  log.submits.length = 0
  await ui.press({ key: 'react-❤️' })
  expect(log.submits.length).toBe(0)
  await typed('next thing')
  await typed('and another')
  expect(log.submits[0].text).toBe('next thing')
  expect(log.submits[0].context.join()).toMatch(/❤️/)
  expect(log.submits[1].context).toBeUndefined()
  await ui.unmount()
})

test('a refused send clears the pick and says so', async ($, on) => {
  const log = fresh()
  engine(on, log, true)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await ui.press({ key: 'react-👍' })
  expect(log.toasts.length).toBe(1)
  expect((await ui.find({ key: 'react-👍' }))?.props.variant).toBe('secondary')
  await ui.unmount()
})

const complete = ($: any, answer: string, turnId: string, isAborted = false) =>
  $.turn.complete({ answer, durationMs: 1, isAborted, turnId, reason: isAborted ? 'aborted' : 'answer' })

test('a double-click sends once', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await Promise.all([ui.press({ key: 'react-👍' }), ui.press({ key: 'react-👍' })])
  expect(log.submits.length).toBe(1)
  await ui.unmount()
})

test('thumbs up waits for the running turn, and X cancels it', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await $.turn.start({ text: 'go', turnId: 't2' })
  await ui.press({ key: 'react-👍' })
  expect(log.submits.length).toBe(0)
  await ui.press({ key: 'react-❌' })
  await complete($, '', 't2', true)
  expect(log.aborts).toEqual(['t2'])
  expect(log.submits.length).toBe(1)
  expect(log.submits[0].text).toMatch(/wrong direction/)
  await ui.press({ key: 'react-👍' })
  expect(log.submits.length).toBe(2)
  await ui.unmount()
})

test('a held thumbs up goes out at the end of the turn, not after a stop', async ($, on) => {
  const log = fresh()
  engine(on, log)
  await finish($)
  const ui = await $.ui.mount(row('desktop'))
  await $.turn.start({ text: 'go', turnId: 't2' })
  await ui.press({ key: 'react-👍' })
  await complete($, '', 't2', true)
  expect(log.submits.length).toBe(0)
  expect(log.toasts.length).toBe(1)
  await $.turn.start({ text: 'go', turnId: 't3' })
  await ui.press({ key: 'react-👍' })
  await complete($, 'Other answer.', 't3')
  expect(log.submits.length).toBe(1)
  await ui.unmount()
})

test('the last block of a split reply gets the row', async ($, on) => {
  engine(on, fresh())
  await complete($, 'First block.\n\nLast block.', 't1')
  const ui = await $.ui.mount(row('desktop', 'Last block.', 'm2'))
  expect(await ui.find({ key: 'react-👍' })).toBeDefined()
  await ui.unmount()
})

test('a sent press shows as one short line; other messages are untouched', async ($, on) => {
  engine(on, fresh())
  const user = (text: string, origin: any, surface = 'desktop', isExpanded = true) =>
    ({ plugin: 'reactions', component: 'UserMessage', requestId: 'u1', surface, props: { text, origin, isExpanded } }) as any
  const mine = { kind: 'plugin', name: 'reactions' }
  const long = 'The user clicked 👍 on your reply that starts: "Hi"\nIt means "yes, go ahead"'
  const shows = async (row: any, text: RegExp) => {
    const ui = await $.ui.mount(row)
    const hit = await ui.find({ type: 'Text', text })
    await ui.unmount()
    return hit !== undefined
  }
  expect(await shows(user(long, mine), /^👍 Go ahead$/)).toBe(true)
  expect(await shows(user('The reactions plugin sent a message:\n' + long, mine, 'mobile'), /^👍 Go ahead$/)).toBe(true)
  expect(await shows(user(long.replace('👍', '❌'), mine), /^❌ Stop$/)).toBe(true)
  expect(await shows(user(long.replace('👍', '😕'), mine), /^😕 What\?$/)).toBe(true)
  expect(await shows(user(long, mine, 'terminal', true), /^reply$/)).toBe(true)
  expect(await shows(user(long, { kind: 'composer' }), /^reply$/)).toBe(true)
  expect(await shows(user(long, { kind: 'plugin', name: 'other' }), /^reply$/)).toBe(true)
})
