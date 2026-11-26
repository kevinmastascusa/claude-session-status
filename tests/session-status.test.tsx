import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ROOT = 'C:\\AppData\\Claude\\claude-code-sessions'
const ACCOUNT = `${ROOT}\\account`
const ORG = `${ACCOUNT}\\org`
const NOW = Date.parse('2026-11-26T19:00:30.000Z')

const PANE = {
  plugin: 'session-status',
  component: 'Pane',
  requestId: 'session-status',
  props: {
    title: 'Sessions',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

type Listed = {
  sessionId: string
  title: string
  isRunning: boolean
  lastActivityAt: string
  link?: string
  prNumber?: number
  prState?: string
}

/** The app as these tests see it: its session list and its records on disk. */
function app(on: On, saved: Record<string, unknown> = {}, saves?: [string, unknown][]) {
  const listed: Listed[] = [
    {
      sessionId: 'local_waiting',
      title: 'Meeting replays',
      isRunning: false,
      lastActivityAt: '2026-11-26T18:00:00.000Z',
      link: 'claude://claude.ai/epitaxy/local_waiting',
    },
    {
      sessionId: 'local_busy',
      title: 'Launchpad',
      isRunning: true,
      lastActivityAt: '2026-11-26T19:00:00.000Z',
      link: 'claude://claude.ai/epitaxy/local_busy',
    },
    {
      sessionId: 'local_merged',
      title: 'Search fixes',
      isRunning: false,
      prNumber: 65,
      prState: 'MERGED',
      lastActivityAt: '2026-11-26T17:00:00.000Z',
    },
    { sessionId: 'local_old', title: 'Old work', isRunning: false, lastActivityAt: '2026-11-11T04:00:00.000Z' },
  ]
  const records: Record<string, { mtimeMs: number; body: unknown }> = {
    local_waiting: {
      mtimeMs: 1,
      body: {
        postTurnSummary: {
          status_category: 'blocked',
          status_detail: 'DNS records drafted',
          needs_action: 'say "go ahead" to add the DNS records',
        },
        postTurnSummaryFor: 'u1',
        lastAssistantUuid: 'u1',
      },
    },
    local_merged: {
      mtimeMs: 1,
      body: {
        postTurnSummary: { status_category: 'completed', status_detail: 'search fixed and merged', needs_action: '' },
        postTurnSummaryFor: 'u2',
        lastAssistantUuid: 'u2',
        prs: [{ prNumber: 65, url: 'https://github.com/owner/repo/pull/65', state: 'MERGED' }],
      },
    },
  }
  const toasts: string[] = []
  const runs: (readonly string[])[] = []
  const opens: string[] = []
  const world = {
    listed,
    records,
    toasts,
    runs,
    opens,
    listCalls: 0,
    isListBroken: false,
    clock: mock.clock(on, { now: NOW }),
  }

  mock.env(on, { APPDATA: 'C:\\AppData', OS: 'Windows_NT' })
  if (saves === undefined) mock.store(on, saved)
  else {
    // A store that also records each save, for a test that checks what was kept.
    on('store.get', (_, e) => ({ value: saved[e.key] }))
    on('store.set', (_, e) => {
      saved[e.key] = e.value
      saves.push([e.key, e.value])
      return { value: undefined }
    })
  }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('ui.open', (_, e) => {
    opens.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    runs.push(e.argv)
    return {
      value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('fs.exists', (_, e) => ({ value: e.path === ROOT }))
  on('fs.list', (_, e) => {
    const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })
    if (e.path === ROOT) return { value: [dir('account')] }
    if (e.path === ACCOUNT) return { value: [dir('org')] }
    if (e.path === ORG) {
      return {
        value: Object.entries(records).map(([id, record]) => ({
          name: `${id}.json`,
          kind: 'file' as const,
          size: 100,
          mtimeMs: record.mtimeMs,
          isLink: false,
        })),
      }
    }
    return { value: [] }
  })
  on('fs.read', (_, e) => {
    const id = e.path.slice(ORG.length + 1, -'.json'.length)
    return { value: JSON.stringify(records[id]?.body ?? {}) }
  })
  on('mcp.call', () => {
    world.listCalls += 1
    return {
      value: world.isListBroken
        ? { content: [{ type: 'text', text: 'server not connected' }], isError: true }
        : { content: [{ type: 'text', text: JSON.stringify(listed) }], isError: false },
    }
  })

  return world
}

test('the pane stays closed until asked for', async ($, on) => {
  const world = app(on)
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)
  await world.clock.advance(60_000)
  expect(world.opens).toEqual([])
  // It still keeps watch, so a session that needs you is still announced.
  expect(world.listCalls).toBeGreaterThan(1)
})

test('switched to open by itself, it opens once, when there is something to show', async ($, on) => {
  const world = app(on, { autoOpen: true })
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)
  expect(world.opens).toEqual(['session-status'])

  // Closed by hand or not, it is not opened again unasked in this load.
  await world.clock.advance(60_000)
  expect(world.opens).toEqual(['session-status'])
})

test('the switch at the foot of the pane keeps the choice', async ($, on) => {
  const saves: [string, unknown][] = []
  const world = app(on, {}, saves)
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'auto-open' }))?.props.label).toBe('Opens by itself: off')
  await ui.press({ key: 'auto-open' })
  expect((await ui.find({ key: 'auto-open' }))?.props.label).toBe('Opens by itself: on')
  expect(saves).toEqual([['autoOpen', true]])
  await ui.unmount()
})

test('switched on, a session with no linked sessions still keeps the pane closed', async ($, on) => {
  const world = app(on, { autoOpen: true })
  world.listed.length = 0
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)
  expect(world.opens).toEqual([])
})

test('where the app has no session list, it tries a few times and stays closed', async ($, on) => {
  const world = app(on)
  world.isListBroken = true
  await $.session.start({ cwd: 'C:\\', surface: 'terminal', isInteractive: true })
  await world.clock.advance(1)
  await world.clock.advance(70_000)
  expect(world.listCalls).toBe(4)

  await world.clock.advance(120_000)
  expect(world.listCalls).toBe(4)
  expect(world.opens).toEqual([])
})

test('the pane puts what needs you first, on every surface', async ($, on) => {
  const world = app(on)
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /working ·/ }))?.text).toBe('1 needs you · 1 working · 2 idle')
    expect((await ui.find({ type: 'Text', text: /go ahead/ }))?.text).toBe('Say "go ahead" to add the DNS records')
    expect((await ui.find({ type: 'Text', text: /search fixed/i }))?.text).toBe('Search fixed and merged')
    // Idle for over three days: folded under "Show 1 older".
    expect(await ui.find({ type: 'Text', text: /Old work/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a session that finishes its turn raises one toast', async ($, on) => {
  const world = app(on)
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)
  expect(world.toasts).toEqual([])

  const busy = world.listed.find(session => session.sessionId === 'local_busy')
  if (busy !== undefined) busy.isRunning = false
  world.records.local_busy = {
    mtimeMs: 2,
    body: {
      postTurnSummary: { status_category: 'completed', status_detail: 'font slot added', needs_action: '' },
      postTurnSummaryFor: 'u3',
      lastAssistantUuid: 'u3',
    },
  }
  await world.clock.advance(20_000)

  expect(world.toasts).toEqual(['Launchpad finished: Font slot added'])
})

test("pressing a session's title opens its app link", async ($, on) => {
  const world = app(on)
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open-local_waiting' })
  expect(world.runs).toEqual([['explorer.exe', 'claude://claude.ai/epitaxy/local_waiting']])
  await ui.unmount()
})

test('a session list the app cannot give is said plainly', async ($, on) => {
  const world = app(on)
  world.isListBroken = true
  await $.session.start({ cwd: 'C:\\', surface: 'desktop', isInteractive: true })
  await world.clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Couldn't/ }))?.text).toBe(
    "Couldn't read the app's session list: server not connected",
  )
  await ui.unmount()
})
