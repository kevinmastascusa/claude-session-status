<!-- showcase:managed -->
# Code tour

Follow one look at your sessions, from the moment a session starts to the pane on screen, then see how the tests drive the same path. Thirteen stops; links open the exact lines.

## 1. How the app finds the code: [`hooks.json`](../hooks/hooks.json)

[`hooks.json`](../hooks/hooks.json) names one hooks module, `./register.tsx`. [`plugin.json`](../.claude-plugin/plugin.json) gives the plugin's name, version and description and points at the types file. [`marketplace.json`](../.claude-plugin/marketplace.json) lists this same folder (`"source": "./"`) as its only plugin, so the repo itself is what the README's install command adds.

## 2. Where it starts: [`session.start`](../hooks/register.tsx#L340-L353)

When a session starts, the handler registers the `/sessions` command (a failure there is caught, because the pane works without it), reads the saved choice for the "Opens by itself" switch from the mod's store, schedules the first look on the mod's clock 1 millisecond later, and passes the event on with `next(e)`.

From [`session.start`](../hooks/register.tsx#L340-L353):

```tsx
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
```

## 3. The first look, its retries and the timer: [`start()`](../hooks/register.tsx#L312-L324)

`start()` runs one look. If the app's list answered, it calls [`openUnasked()`](../hooks/register.tsx#L296-L303), which opens the pane only when the switch is on and the look found sessions, and only once per load. Then it sets a timer that looks again every `REFRESH_MS` (20 seconds) and calls `openUnasked()` after each look that got the list. If the list did not answer, it schedules itself again after the next delay in [`START_RETRIES_MS`](../hooks/register.tsx#L25) and stops when the delays run out.

From [`start()`](../hooks/register.tsx#L312-L324):

```tsx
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
```

## 4. One look: [`refresh()`](../hooks/register.tsx#L265-L293)

The look in progress lives in `refreshing`. The `??=` starts a new look only when none is running, so every caller during a look gets the same promise, and `finally` clears it once the look settles. Inside, it lists the sessions without the archived ones, reads the records (a failure there is caught, so the list still shows), builds the rows, announces changes and stores the rows with the time. If the list itself fails, the catch branch keeps the last rows and stores the error text, which the pane shows.

From [`refresh()`](../hooks/register.tsx#L265-L279):

```tsx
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
```

## 5. Asking the app: [`listFamily()`](../hooks/register.tsx#L191-L201)

The session list comes from the app's own `list_sessions` tool, called through `$.mcp.call` with `linked: true` and a limit of 200. An error answer becomes an error that carries the app's text. The answer is JSON text: the mod parses it, insists on an array, and keeps only objects with a string `sessionId` through a type guard, so the code after it can rely on that field.

## 6. Finding the records: [`findRecordDirs()`](../hooks/register.tsx#L113-L136)

The app keeps one record file per session under a `claude-code-sessions` folder. On Windows that folder is in `%APPDATA%\Claude`; the code also tries `~/Library/Application Support/Claude` (macOS) and `~/.config/Claude` (Linux). Under it sit a level of account folders and a level of org folders. The folder list is worked out once and kept in `recordDirs` until the module reloads. [`joinPath()`](../hooks/register.tsx#L72-L74) joins names with a backslash when the folder path already has one.

## 7. Reading only what changed: [`loadRecords()`](../hooks/register.tsx#L163-L188)

One `fs.list` per folder gives every `local_*.json` record with its modification time. A record is read the first time its session is listed; after that it is read again only when its time moved and the session is not mid-turn. A read that fails, for example on a file caught mid-write, keeps the earlier information.

From [lines 175 to 187](../hooks/register.tsx#L175-L187):

```tsx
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
```

## 8. Keeping only what the pane needs: [`toRecordInfo()`](../hooks/register.tsx#L138-L160)

The record arrives as `unknown` and is read through [`asText()`](../hooks/register.tsx#L76-L78) and [`asObject()`](../hooks/register.tsx#L80-L82), so a missing or renamed field becomes an empty string instead of a crash. PR links are kept only when they start with `https://`. The summary counts as current only when the record names the turn it describes and that turn is still the latest.

From [lines 148 to 155](../hooks/register.tsx#L148-L155):

```tsx
  const summaryFor = asText(record.postTurnSummaryFor)
  return {
    mtimeMs,
    category: asText(summary.status_category),
    statusDetail: clean(summary.status_detail),
    needs: clean(summary.needs_action),
    // A summary is of one turn: it counts only while that turn is the last.
    isSummaryCurrent: summaryFor !== '' && summaryFor === asText(record.lastAssistantUuid),
```

The texts the pane shows also go through [`clean()`](../hooks/register.tsx#L85-L93), which turns the app's line marks into spaces, keeps a link's text but drops its address, removes Markdown emphasis marks and backticks, collapses spaces, and cuts a long line to 400 characters ending in an ellipsis.

## 9. Deciding the state: [`toRow()`](../hooks/register.tsx#L203-L236)

The order of the checks is the rule. A running session is working, whatever its record says. A session whose current summary is blocked, or asks for something, needs you. Any other session is done if its PR was merged or closed, and idle if not. For working, idle and done rows, the detail falls back from the current summary to the wrap-up, then the report, then any summary text.

From [lines 208 to 219](../hooks/register.tsx#L208-L219):

```tsx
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
```

The row keeps the session's link only if it starts with `claude://`, and keeps the PR state in lower case.

## 10. Toasts only for news: [`announce()`](../hooks/register.tsx#L239-L259)

The first look after a load only records the states. After that, sessions that newly need you take priority over sessions that went from working to idle or done, and several of a kind are folded into one toast that names them. Toasts go out whether or not the pane is open.

## 11. Drawing the pane: [`ui.render`](../hooks/register.tsx#L363-L478)

The handler reads the board, the show-older flag and the switch, then sorts each group by latest activity. Idle and done sessions whose last activity is at least three days older than the last look are folded behind a "Show N older" button. Minimized as a widget, the pane shows only the two counts.

From [lines 365 to 374](../hooks/register.tsx#L365-L374):

```tsx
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
```

Each row ([`sessionRow`](../hooks/register.tsx#L388-L425)) starts with the title, which is a button that opens the session when it has a link, then the PR link, then the detail: up to four lines in the warning color for a session that needs you, two dimmed lines otherwise. At the foot, the "Opens by itself" switch calls [`toggleAutoOpen()`](../hooks/register.tsx#L305-L309), which flips the `autoOpen` atom and saves the choice in the mod's store.

## 12. Opening a session: [`openSession()`](../hooks/register.tsx#L327-L337)

The mod hands the `claude://` link to the operating system: `explorer.exe` on Windows, `open` on macOS (told apart by a home folder under `/Users/`), `xdg-open` otherwise. The comment in the code explains why the exit code is not checked.

From [`openSession()`](../hooks/register.tsx#L327-L337):

```tsx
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
```

## 13. The tests: [`app()`](../tests/session-status.test.tsx#L34-L156)

`app()` builds the world the tests run in: a fixed clock, a Windows environment, a store that starts with chosen saved settings (or one that also records each save), a fake record folder with one account and one org, two hand-written records, and a session list that a test can break. Handlers record every toast, opened pane and launched command. A test starts a session, moves the clock, and checks the results. This one checks the retry rule from stop 3:

From [lines 200 to 211](../tests/session-status.test.tsx#L200-L211):

```tsx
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
```

## Where to go next

- [Design decisions and trade-offs](../ARCHITECTURE.md#design-decisions-and-trade-offs), with what each choice costs
- [The shared types](../types/index.d.ts)
- [All the tests](../tests/session-status.test.tsx)

<!-- showcase: verified against 85ab592 on 2026-11-26 -->
