<!-- showcase:managed -->
# Architecture

session-status is a mod for the Code tab of the Claude desktop app. All of its logic is one TypeScript hooks module, [`register.tsx`](hooks/register.tsx), which the app loads through [`hooks.json`](hooks/hooks.json). The module answers three app events (a session starting, the `/sessions` command, and a request to draw its pane), reads two things the app already keeps (its session list and its per-session records on disk), and stores its result in mod state that the pane is drawn from. It makes no network requests of its own. Besides that mod state, it saves one setting in its store: whether the pane opens by itself.

## Components

```mermaid
flowchart LR
  subgraph app["Claude desktop app"]
    list(["list_sessions tool"])
    recs[("session records on disk")]
  end
  subgraph mod["session-status: hooks/register.tsx"]
    start["start(): first look, then every 20 s"]
    cmd["/sessions command"]
    refresh["refresh()"]
    board[("board atom")]
    pane["Pane: ui.render"]
    toast["announce(): toasts"]
    auto[("autoOpen atom and saved setting")]
  end
  os(["OS link handler"])
  start --> refresh
  cmd --> refresh
  pane -->|"Refresh button"| refresh
  refresh -->|"listFamily()"| list
  refresh -->|"loadRecords()"| recs
  refresh --> toast
  refresh --> board
  board --> pane
  pane -->|"Opens by itself switch"| auto
  auto -.->|"openUnasked() checks it"| start
  pane -->|"openSession()"| os
```

| Part | Does | Code |
|---|---|---|
| Session start | registers `/sessions`, loads the switch's saved setting, and schedules the first look | [`session.start`](hooks/register.tsx#L340-L353) |
| First look and timer | runs the first look, retries it a few times, then refreshes every 20 seconds once the list answers | [`start()`](hooks/register.tsx#L312-L324) |
| Refresh | one look: list, records, rows, toasts, board | [`refresh()`](hooks/register.tsx#L265-L293) |
| Session list | calls the app's `list_sessions` tool and checks the answer | [`listFamily()`](hooks/register.tsx#L191-L201) |
| Records | finds the record folders, then reads the records that are new or have changed | [`loadRecords()`](hooks/register.tsx#L163-L188) |
| Rows | decides each session's state and the line shown under it | [`toRow()`](hooks/register.tsx#L203-L236) |
| Toasts | one notice when a session starts needing you or finishes | [`announce()`](hooks/register.tsx#L239-L259) |
| Opening unasked | opens the pane once per load, only when the switch is on and a look found sessions | [`openUnasked()`](hooks/register.tsx#L296-L303) |
| The switch | flips the `autoOpen` atom and saves the choice in the store | [`toggleAutoOpen()`](hooks/register.tsx#L305-L309) |
| Pane | groups the rows and draws them (only the counts when minimized), with the switch at its foot | [`ui.render`](hooks/register.tsx#L363-L478) |
| Opening a session | hands the session's `claude://` link to the operating system | [`openSession()`](hooks/register.tsx#L327-L337) |

## Data flow

One look, from the timer to the board:

```mermaid
sequenceDiagram
  participant T as start() or the timer
  participant R as refresh()
  participant A as list_sessions tool
  participant F as record files
  participant B as board atom
  T->>R: refresh()
  R->>A: list_sessions, linked, limit 200
  A-->>R: sessions as JSON text
  R->>F: list the record folders
  loop each record not read yet, or changed while its session is not mid-turn
    R->>F: read the record file
  end
  R->>R: toRow() for each session
  R->>R: announce() compares with the last look
  R->>B: update with rows and time
  Note over B: ui.render reads the board when it draws the pane
```

1. The [`session.start`](hooks/register.tsx#L340-L353) handler registers `/sessions` (the pane still works if that fails), reads the switch's saved setting from the mod's store, schedules [`start()`](hooks/register.tsx#L312-L324) on the mod clock, and passes the event on with `next(e)`.
2. [`refresh()`](hooks/register.tsx#L265-L293) calls [`listFamily()`](hooks/register.tsx#L191-L201), which asks the app for up to 200 linked sessions, turns an error answer into an error carrying the app's own text, and keeps only rows that have a string `sessionId`. Archived sessions are dropped.
3. [`loadRecords()`](hooks/register.tsx#L163-L188) lists each record folder found by [`findRecordDirs()`](hooks/register.tsx#L113-L136) (looked up once per load) and maps each `local_*.json` file to its path and modification time. It reads each record the first time its session is listed, reads it again only when the time moved and the session is not running, and keeps what it read before if a read fails.
4. [`toRecordInfo()`](hooks/register.tsx#L138-L160) keeps only the fields the pane uses, and [`clean()`](hooks/register.tsx#L85-L93) turns each text the pane shows into one plain line of at most 400 characters.
5. [`toRow()`](hooks/register.tsx#L203-L236) decides the state (see the chart below) and the detail line.
6. [`announce()`](hooks/register.tsx#L239-L259) compares the new states with the last look and raises at most one toast.
7. The rows and the time go into the board atom. If the list failed, the board keeps its last rows and gains an error message instead.
8. The [`ui.render`](hooks/register.tsx#L363-L478) handler reads the board, sorts each group by latest activity, folds idle and done sessions older than three days behind a "Show N older" button, and ends with the switch.

## Data model

What the app's list gives for each session is typed as [`ListedSession`](hooks/register.tsx#L40-L49). What the mod keeps from a record is [`RecordInfo`](hooks/register.tsx#L52-L61): the record's modification time, the post-turn summary fields, whether that summary is current, the wrap-up and report text, and PR links by number. The record fields it reads are `postTurnSummary`, `postTurnSummaryFor`, `lastAssistantUuid`, `turnWrapUp`, `lastTurnReport` and `prs` ([`toRecordInfo()`](hooks/register.tsx#L138-L160)). They are the app's internal format, not a public interface.

The pane draws [`SessionRow`](types/index.d.ts#L8-L19) values held in a [`Board`](types/index.d.ts#L22-L26), and the four states are the [`SessionState`](types/index.d.ts#L2) union. The mod's own state (the board, whether older sessions are shown, and whether the pane opens by itself) is declared in [`PluginState`](types/index.d.ts#L29-L36). The [`board`](hooks/register.tsx#L27-L33) atom carries a shape tag, `board-1`; the comment above it says to change the tag when `Board`'s fields change, so that state stored by an earlier version, which outlives a reload, is declined. The switch's choice is also saved under `autoOpen` in the mod's store by [`toggleAutoOpen()`](hooks/register.tsx#L305-L309), and each session start reads it back ([line 349](hooks/register.tsx#L349)).

How a session's state is decided:

```mermaid
flowchart TD
  run{"isRunning?"} -->|"yes"| working["working"]
  run -->|"no"| cur{"summary is current, and blocked or asking for something?"}
  cur -->|"yes"| needs["needs"]
  cur -->|"no"| pr{"PR merged or closed?"}
  pr -->|"yes"| done["done"]
  pr -->|"no"| idle["idle"]
```

## Code map

All of the logic is in `hooks/register.tsx`, in this order:

| Lines | What's there |
|---|---|
| [L17-L37](hooks/register.tsx#L17-L37) | constants (pane id, 20-second refresh, 3-day "older" cutoff, 400-character detail limit, retry delays) and the three state atoms |
| [L39-L70](hooks/register.tsx#L39-L70) | types for the app's list rows and the kept record fields, and the module variables that start over at each load |
| [L72-L110](hooks/register.tsx#L72-L110) | helpers: joining paths with the right separator, safe casts, cleaning text, ages and counts |
| [L112-L201](hooks/register.tsx#L112-L201) | reading the app: record folders, record parsing, record loading, the session list |
| [L203-L259](hooks/register.tsx#L203-L259) | each row's state and detail, and the toast |
| [L261-L337](hooks/register.tsx#L261-L337) | the refresh, opening the pane unasked, the switch, the first look and its retries, opening a session |
| [L339-L479](hooks/register.tsx#L339-L479) | the event handlers: session start, `/sessions`, and drawing the pane |

The other files:

| File | What's there |
|---|---|
| [`types/index.d.ts`](types/index.d.ts) | the row, board and state types, and the mod's state declaration |
| [`tests/session-status.test.tsx`](tests/session-status.test.tsx) | a fake app and the behavior tests |
| [`hooks/hooks.json`](hooks/hooks.json) | names `register.tsx` as the hooks module |
| [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json) | the plugin's name, version, description and types file |
| [`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json) | makes the repo a one-plugin marketplace (`"source": "./"`), which the install command in the README points at |
| [`tsconfig.json`](tsconfig.json) | TypeScript settings |

## Design decisions and trade-offs

### Records are read again only when they change, and never mid-turn

**What:** each look lists the record folders. A record is read the first time its session is listed; after that it is read again only if its modification time changed, and not while the session is running. [`loadRecords()`](hooks/register.tsx#L163-L188)
**Why:** the [code comment](hooks/register.tsx#L179-L180) says a running session's record changes all through its turn, while what the pane reads from it changes only when the turn ends.
**Trade-off:** a working session shows its previous turn's text ("Last turn: ...") until it finishes, and the folder listing still runs on every look.

### A summary counts only for the turn it describes

**What:** a record's summary is current only when `postTurnSummaryFor` is set and equals `lastAssistantUuid` ([`toRecordInfo()`](hooks/register.tsx#L138-L160)), and only a current summary can put a session under "Needs you" ([`toRow()`](hooks/register.tsx#L203-L236)).
**Why:** the [comment](hooks/register.tsx#L154-L155): a summary is of one turn, so it counts only while that turn is the last.
**Trade-off:** when the summary is not current, the row falls back to the wrap-up or report text.

### One look at a time

**What:** [`refresh()`](hooks/register.tsx#L265-L293) keeps the look in progress in `refreshing` and hands that same promise to every caller until it settles. The timer, the Refresh button and `/sessions` all go through it.
**Effect:** overlapping calls make one request to the app, not several.
**Trade-off:** a click that lands during a look gets that look's result, which started just before the click.

### The first look is retried a few times, then given up

**What:** if the app's list doesn't answer, [`start()`](hooks/register.tsx#L312-L324) tries again after each delay in [`START_RETRIES_MS`](hooks/register.tsx#L25) (5, 15 and 45 seconds) and then stops. The 20-second timer starts only after the list has answered once.
**Why:** the [comment](hooks/register.tsx#L23-L24): a desktop session may still be starting, while a terminal session never has the list.
**Trade-off:** if the list first answers after the last retry (about 65 seconds after start), the pane doesn't refresh by itself in that load. The Refresh button and `/sessions` still work.

### The pane opens by itself only when switched on

**What:** the [`autoOpen`](hooks/register.tsx#L35-L37) atom starts off. The "Opens by itself" switch at the foot of the pane flips it and saves the choice in the mod's store ([`toggleAutoOpen()`](hooks/register.tsx#L305-L309)), and each session start reads the saved choice back ([line 349](hooks/register.tsx#L349)). With it on, [`openUnasked()`](hooks/register.tsx#L296-L303) opens the pane once per load, after a look that found linked sessions. Running `/sessions` counts as opened.
**Why:** the [comment](hooks/register.tsx#L35-L36): it stays off until the person turns it on, and the choice is kept in the store so it holds in every session.
**Trade-off:** with the switch off, the pane appears only through `/sessions`, while the looks and toasts go on either way ([test](tests/session-status.test.tsx#L158-L166)). With it on, a pane closed by hand stays closed until `/sessions` is run again.

### The app's records are treated as untrusted input

**What:** records are parsed as `unknown` and read through [`asText()`](hooks/register.tsx#L76-L78) and [`asObject()`](hooks/register.tsx#L80-L82). PR links are kept only if they start with `https://` ([`toRecordInfo()`](hooks/register.tsx#L138-L160)), and a session link only if it starts with `claude://` ([`toRow()`](hooks/register.tsx#L203-L236)).
**Why:** the README says the records are the app's own internal files, so an app update may change them, and the pane should then show less detail rather than fail.
**Trade-off:** a renamed field shows up as a missing detail, not as an error.

### Each failure stays local

**What:** a record that can't be read keeps its earlier information; a records pass that fails leaves the list standing; a list that fails keeps the last rows and shows the error in the pane; a `/sessions` registration that fails leaves the pane working. See the comments at [lines 182 to 186](hooks/register.tsx#L182-L186), [270 to 274](hooks/register.tsx#L270-L274) and [341 to 348](hooks/register.tsx#L341-L348).
**Trade-off:** of these, only the list failure is shown to the person; the others are silent.

## Testing

The tests run the real module against a fake app built in [`app()`](tests/session-status.test.tsx#L34-L156): a mock clock set to a fixed time, a Windows environment, a store that starts with chosen saved settings (or one that also records each save), a file system holding hand-written records, a session list that can be told to fail, and recorders for toasts, opened panes and launched links. Each test then moves the clock forward and checks the results: what opened, what the pane says, and which toasts, saves and links went out.

What they pin down:

- with the switch off, as it starts, the pane stays closed while the looks go on ([test](tests/session-status.test.tsx#L158-L166));
- switched on, the pane opens by itself once and not again a minute later ([test](tests/session-status.test.tsx#L168-L177));
- the switch shows its state, and pressing it saves the choice ([test](tests/session-status.test.tsx#L179-L190));
- switched on, with no linked sessions the pane still stays closed ([test](tests/session-status.test.tsx#L192-L198));
- with no session list it tries 4 times in all, then stops ([test](tests/session-status.test.tsx#L200-L211));
- the counts, the cleaned detail lines and the folding of old sessions, on the terminal, desktop, VS Code and mobile surfaces ([test](tests/session-status.test.tsx#L213-L227));
- a session that finishes its turn raises one toast with its title and latest status ([test](tests/session-status.test.tsx#L229-L248));
- pressing a title launches `explorer.exe` with the session's link ([test](tests/session-status.test.tsx#L250-L259));
- a failed list is reported in plain words ([test](tests/session-status.test.tsx#L261-L272)).

Run them from the repo folder with Claude Code 2.1.330. They pass there; the older Claude Code 2.1.319 fails some of them.

```bash
claude plugin test
claude plugin validate .
```

`claude plugin validate .` passes, with warnings about missing listing details such as the author.

Not covered by tests: the minimized widget view, the "Show older" button, the macOS and Linux record folders, and the app's real record files.

## Limits

- The mod reads the desktop app's internal session records. They are not a public interface, so an app update can change what the pane shows.
- The macOS and Linux record folders are in [`findRecordDirs()`](hooks/register.tsx#L113-L136) but have not been tested.
- In a terminal session the app's session list isn't available, so the pane never opens by itself there.
- Each look asks for at most 200 linked sessions ([`listFamily()`](hooks/register.tsx#L191-L201)).

<!-- showcase: verified against 85ab592 on 2026-11-26 -->
