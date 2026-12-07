export type Kind = 'ask' | 'todo'

export type Reminder = {
  id: string
  kind: Kind
  /** The reminder as written: your words, or Claude's own wording when Claude added it. */
  text: string
  /** Why it came up (optional). */
  why?: string
  /** When Claude added it: the user's own words, if they said any. */
  yourWords?: string
  by: 'you' | 'claude'
  from: { folder: string; cwd: string; transcript?: string }
  addedAt: string
  status: 'open' | 'asked' | 'done'
  closedAt?: string
}

declare module 'claude-code' {
  interface PluginState {
    reminders: {
      rev: number
      kind: Kind
      draftText: string
      form: number
      showDone: boolean
      tick: number
      /** The id of the reminder being edited, or '' for none. */
      editing: string
    }
  }
}
