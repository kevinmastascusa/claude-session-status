# Sessions pane for Claude Code

A mod for the Code tab of the Claude desktop app. It adds a **Sessions** pane beside the chat that lists the Claude sessions linked to the one you are in, so you can see at a glance:

- **Needs you:** sessions waiting on you, and what each one needs
- **Working:** sessions in the middle of a turn
- **Recent:** finished sessions, with their latest report and pull request link

The pane refreshes every 20 seconds, shows a notice when a session starts waiting on you or finishes a turn, and opens a session when you click its title. Type `/sessions` to open the pane. The switch at its foot, **Opens by itself**, makes it open on its own in every session; it starts off.

## Install

At the prompt of a terminal session:

```
/plugin install session-status --marketplace kevinmastascusa/claude-session-status
```

Answer `y` to add the marketplace, then pick a scope. The user scope loads the pane in every session you start after.

From a shell:

```
claude plugin install session-status --marketplace kevinmastascusa/claude-session-status
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `kevinmastascusa/claude-session-status`, then Add plugin.

## How it works

- Which sessions exist, which are running, their pull requests and their links come from the desktop app's own session list (its `list_sessions` tool).
- What each session last reported, and whether it is waiting on you, come from the app's records of your sessions on your own disk. The mod only reads them, and reads one again only after it changes.
- Nothing is sent anywhere, and the mod writes nothing but its own **Opens by itself** setting.

With **Opens by itself** on, the pane opens on its own only in desktop sessions that have linked sessions. In a terminal session the app's session list is not available, so it never opens on its own there. The notices about sessions that need you come either way.

The session records are the app's own internal files, so an app update may change them. If it does, the pane shows less detail rather than failing.

Tested on Windows, running in Claude Code 2.1.330. The macOS and Linux record paths are included but untested.

<!-- showcase:start -->
## How it's built

The mod is one TypeScript hooks module, [`register.tsx`](hooks/register.tsx), that the desktop app loads through [`hooks.json`](hooks/hooks.json). When a session starts, it asks the app for the linked sessions, reads the app's record of each one, sorts every session into needs you, working, idle or done, and draws the pane from the result. Once the app's list answers, it looks again every 20 seconds.

```mermaid
flowchart LR
  list(["app: list_sessions tool"]) --> refresh["refresh()"]
  recs[("app: session records on disk")] --> refresh
  refresh --> board[("board atom")]
  refresh --> toast(["toasts"])
  board --> pane["Pane (ui.render)"]
```

**Why it's built this way**

- **Reads a record again only when it changed.** After the first read, a record is read again only when its modification time moves and its session is not mid-turn, because, as the code puts it, what the pane reads "changes only when the turn ends". [`loadRecords()`](hooks/register.tsx#L163-L188)
- **Trusts a summary only for the turn it describes.** A session counts as needing you only while the app's summary belongs to its latest turn, so a summary left over from an earlier turn is ignored. [`toRecordInfo()`](hooks/register.tsx#L138-L160)
- **One look at a time.** The timer, the Refresh button and `/sessions` all call the same function, and a look already under way is shared rather than started twice. [`refresh()`](hooks/register.tsx#L265-L293)
- **Fails soft.** Without the records the list still shows; without the list the pane keeps the last rows and says what went wrong. Where the list never answers (terminal sessions), it tries again after 5, 15 and 45 seconds, then stops. [`start()`](hooks/register.tsx#L312-L324)
- **Tested against a fake app.** The tests swap the app for fakes (a clock that can jump ahead, record files, a session list that can be made to fail) and check what opens, what the pane says and which toasts go out. [`app()`](tests/session-status.test.tsx#L34-L156)

**Stack:** TypeScript and TSX on the desktop app's mod runtime (the `claude-code` module). No package dependencies.

**Test it** from the repo folder with Claude Code 2.1.330. The first command runs the tests, the second checks the manifests:

```bash
claude plugin test
claude plugin validate .
```

To use the mod, install it as described in [Install](#install).

**Go deeper:** [Architecture and design decisions](ARCHITECTURE.md) · [Code tour](docs/CODE_TOUR.md)
<!-- showcase: verified against 85ab592 on 2026-11-26 -->
<!-- showcase:end -->
