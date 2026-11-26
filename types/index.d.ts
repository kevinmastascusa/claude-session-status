/** Where a session stands, as the pane groups it. */
export type SessionState = 'needs' | 'working' | 'idle' | 'done'

/** A session's pull request: its number, state (`merged`, `open`...) and page. */
export type SessionPr = { number: number; state: string; url?: string }

/** One session as the pane draws it. */
export type SessionRow = {
  id: string
  title: string
  state: SessionState
  /** What it needs from the person, or its latest report: one plain line. */
  detail: string
  /** Milliseconds since the epoch; 0 when the app gave no time. */
  lastActivityAt: number
  /** The app's `claude://` link that opens the session. */
  link?: string
  pr?: SessionPr
}

/** The latest look at the session family. `updatedAt` is 0 before the first. */
export type Board = {
  rows: SessionRow[]
  updatedAt: number
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-status': {
      board: Shaped<Board>
      showOlder: boolean
      /** Whether the pane opens by itself in a session with linked sessions. */
      autoOpen: boolean
    }
  }
}
