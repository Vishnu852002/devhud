# devhud

A minimal, always-on-top developer HUD: a small notch at the top of your screen for alerts from AI coding agents, CI and pull requests, with quick replies you can send without leaving your game or editor.

devhud is a desktop app built with Tauri 2 (Rust) and React + TypeScript + Vite.

## What it does

- Pins a borderless, transparent notch to the top-center of the primary monitor. It stays on top, stays out of the taskbar, and does not take keyboard focus until you reply.
- Shows `ci`, `pr` and `agent` alerts as cards. Click the notch to expand or collapse the drawer.
- Gives actionable alerts **Approve** and **Deny** buttons. Every card can be dismissed on its own; **Clear all** empties the list.
- Opens the drawer when an alert arrives. The HUD hides again 5 seconds after the most recent alert; a new alert or a reply hotkey brings it back.
- Starts with three sample alerts so the HUD is not empty. Clear them to reach the "All clear" state; the refresh button there restores the samples.

## Run it

You need Node.js, a Rust toolchain and the Tauri prerequisites for your OS.

```sh
npm install
npm run tauri dev      # run the app
npm run tauri build    # build a release bundle
```

Run the Rust tests with:

```sh
cargo test --manifest-path src-tauri/Cargo.toml
```

## Quick Reply and Voice Reply

Both are global hotkeys, so they work while another window has focus.

| Keys | Action |
| --- | --- |
| `Alt+G` | **Quick Reply.** Opens the reply bar and focuses the text field. Type, then press `Enter`. |
| `Alt+V` | **Voice Reply.** Opens the reply bar and starts listening. Press again, or click the mic button, to stop. |
| `Esc` | Closes the reply bar. With the bar closed, collapses the expanded drawer. |

Voice Reply fills the text field with speech from the WebView's built-in speech recognition (`en-US`). Check the transcript before sending. If the WebView has no speech recognition, listening turns off and the field stays empty; you can always type instead.

Replies do not go straight to an agent. devhud puts them in a queue, and an agent picks them up with `GET /reply` (see [Local bridge](#local-bridge-1270014789)).

## Tray menu

Left-click the tray icon to show or hide the HUD. Right-click for:

- **Show HUD**: toggle the notch on or off.
- **Bring to Front**: bring the notch back, even if it was hidden.
- **Ghost Mode**: turn click-through on or off.
- **Settings...**: open the settings window.
- **Quit devhud**: exit the app and stop the bridge.

## Ghost Mode and Quiet Mode

Both keep the HUD out of your way, in different ways.

- **Ghost Mode** is for playing or working under the notch. The HUD stays visible and on top, but mouse clicks pass through it to the window underneath. `Alt+G` and `Alt+V` still work, because they are system-wide hotkeys. Toggle it from the tray menu.
- **Quiet Mode** is on by default. When there are no alerts, the drawer is collapsed and the reply bar is closed, the notch hides itself. A new alert or a reply hotkey brings it back. Turn Quiet Mode off in Settings to keep the notch on screen when everything is clear.

## Settings

Open **Settings...** from the tray menu.

- **Local Harness Bridge**: saved preference switch for the local bridge.
- **Push-to-Talk Voice (Alt+V)**: saved preference switch for voice replies.
- **Quiet Mode**: hide the notch when there are no alerts.
- **1-Click Connect Claude Code**: add devhud to Claude Code (see below).
- **Copy Setup Prompt**: copy a short prompt for another agent (OpenBot, Claude Code, Codex, OpenCode) that explains how to send alerts to devhud.
- **Send Test Alert**: post a sample actionable alert to `http://127.0.0.1:4789/event` right now. The button shows `Sent ✓` when the bridge answers and `Ping Failed` when it does not.

Switch states are stored locally and survive a restart.

### 1-Click Connect Claude Code

The button adds devhud as an HTTP hook in `~/.claude/settings.json` (`%USERPROFILE%\.claude\settings.json` on Windows) for three Claude Code events:

| Claude Code event | Alert shown | Approve / Deny |
| --- | --- | --- |
| `Stop` | "Claude finished responding" | — |
| `Notification` | The notification's `message`, or "Claude needs attention" | — |
| `PermissionRequest` | "Permission needed: `<tool_name>`", or "Permission needed" | ✓ |

- Each hook posts Claude Code's event JSON directly to `http://127.0.0.1:4789/event` with a 5-second timeout. No shell or `curl` is needed.
- This uses Claude Code's HTTP hook type (`"type": "http"`), so Claude Code must be a version that supports it.
- Existing settings and other hooks are left untouched. Running the install twice adds nothing. If the file is not valid JSON, devhud shows the error and does not overwrite it.
- The button reads `Connected ✓` when the settings file already points at the devhud endpoint.
- The hooks are one-way: they deliver alerts to the HUD. Your replies and Approve/Deny decisions wait in the reply queue until something on your side reads `GET /reply`.

## Local bridge (`127.0.0.1:4789`)

While devhud is running, it listens on `127.0.0.1:4789`. Agents, hooks and scripts talk to it over plain HTTP, one request per connection.

### `POST /event`

Raises an alert and shows the HUD.

```sh
curl -s -X POST http://127.0.0.1:4789/event \
  -H "Content-Type: application/json" \
  -d '{"kind":"agent","repo":"my-app","summary":"Tests failed on main","actionable":true}'
```

From PowerShell:

```powershell
$body = @{ kind = "agent"; repo = "my-app"; summary = "Tests failed on main"; actionable = $true } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4789/event -ContentType "application/json" -Body $body
```

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `kind` | string | no | `ci`, `pr` or `agent`. Anything else is shown as `agent`. |
| `repo` | string | no | Label on the card. Defaults to `agent`. |
| `summary` | string | no | Message on the card. Defaults to `Update`. |
| `actionable` | boolean | no | `true` adds **Approve** and **Deny** buttons. |

A successful post answers `200` with `{}`. The HUD keeps the 8 newest alerts, newest first.

If the body is a Claude Code hook event (it has a `hook_event_name`), devhud converts it to an alert itself: `Stop`, `Notification` and `PermissionRequest` as in the table above, and any other event as "Claude: `<event>`". Other JSON bodies pass through as they are.

### `GET /reply`

Returns the oldest queued reply and removes it from the queue. Returns an empty body when the queue is empty. It answers at once and never waits for a reply to arrive, so poll it on a timer.

```sh
curl -s http://127.0.0.1:4789/reply
```

```powershell
Invoke-RestMethod http://127.0.0.1:4789/reply
```

A queued reply is a JSON string of one of two shapes:

```json
{"type":"message","text":"Ship it, I'll review after this match"}
```

```json
{"type":"decision","decision":"approve","id":"1765800000000","repo":"my-app"}
```

- `message` comes from Quick Reply or Voice Reply: the text you sent.
- `decision` comes from the **Approve** or **Deny** button on an actionable alert. `id` is the id devhud gave that alert when it arrived.

### Good to know

- **Queue size:** up to 32 replies are kept in memory. Past that, the oldest is dropped. Restarting devhud clears the queue.
- **Local only, no auth:** anything on your machine can post alerts or read queued replies. Do not expose port `4789` to a network.
- **Port is fixed:** if another process already uses `4789`, the bridge does not start and alerts do not arrive.
- **Two switches are preferences only:** the Local Harness Bridge and Push-to-Talk Voice switches record your choice, but do not disable the bridge or the `Alt+V` hotkey yet. Use **Quit devhud** from the tray to stop the bridge.

## Project layout

| Path | Contents |
| --- | --- |
| `src/` | React UI: notch, alert drawer, reply bar, settings window, styles |
| `src-tauri/` | Rust backend: tray menu, global hotkeys, local HTTP bridge, Claude Code hook installer |
| `src-tauri/tauri.conf.json` | Window setup: always on top, no decorations, settings window |
