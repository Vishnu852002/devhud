# devhud

I wanted to see updates from my coding agents without alt-tabbing out of whatever I was doing—whether I was in another app, a terminal, or a fullscreen game—so I built **devhud**.

It's a lightweight Windows HUD that stays completely hidden when nothing is happening, animates in when an agent finishes or needs approval, and gets out of the way the moment you're done.

## What it does

- **Hidden by default:** Zero permanent pills or clutter. The HUD only appears when an alert arrives and animates away when you dismiss the last one.
- **Approvals vs. Activity:** Actionable requests stay pinned at the top with **Approve / Deny** buttons; normal completions and status updates group cleanly under **Activity**.
- **Works over fullscreen:** Designed not to steal focus, with reliable outside-click dismissal.
- **Global hotkeys:** `Alt+G` opens quick reply at any time (even when hidden); `Alt+V` runs voice dictation (hold-to-talk or toggle mode in Settings).
- **Quiet mode & sound:** Mute info/activity alerts while still letting approvals through, plus an optional native Windows chime.
- **Auto-updates:** Signed releases with built-in update checking from **Settings**.

## Install

Download the latest `devhud_x.x.x_x64-setup.exe` from [Releases](https://github.com/Vishnu852002/devhud/releases) and run it.

## Connect your agents

Open **Settings → Integrations** from the tray icon, pick your tool (**Codex**, **OpenCode**, **Hermes**, **Cursor**, or **Other**), and copy the setup prompt into your agent.

Any tool can also talk to `devhud` directly over localhost:

- **Send an alert:** `POST http://127.0.0.1:4789/event`
  ```json
  {
    "kind": "agent",
    "repo": "Codex",
    "summary": "Build finished",
    "actionable": false
  }
  ```
  Set `"actionable": true` when you need an **Approve / Deny** decision.
- **Poll quick replies:** `GET http://127.0.0.1:4789/reply`

## Build from source

```bash
npm install
npm run tauri dev
```
