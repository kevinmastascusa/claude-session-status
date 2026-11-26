import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, SessionPr, SessionRow, SessionState } from '../types'

// A pane beside the chat that lists this session's linked family of Claude
// sessions. The app's own session list (its list_sessions tool) says which
// sessions exist, which are running and which PR each has. The app's record
// of each session on disk adds what its last turn reported and whether it is
// waiting on the person. The mod writes nothing outside its own state.
//
// Installed for every session, it opens the pane by itself only where there
// is something to show: a desktop session with linked sessions. A terminal
// session has no app session list, so there it stays closed (`/sessions`
// still opens it, and says why it is empty).

const PANE = 'session-status'
const TITLE = 'Sessions'
const COMMAND = 'sessions'
const REFRESH_MS = 20_000
const OLDER_MS = 3 * 24 * 60 * 60 * 1000
const DETAIL_CHARS = 400
// Waits before trying the first look again: a desktop session may still be
// starting, while a terminal session never has the list, so it stops trying.
const START_RETRIES_MS = [5_000, 15_000, 45_000]

// Change the tag when Board's fields change: it declines what an earlier
// version stored, which outlives a reload.
const board = atom(
  { plugin: 'session-status', key: 'board' } as const,
  { rows: [], updatedAt: 0 } as Board,
  { shape: 'board-1' },
)
const showOlder = atom({ plugin: 'session-status', key: 'showOlder' } as const, false)
// Off until the person turns it on with the switch at the pane's foot; the
// choice is kept in the store, so it holds in every session.
const autoOpen = atom({ plugin: 'session-status', key: 'autoOpen' } as const, false)

/** One row of the app's session list, as its list_sessions tool answers. */
type ListedSession = {
  sessionId: string
  title?: string
  isArchived?: boolean
  isRunning?: boolean
  lastActivityAt?: string
  link?: string
  prNumber?: number
  prState?: string
}

/** What the mod keeps from the app's record of one session. */
type RecordInfo = {
  mtimeMs: number
  category: string
  statusDetail: string
  needs: string
  isSummaryCurrent: boolean
  wrap: string
  report: string
  prUrls: Record<number, string>
}

// Module variables start over at a reload: the records are read again, and
// the first look after a load raises no toast.
const records = new Map<string, RecordInfo>()
let recordDirs: string[] | undefined
let lastStates: Map<string, SessionState> | undefined
let refreshing: Promise<boolean> | undefined
let lastCount = 0
let hasOpened = false

function joinPath(dir: string, name: string): string {
  return dir.includes('\\') ? `${dir}\\${name}` : `${dir}/${name}`
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/** One plain line: the app's line marks, markdown emphasis and links taken out. */
function clean(value: unknown): string {
  const flat = asText(value)
    .replace(/\s*⏎\s*/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > DETAIL_CHARS ? `${flat.slice(0, DETAIL_CHARS - 1).trimEnd()}…` : flat
}

function capitalized(line: string): string {
  return line.charAt(0).toUpperCase() + line.slice(1)
}

function age(ms: number): string {
  if (ms < 60_000) return 'now'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** The folders that hold the app's session records, one per account and org. */
async function findRecordDirs($: EngineInterface): Promise<string[]> {
  if (recordDirs !== undefined) return recordDirs
  const appData = await $.env.get('APPDATA')
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const roots: string[] = []
  if (appData !== undefined) roots.push(`${appData}\\Claude\\claude-code-sessions`)
  if (home !== undefined) {
    roots.push(`${home}/Library/Application Support/Claude/claude-code-sessions`)
    roots.push(`${home}/.config/Claude/claude-code-sessions`)
  }
  const found: string[] = []
  for (const root of roots) {
    if (!(await $.fs.exists(root))) continue
    for (const account of await $.fs.list(root)) {
      if (account.kind !== 'dir') continue
      const accountDir = joinPath(root, account.name)
      for (const org of await $.fs.list(accountDir)) {
        if (org.kind === 'dir') found.push(joinPath(accountDir, org.name))
      }
    }
  }
  recordDirs = found
  return found
}

function toRecordInfo(raw: unknown, mtimeMs: number): RecordInfo {
  const record = asObject(raw)
  const summary = asObject(record.postTurnSummary)
  const prUrls: Record<number, string> = {}
  for (const pr of Array.isArray(record.prs) ? (record.prs as unknown[]) : []) {
    const { prNumber, url } = asObject(pr)
    if (typeof prNumber === 'number' && typeof url === 'string' && url.startsWith('https://')) {
      prUrls[prNumber] = url
    }
  }
  const summaryFor = asText(record.postTurnSummaryFor)
  return {
    mtimeMs,
    category: asText(summary.status_category),
    statusDetail: clean(summary.status_detail),
    needs: clean(summary.needs_action),
    // A summary is of one turn: it counts only while that turn is the last.
    isSummaryCurrent: summaryFor !== '' && summaryFor === asText(record.lastAssistantUuid),
    wrap: clean(asObject(record.turnWrapUp).description),
    report: clean(record.lastTurnReport),
    prUrls,
  }
}

/** Reads the records that changed since the last look, of sessions not mid-turn. */
async function loadRecords($: EngineInterface, listed: ListedSession[]): Promise<void> {
  const files = new Map<string, { path: string; mtimeMs: number }>()
  for (const dir of await findRecordDirs($)) {
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind === 'file' && entry.name.startsWith('local_') && entry.name.endsWith('.json')) {
        files.set(entry.name.slice(0, -'.json'.length), {
          path: joinPath(dir, entry.name),
          mtimeMs: entry.mtimeMs,
        })
      }
    }
  }
  for (const session of listed) {
    const file = files.get(session.sessionId)
    if (file === undefined) continue
    const known = records.get(session.sessionId)
    // A running session's record changes all through its turn, but what the
    // pane reads from it changes only when the turn ends: read it then.
    if (known !== undefined && (known.mtimeMs === file.mtimeMs || session.isRunning === true)) continue
    try {
      records.set(session.sessionId, toRecordInfo(JSON.parse(await $.fs.read(file.path)), file.mtimeMs))
    } catch {
      // Caught mid-write, or unreadable: keep what was read before.
    }
  }
}

/** The app's list of this session's linked family, this session left out. */
async function listFamily($: EngineInterface): Promise<ListedSession[]> {
  const result = await $.mcp.call('ccd_session_mgmt', 'list_sessions', { linked: true, limit: 200 })
  const body = result.content.find(block => block.type === 'text')?.text ?? ''
  if (result.isError) throw new Error(body !== '' ? body : 'the app answered with an error')
  const parsed: unknown = JSON.parse(body)
  if (!Array.isArray(parsed)) throw new Error('the app did not answer with a list')
  return parsed.filter(
    (row): row is ListedSession =>
      typeof row === 'object' && row !== null && typeof (row as { sessionId?: unknown }).sessionId === 'string',
  )
}

function toRow(session: ListedSession, record: RecordInfo | undefined): SessionRow {
  const latest =
    record === undefined
      ? ''
      : (record.isSummaryCurrent ? record.statusDetail : '') || record.wrap || record.report || record.statusDetail
  let state: SessionState
  let detail: string
  if (session.isRunning === true) {
    state = 'working'
    detail = latest === '' ? '' : `Last turn: ${latest}`
  } else if (record !== undefined && record.isSummaryCurrent && (record.category === 'blocked' || record.needs !== '')) {
    state = 'needs'
    detail = capitalized(record.needs || record.statusDetail || 'It is waiting for your answer.')
  } else {
    state = session.prState === 'MERGED' || session.prState === 'CLOSED' ? 'done' : 'idle'
    detail = capitalized(latest)
  }
  const lastActivityAt = Date.parse(session.lastActivityAt ?? '')
  const row: SessionRow = {
    id: session.sessionId,
    title: session.title !== undefined && session.title !== '' ? session.title : 'Untitled session',
    state,
    detail,
    lastActivityAt: Number.isFinite(lastActivityAt) ? lastActivityAt : 0,
  }
  if (session.link !== undefined && session.link.startsWith('claude://')) row.link = session.link
  if (typeof session.prNumber === 'number') {
    const pr: SessionPr = { number: session.prNumber, state: (session.prState ?? '').toLowerCase() }
    const url = record?.prUrls[session.prNumber]
    if (url !== undefined) pr.url = url
    row.pr = pr
  }
  return row
}

/** One toast when sessions come to need the person, or else finish a turn. */
function announce($: EngineInterface, rows: SessionRow[]): void {
  const before = lastStates
  lastStates = new Map(rows.map(row => [row.id, row.state]))
  // The first look after a load is no news.
  if (before === undefined) return
  const needing = rows.filter(row => row.state === 'needs' && before.get(row.id) !== 'needs')
  const finished = rows.filter(
    row => before.get(row.id) === 'working' && (row.state === 'idle' || row.state === 'done'),
  )
  const [one] = needing.length > 0 ? needing : finished
  if (one === undefined) return
  if (needing.length > 1) {
    $.ui.toast(`${needing.length} sessions need you: ${needing.map(row => row.title).join(', ')}`)
  } else if (needing.length === 1) {
    $.ui.toast(`${one.title} needs you: ${one.detail}`)
  } else if (finished.length > 1) {
    $.ui.toast(`${finished.length} sessions finished: ${finished.map(row => row.title).join(', ')}`)
  } else {
    $.ui.toast(one.detail === '' ? `${one.title} finished.` : `${one.title} finished: ${one.detail}`)
  }
}

/**
 * Takes a fresh look; a look already under way is shared, not repeated.
 * Resolves whether the app's session list answered.
 */
function refresh($: EngineInterface): Promise<boolean> {
  refreshing ??= (async () => {
    const now = await $.clock.now()
    try {
      const listed = (await listFamily($)).filter(session => session.isArchived !== true)
      try {
        await loadRecords($, listed)
      } catch {
        // The records add detail; the list stands without them.
      }
      const rows = listed.map(session => toRow(session, records.get(session.sessionId)))
      announce($, rows)
      await update($, board, () => ({ rows, updatedAt: now }))
      lastCount = rows.length
      return true
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await update($, board, last => ({
        rows: last.rows,
        updatedAt: now,
        error: `Couldn't read the app's session list: ${reason}`,
      }))
      return false
    }
  })().finally(() => {
    refreshing = undefined
  })
  return refreshing
}

/** Opens the pane unasked once per load, only where the person turned that on, and only with sessions to show. */
function openUnasked($: EngineInterface): void {
  if (hasOpened || lastCount === 0) return
  void read($, autoOpen).then(isAuto => {
    if (!isAuto || hasOpened) return
    hasOpened = true
    void $.ui.open({ id: PANE, title: TITLE })
  })
}

async function toggleAutoOpen($: EngineInterface): Promise<void> {
  const isAuto = !(await read($, autoOpen))
  await update($, autoOpen, () => isAuto)
  await $.store.set('autoOpen', isAuto)
}

/** The first look, then one every REFRESH_MS once the app's list answers. */
async function start($: EngineInterface, attempt: number): Promise<void> {
  if (await refresh($)) {
    openUnasked($)
    $.clock.every(REFRESH_MS, () => {
      void refresh($).then(isListed => {
        if (isListed) openUnasked($)
      })
    })
    return
  }
  const delay = START_RETRIES_MS[attempt]
  if (delay !== undefined) $.clock.after(delay, () => void start($, attempt + 1))
}

/** Opens a session in the Claude app by its claude:// link. */
async function openSession($: EngineInterface, link: string): Promise<void> {
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  const isMac = !isWindows && ((await $.env.get('HOME')) ?? '').startsWith('/Users/')
  const argv = isWindows ? ['explorer.exe', link] : isMac ? ['open', link] : ['xdg-open', link]
  try {
    // explorer.exe answers 1 even when it opened the link, so its code is not read.
    await $.process.run(argv, { timeoutMs: 10_000 })
  } catch (error) {
    $.ui.toast(`Couldn't open that session: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: COMMAND,
        description: 'Show your linked Claude sessions: which need you, which are working, what each reported',
      })
    } catch {
      // The pane still works without the command.
    }
    if ((await $.store.get('autoOpen')) === true) await update($, autoOpen, () => true)
    $.clock.after(1, () => void start($, 0))

    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    hasOpened = true
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($)

    return { text: 'Sessions pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const current = await read($, board)
    const isOlderShown = await read($, showOlder)
    const isAutoOpen = await read($, autoOpen)
    const byRecent = (a: SessionRow, b: SessionRow) => b.lastActivityAt - a.lastActivityAt
    const needs = current.rows.filter(row => row.state === 'needs').sort(byRecent)
    const working = current.rows.filter(row => row.state === 'working').sort(byRecent)
    const rest = current.rows.filter(row => row.state === 'idle' || row.state === 'done').sort(byRecent)
    const isOlder = (row: SessionRow) => current.updatedAt - row.lastActivityAt >= OLDER_MS
    const recent = rest.filter(row => !isOlder(row))
    const older = rest.filter(isOlder)

    // Minimized on the desktop app: what reads at a glance.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Text bold color={needs.length > 0 ? 'warning' : 'text'}>
            {count(needs.length, 'session needs you', 'sessions need you')}
          </Text>
          <Text dimColor>{working.length} working</Text>
        </Box>
      )
    }

    const sessionRow = (row: SessionRow) => {
      const link = row.link
      const when = row.lastActivityAt === 0 ? '' : age(current.updatedAt - row.lastActivityAt)
      return (
        <Box key={row.id} flexDirection="column" marginTop={1}>
          {link !== undefined ? (
            <Button key={`open-${row.id}`} plain onPress={() => openSession($, link)}>
              {row.title} <Text dimColor>{when}</Text>
            </Button>
          ) : (
            <Box flexDirection="row" columnGap={1}>
              <Text bold>{row.title}</Text>
              <Text dimColor>{when}</Text>
            </Box>
          )}
          {row.pr !== undefined && (
            <Box flexDirection="row" columnGap={1}>
              {row.pr.url !== undefined ? (
                <Link href={row.pr.url} label={`PR #${row.pr.number}`} />
              ) : (
                <Text dimColor>{`PR #${row.pr.number}`}</Text>
              )}
              <Text dimColor>{row.pr.state}</Text>
            </Box>
          )}
          {row.detail !== '' &&
            (row.state === 'needs' ? (
              <Text color="warning" maxLines={4}>
                {row.detail}
              </Text>
            ) : (
              <Text dimColor maxLines={2}>
                {row.detail}
              </Text>
            ))}
        </Box>
      )
    }

    const section = (title: string, rows: SessionRow[], isUrgent = false) =>
      rows.length > 0 && (
        <Box key={`section-${title}`} flexDirection="column" marginTop={1}>
          {isUrgent ? (
            <Text bold color="warning">
              {title}
            </Text>
          ) : (
            <Text bold>{title}</Text>
          )}
          {rows.map(sessionRow)}
        </Box>
      )

    const counts = `${count(needs.length, 'needs you', 'need you')} · ${working.length} working · ${rest.length} idle`

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Text dimColor>{current.updatedAt === 0 ? 'Reading your sessions…' : counts}</Text>
          <Button key="refresh" plain label="Refresh" onPress={() => refresh($)} />
        </Box>
        {current.error !== undefined && <Text color="error">{current.error}</Text>}
        {current.updatedAt !== 0 && current.error === undefined && current.rows.length === 0 && (
          <Text dimColor>No other sessions are linked to this one yet.</Text>
        )}
        {section('Needs you', needs, true)}
        {section('Working', working)}
        {section('Recent', recent)}
        {older.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Button
              key="older"
              plain
              label={isOlderShown ? `Hide ${older.length} older` : `Show ${older.length} older`}
              onPress={() => update($, showOlder, shown => !shown)}
            />
            {isOlderShown && older.map(sessionRow)}
          </Box>
        )}
        <Box flexDirection="row" marginTop={1}>
          <Button
            key="auto-open"
            plain
            dimColor
            label={isAutoOpen ? 'Opens by itself: on' : 'Opens by itself: off'}
            onPress={() => toggleAutoOpen($)}
          />
        </Box>
      </Box>
    )
  })
}
