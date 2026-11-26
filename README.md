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
