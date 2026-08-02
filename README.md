# lebron-tracker

An always-on-top macOS floating widget that watches all your running Claude Code
instances (inside Cursor's integrated terminal), alerts you when one finishes or
needs input, and focuses the right Cursor window when you click it.

## How it works

Claude Code hooks (`UserPromptSubmit`, `Stop`, `Notification`) POST their JSON
payload to a tiny Express server the widget runs on `localhost:3939`. The widget
keys state by `session_id` and derives the project name from `cwd`:

| Hook event         | Status        |
| ------------------ | ------------- |
| `UserPromptSubmit` | `working`     |
| `Stop`             | `done`        |
| `Notification`     | `needs-input` |

The hook command is:

```
curl -s -X POST http://localhost:3939/event -H 'Content-Type: application/json' -d @- --max-time 2 || true
```

It times out after 2s and always exits 0, so **Claude Code is never blocked or
slowed if the widget isn't running**.

## Setup

```bash
npm install
npm run install-hooks   # merges hooks into ~/.claude/settings.json (backup created first)
npm start
```

`install-hooks` deep-merges into `~/.claude/settings.json` without touching any
existing hooks or settings, and writes a timestamped backup
(`settings.json.backup-<timestamp>`) first. Run it once; it's idempotent.

## Using the widget

- **Idle LeBron** (subtle): everything is working or nothing is tracked.
- **Alert LeBron** (gold glow + dunk bounce + badge): at least one instance is
  `done` (gold badge) or `needs-input` (orange badge; gold if both).
- **Hover or click** LeBron to expand the panel: each row shows project name,
  status dot (green pulsing = working, gold = done, orange = needs-input,
  gray = acknowledged) and relative time. Click on LeBron pins the panel open.
- **Click a row**: acknowledges that instance (LeBron goes idle if nothing else
  is pending) and focuses its Cursor window.
- **Auto-acknowledge**: if you switch to the alerting project's Cursor window
  yourself (Cmd-Tab, clicking it, etc.), its alert clears within ~2s without
  touching the widget. The front-window check only runs while an alert is
  active, and requires the same Accessibility permission as window focusing.
- **Drag LeBron** anywhere; position is persisted and restored on relaunch.
- **Right-click LeBron**: Quit, Clear all, Launch at login, Mute sound.
- **Gear** in the panel footer: mute toggle, launch-at-login toggle, and a
  **Hide widget** button. Hiding removes LeBron from screen; he automatically
  reappears the moment any instance finishes or needs input (also available as
  "Hide until next alert" in the right-click menu).
- A short WebAudio "swish" plays when an instance finishes (mutable).

## Accessibility permission (window focusing)

Focusing a specific Cursor window uses AppleScript UI scripting (clicking the
matching entry in Cursor's **Window** menu). macOS requires Accessibility
permission for that:

1. Open **System Settings > Privacy & Security > Accessibility**
   (the widget opens this pane automatically if it hits a permission error and
   shows a notice in the panel).
2. Add/enable the app that runs the widget — when launched with `npm start`
   that's **Electron**; if you package it, it's **lebron-tracker**.

You may also get a one-time "wants to control Cursor" automation prompt —
click Allow. Without permission, clicking a row still activates Cursor, it just
can't pick the specific window.

Note: focusing relies on Cursor's Window menu listing each window by workspace
folder name (it does). If no menu item matches, the widget just activates
Cursor and logs a warning.

## Debugging

```bash
curl http://localhost:3939/health
# simulate an event:
curl -s -X POST http://localhost:3939/event -H 'Content-Type: application/json' \
  -d '{"session_id":"test-1","cwd":"/tmp/my-project","hook_event_name":"Stop"}'
```

Widget settings (position, mute) live in
`~/Library/Application Support/lebron-tracker/lebron-settings.json`.

## Uninstall

```bash
npm run uninstall-hooks   # removes ONLY the lebron-tracker curl hooks (backup created first)
```

Then delete this folder. If you enabled "Launch at login", turn it off first
(right-click LeBron), or remove the entry in
System Settings > General > Login Items.
