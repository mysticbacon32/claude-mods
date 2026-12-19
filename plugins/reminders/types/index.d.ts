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

/** A watched project with work not yet saved to GitHub: changes git hasn't committed, commits not pushed, or both. */
export type Dirty = {
  folder: string
  /** The folder's last part, for the card's title. */
  name: string
  /** The changed files, as `git status --short` lists them. Empty when everything is committed. */
  files: string[]
  /** Commits on the current branch that its GitHub copy (the upstream) doesn't have yet. Left out when none, or when the project has no upstream. */
  ahead?: number
  /**
   * Where the changes came from: each Claude session that edited changed files
   * (newest first), with how many; a source with no title counts files no
   * session edited, such as ones changed by hand.
   */
  sources?: Source[]
}

export type Source = {
  /** The session's title; absent for files no Claude session edited. */
  title?: string
  /** When that session last changed, in milliseconds. */
  at?: number
  /** How many of the changed files it accounts for. */
  files: number
}

declare module 'claude-code' {
  interface PluginState {
    reminders: {
      rev: number
      kind: Kind
      draftText: string
      form: number
      showDone: boolean
      /** The id of the reminder being edited, or '' for none. */
      editing: string
      /** The section headings folded shut in the pane. */
      folded: string[]
      /** The watched projects with unsaved work (uncommitted or unpushed), as of the last check. */
      uncommitted: Dirty[]
    }
  }
}
