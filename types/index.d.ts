export type Reaction = {
  /** The reply's message id. */
  id: string
  emoji: string
  /** The start of the reply, so Claude knows which one it was. */
  about: string
  isSent: boolean
}

declare module 'claude-code' {
  interface PluginState {
    reactions: {
      reactions: Shaped<Reaction[]>
      /** The ending of each turn's final answer: only those get a row. */
      finals: Shaped<string[]>
    }
  }
}
