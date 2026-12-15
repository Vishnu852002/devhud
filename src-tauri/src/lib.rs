use serde::Serialize;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    Emitter, Manager,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

static CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
static ALERT_GEN: AtomicU64 = AtomicU64::new(0);
/// Set by the frontend while the user is typing or hovering, so an alert never
/// disappears from under them.
static AUTO_HIDE_PAUSED: AtomicBool = AtomicBool::new(false);
/// Master switch for `POST /event`. Off means agents are acknowledged but the
/// HUD stays quiet.
static BRIDGE_ENABLED: AtomicBool = AtomicBool::new(true);
/// Mirrors the Settings `Push-to-Talk Voice` toggle so the global `Alt+V`
/// shortcut never steals focus when voice input is turned off.
static VOICE_ENABLED: AtomicBool = AtomicBool::new(false);
static REPLY_QUEUE: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

struct HudAnchor {
    last_x: i32,
    last_width: u32,
    center_x: f64,
}

static HUD_ANCHOR: Mutex<Option<HudAnchor>> = Mutex::new(None);

/// Global accelerators that open the HUD for a reply, paired with the event the
/// frontend listens for. `Alt+G` is typed quick reply, `Alt+V` is voice reply.
const REPLY_HOTKEYS: [(&str, &str); 2] = [
    ("Alt+G", "hotkey-quick-reply"),
    ("Alt+V", "hotkey-voice-reply"),
];

/// Tray icon id, so commands can reach the icon that `setup` created.
const TRAY_ID: &str = "main";

/// Where agents and hooks deliver events into the HUD.
const DEVHUD_EVENT_URL: &str = "http://127.0.0.1:4789/event";

/// Claude Code hook events devhud subscribes to with one HTTP hook each.
const CLAUDE_HOOK_EVENTS: [&str; 3] = ["Stop", "Notification", "PermissionRequest"];

/// Seconds a Claude hook may take before Claude Code cancels it. A localhost
/// POST either answers at once or the HUD is not running, so this stays short.
const CLAUDE_HOOK_TIMEOUT_SECS: u64 = 5;
const MAX_HTTP_HEADER_BYTES: usize = 8 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 4 * 1024;

/// Accept only requests that fit in the bounded local protocol. Browsers can
/// send a simple cross-origin POST to localhost without a CORS preflight, so
/// reject browser-originated requests even though the listener is loopback-only.
fn read_local_request(stream: &mut impl Read) -> std::io::Result<Option<(String, String)>> {
    let mut bytes = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if let Some(idx) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break idx + 4;
        }
        if bytes.len() >= MAX_HTTP_HEADER_BYTES {
            return Ok(None);
        }
        let limit = chunk.len().min(MAX_HTTP_HEADER_BYTES - bytes.len());
        let n = stream.read(&mut chunk[..limit])?;
        if n == 0 {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk[..n]);
    };
    let headers = String::from_utf8_lossy(&bytes[..header_end]).into_owned();
    let mut lines = headers.split("\r\n");
    let Some(request_line) = lines.next() else {
        return Ok(None);
    };
    let mut content_length = 0usize;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("origin") {
                return Ok(None);
            }
            if name.eq_ignore_ascii_case("transfer-encoding") {
                return Ok(None);
            }
            if name.eq_ignore_ascii_case("content-length") {
                let Ok(length) = value.trim().parse::<usize>() else {
                    return Ok(None);
                };
                if length > MAX_HTTP_BODY_BYTES {
                    return Ok(None);
                }
                content_length = length;
            }
        }
    }
    let already = bytes.len() - header_end;
    if already > content_length {
        return Ok(None);
    }
    while bytes.len() - header_end < content_length {
        let remaining = content_length - (bytes.len() - header_end);
        let limit = remaining.min(chunk.len());
        let n = stream.read(&mut chunk[..limit])?;
        if n == 0 {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
    let body = String::from_utf8_lossy(&bytes[header_end..]).into_owned();
    Ok(Some((request_line.to_string(), body)))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct HookMergeOutcome {
    added: Vec<String>,
    already_present: Vec<String>,
    skipped: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HookInstallReport {
    path: String,
    added: Vec<String>,
    already_present: Vec<String>,
    skipped: Vec<String>,
}

#[tauri::command]
fn send_hud_reply(payload: String) {
    if let Ok(mut q) = REPLY_QUEUE.lock() {
        q.push_back(payload);
        if q.len() > 32 {
            q.pop_front();
        }
    }
}

/// Whether the pending auto-hide may still run. A newer alert supersedes it, and
/// a paused HUD keeps the alert open.
fn auto_hide_allowed(generation: u64, current_generation: u64, paused: bool) -> bool {
    !paused && generation == current_generation
}

fn schedule_auto_hide(
    app: tauri::AppHandle,
    show_item: CheckMenuItem<tauri::Wry>,
    generation: u64,
) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        let mut held_secs = 0u32;
        loop {
            let current = ALERT_GEN.load(Ordering::Relaxed);
            let paused = AUTO_HIDE_PAUSED.load(Ordering::Relaxed);
            if auto_hide_allowed(generation, current, paused) {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
                let _ = show_item.set_checked(false);
                return;
            }
            if current != generation {
                return;
            }
            if held_secs >= 300 {
                // A pause nobody lifts must not leave this thread ticking.
                return;
            }
            // Paused: hold the alert open and re-check once the user stops.
            held_secs += 1;
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

fn set_hud_visible(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>, visible: bool) {
    if let Some(window) = app.get_webview_window("main") {
        if visible {
            let _ = window.set_ignore_cursor_events(CLICK_THROUGH.load(Ordering::Relaxed));
            let _ = window.show();
            let _ = window.set_always_on_top(true);
        } else {
            let _ = window.hide();
        }
        let _ = show_item.set_checked(visible);
    }
}

fn force_show_hud(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        let _ = window.set_ignore_cursor_events(CLICK_THROUGH.load(Ordering::Relaxed));
        let _ = window.show();
        let _ = window.set_always_on_top(true);
        let _ = show_item.set_checked(true);
    }
}

fn toggle_hud(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let currently_visible = window.is_visible().unwrap_or(false);
        set_hud_visible(app, show_item, !currently_visible);
    }
}

/// Bring the HUD forward for keyboard use: the window is declared
/// `focusable: false` in tauri.conf.json so it never steals focus from games,
/// so it has to become focusable before it can accept a quick or voice reply.
fn focus_hud_for_reply(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_ignore_cursor_events(CLICK_THROUGH.load(Ordering::Relaxed));
        let _ = window.set_focusable(true);
        let _ = window.show();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = show_item.set_checked(true);
    }
}

/// The matcher group devhud adds to each Claude Code hook event. An HTTP hook
/// posts Claude's event JSON straight to the local HUD, so no shell or `curl`
/// has to exist on the machine.
fn devhud_hook_group() -> Value {
    json!({
        "matcher": "",
        "hooks": [{
            "type": "http",
            "url": DEVHUD_EVENT_URL,
            "timeout": CLAUDE_HOOK_TIMEOUT_SECS,
        }],
    })
}

/// True when any string inside `value` (url, command, nested hooks) points at
/// the devhud endpoint. Used to spot a hook a previous install already added.
fn value_mentions(value: &Value, needle: &str) -> bool {
    match value {
        Value::String(text) => text.contains(needle),
        Value::Array(items) => items.iter().any(|item| value_mentions(item, needle)),
        Value::Object(map) => map.values().any(|item| value_mentions(item, needle)),
        _ => false,
    }
}

/// Add the devhud hooks to a parsed Claude Code settings document in place.
///
/// Every other key, every other hook event and every existing handler is left
/// alone, and a second run adds nothing. An event whose current value is not an
/// array is reported as skipped rather than overwritten, because guessing what
/// a hand-edited value meant risks losing someone's configuration.
fn merge_claude_hooks(settings: &mut Value) -> Result<HookMergeOutcome, String> {
    let root = settings
        .as_object_mut()
        .ok_or_else(|| "Claude settings root is not a JSON object".to_string())?;

    let hooks = root
        .entry("hooks".to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "\"hooks\" exists but is not a JSON object".to_string())?;

    let group = devhud_hook_group();
    let mut outcome = HookMergeOutcome::default();

    for event in CLAUDE_HOOK_EVENTS {
        match hooks.get_mut(event) {
            None => {
                hooks.insert(event.to_string(), json!([group.clone()]));
                outcome.added.push(event.to_string());
            }
            Some(Value::Array(entries)) => {
                if entries
                    .iter()
                    .any(|entry| value_mentions(entry, DEVHUD_EVENT_URL))
                {
                    outcome.already_present.push(event.to_string());
                } else {
                    entries.push(group.clone());
                    outcome.added.push(event.to_string());
                }
            }
            Some(_) => outcome.skipped.push(event.to_string()),
        }
    }

    Ok(outcome)
}

/// `~/.claude/settings.json`, i.e. the user-level Claude Code settings file.
fn claude_settings_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or_else(|| "could not find the home directory".to_string())?;
    Ok(PathBuf::from(home).join(".claude").join("settings.json"))
}

/// Read, merge and write the settings file. A missing file or empty file is
/// created from scratch; invalid JSON is reported and never overwritten.
fn install_claude_hook_at(path: &Path) -> Result<HookInstallReport, String> {
    let mut settings = match std::fs::read_to_string(path) {
        Ok(raw) if raw.trim().is_empty() => json!({}),
        Ok(raw) => serde_json::from_str(&raw).map_err(|err| {
            format!(
                "{} is not valid JSON, so it was left untouched: {err}",
                path.display()
            )
        })?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(err) => {
            return Err(format!("could not read {}: {err}", path.display()));
        }
    };

    let outcome = merge_claude_hooks(&mut settings)?;
    let report = HookInstallReport {
        path: path.display().to_string(),
        added: outcome.added,
        already_present: outcome.already_present,
        skipped: outcome.skipped,
    };

    if report.added.is_empty() {
        return Ok(report);
    }

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|err| format!("could not create {}: {err}", dir.display()))?;
    }

    let mut pretty = serde_json::to_string_pretty(&settings)
        .map_err(|err| format!("could not serialise the merged settings: {err}"))?;
    pretty.push('\n');

    let tmp = path.with_extension("json.devhud-tmp");
    std::fs::write(&tmp, pretty)
        .map_err(|err| format!("could not write {}: {err}", tmp.display()))?;
    std::fs::rename(&tmp, path)
        .map_err(|err| format!("could not replace {}: {err}", path.display()))?;

    Ok(report)
}

#[tauri::command]
fn install_claude_hook() -> Result<HookInstallReport, String> {
    install_claude_hook_at(&claude_settings_path()?)
}

/// True when the hooks section already points at the devhud endpoint, so the UI
/// can show "connected" instead of offering the one-click install again.
fn settings_have_devhud_hook(settings: &Value) -> bool {
    settings
        .get("hooks")
        .is_some_and(|hooks| value_mentions(hooks, DEVHUD_EVENT_URL))
}

/// A missing, unreadable or unparseable settings file counts as "not connected".
fn check_claude_hook_status_at(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .is_some_and(|settings| settings_have_devhud_hook(&settings))
}

#[tauri::command]
fn check_claude_hook_status() -> bool {
    claude_settings_path()
        .map(|path| check_claude_hook_status_at(&path))
        .unwrap_or(false)
}

/// What a `POST /event` should do. With the bridge off the event is acknowledged
/// and dropped, so Claude hooks and agents still get a clean 200 and never hang.
#[derive(Debug, PartialEq, Eq)]
enum EventAction {
    Paused,
    Emit(String),
}

fn event_action(enabled: bool, body: &str) -> EventAction {
    if enabled {
        EventAction::Emit(normalize_event_payload(body))
    } else {
        EventAction::Paused
    }
}

#[tauri::command]
fn set_bridge_enabled(enabled: bool) {
    BRIDGE_ENABLED.store(enabled, Ordering::Relaxed);
}

/// Tray tooltip text for a number of open alerts. The frontend owns the count;
/// this is the one place that words it, so the tray never drifts out of sync.
fn tray_tooltip(count: usize) -> String {
    match count {
        0 => "devhud — All clear".to_string(),
        1 => "devhud — 1 alert".to_string(),
        other => format!("devhud — {other} alerts"),
    }
}

#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, count: usize) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tray_tooltip(count)));
    }
}

#[tauri::command]
fn set_auto_hide_paused(paused: bool) {
    AUTO_HIDE_PAUSED.store(paused, Ordering::Relaxed);
}

#[tauri::command]
fn set_hud_focusable(app: tauri::AppHandle, focusable: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focusable(focusable);
        if focusable {
            let _ = window.set_focus();
        }
    }
}

fn compute_centered_hud_x(
    pos_x: i32,
    curr_w: u32,
    new_w: u32,
    monitor_bounds: Option<(i32, u32)>,
    anchor: &mut Option<HudAnchor>,
) -> i32 {
    // Reuse the stored sub-pixel center across consecutive resizes so alternating
    // odd/even widths never drift horizontally; recompute if the user dragged the pill.
    let center_x = match anchor {
        Some(prev) if prev.last_x == pos_x && prev.last_width == curr_w => prev.center_x,
        _ => pos_x as f64 + curr_w as f64 / 2.0,
    };
    let mut new_x = (center_x - new_w as f64 / 2.0).round() as i32;
    if let Some((mon_x, mon_w)) = monitor_bounds {
        let max_x = mon_x + mon_w as i32 - new_w as i32;
        if max_x >= mon_x {
            new_x = new_x.clamp(mon_x, max_x);
        }
    }
    *anchor = Some(HudAnchor {
        last_x: new_x,
        last_width: new_w,
        center_x,
    });
    new_x
}

#[tauri::command]
fn set_hud_bounds(app: tauri::AppHandle, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window("main") {
        let scale = window.scale_factor().unwrap_or(1.0);
        let new_w = (width.max(40.0) * scale).round().max(1.0) as u32;
        let new_h = (height.max(20.0) * scale).round().max(1.0) as u32;

        if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
            if size.width == new_w && size.height == new_h {
                return;
            }
            let monitor_bounds = window
                .current_monitor()
                .ok()
                .flatten()
                .map(|m| (m.position().x, m.size().width));
            let new_x = if let Ok(mut guard) = HUD_ANCHOR.lock() {
                compute_centered_hud_x(pos.x, size.width, new_w, monitor_bounds, &mut guard)
            } else {
                pos.x + (size.width as i32 - new_w as i32) / 2
            };

            if new_w >= size.width {
                let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                    width: new_w,
                    height: new_h,
                }));
                if new_x != pos.x {
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition { x: new_x, y: pos.y },
                    ));
                }
            } else {
                if new_x != pos.x {
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition { x: new_x, y: pos.y },
                    ));
                }
                let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                    width: new_w,
                    height: new_h,
                }));
            }
            return;
        }

        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
            width: new_w,
            height: new_h,
        }));
    }
}

#[tauri::command]
fn set_voice_enabled(enabled: bool) {
    VOICE_ENABLED.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn send_test_alert(app: tauri::AppHandle) {
    let payload = json!({
        "kind": "agent",
        "repo": "devhud",
        "summary": "Test alert: approve action",
        "actionable": true,
    })
    .to_string();
    let _ = app.emit("hud-alert", payload);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_always_on_top(true);
    }
}

/// Turn a Claude Code hook event body into the alert shape the HUD renders.
/// Anything that is not a Claude hook event is passed through unchanged.
fn normalize_event_payload(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return body.to_string();
    };
    let Some(event) = value.get("hook_event_name").and_then(Value::as_str) else {
        return body.to_string();
    };

    let summary = match event {
        "Stop" => "Claude finished responding".to_string(),
        "Notification" => value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Claude needs attention")
            .to_string(),
        "PermissionRequest" => match value.get("tool_name").and_then(Value::as_str) {
            Some(tool) => format!("Permission needed: {tool}"),
            None => "Permission needed".to_string(),
        },
        other => format!("Claude: {other}"),
    };

    json!({
        "kind": "agent",
        "repo": "claude",
        "summary": summary,
        "actionable": event == "PermissionRequest",
    })
    .to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let screen_size = monitor.size();
                    let win_size = window.outer_size().unwrap_or(tauri::PhysicalSize {
                        width: 300,
                        height: 200,
                    });
                    let x = (screen_size.width as i32 - win_size.width as i32) / 2;
                    let _ =
                        window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                            x,
                            y: 0,
                        }));
                }
            }

            let show_item =
                CheckMenuItem::with_id(app, "toggle", "Show HUD", true, true, None::<&str>)?;
            let bring_front_item =
                MenuItem::with_id(app, "bring_front", "Bring to Front", true, None::<&str>)?;
            let click_through_item = CheckMenuItem::with_id(
                app,
                "click_through",
                "Ghost Mode",
                true,
                false,
                None::<&str>,
            )?;
            let settings_item =
                MenuItem::with_id(app, "settings", "Settings...", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit devhud", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &bring_front_item,
                    &click_through_item,
                    &settings_item,
                    &sep,
                    &quit_item,
                ],
            )?;

            let show_item_menu = show_item.clone();
            let show_item_tray = show_item.clone();

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .menu(&menu)
                .tooltip("devhud — Developer HUD")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "toggle" => toggle_hud(app, &show_item_menu),
                    "bring_front" => force_show_hud(app, &show_item_menu),
                    "click_through" => {
                        let next = !CLICK_THROUGH.load(Ordering::Relaxed);
                        CLICK_THROUGH.store(next, Ordering::Relaxed);
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.set_ignore_cursor_events(next);
                        }
                    }
                    "settings" => {
                        if let Some(win) = app.get_webview_window("settings") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(move |tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_hud(tray.app_handle(), &show_item_tray);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;

            let show_item_hotkeys = show_item.clone();
            for (accelerator, event_name) in REPLY_HOTKEYS {
                let show_item_hotkey = show_item_hotkeys.clone();
                if let Err(err) =
                    app.global_shortcut()
                        .on_shortcut(accelerator, move |app, _shortcut, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            if event_name == "hotkey-voice-reply"
                                && !VOICE_ENABLED.load(Ordering::Relaxed)
                            {
                                return;
                            }
                            focus_hud_for_reply(app, &show_item_hotkey);
                            let _ = app.emit(event_name, ());
                        })
                {
                    eprintln!("[devhud] could not register {accelerator}: {err}");
                }
            }

            let app_handle = app.handle().clone();
            let show_item_http = show_item.clone();
            std::thread::spawn(move || {
                if let Ok(listener) = TcpListener::bind("127.0.0.1:4789") {
                    for stream in listener.incoming().flatten() {
                        let mut stream = stream;
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                        let mut response_body = "ok".to_string();
                        if let Ok(Some((request_line, body))) = read_local_request(&mut stream) {
                            if request_line == "GET /reply HTTP/1.0"
                                || request_line == "GET /reply HTTP/1.1"
                            {
                                response_body = REPLY_QUEUE
                                    .lock()
                                    .ok()
                                    .and_then(|mut q| q.pop_front())
                                    .unwrap_or_default();
                            } else if (request_line == "POST /event HTTP/1.0"
                                || request_line == "POST /event HTTP/1.1")
                                && !body.is_empty()
                            {
                                match event_action(BRIDGE_ENABLED.load(Ordering::Relaxed), &body) {
                                    EventAction::Paused => {
                                        // Accepted but ignored: reply with an empty
                                        // hook result, and touch neither the window
                                        // nor the tray.
                                        response_body = "{}".to_string();
                                    }
                                    EventAction::Emit(payload) => {
                                        let _ = app_handle.emit("hud-alert", payload);
                                        response_body = "{}".to_string();
                                        if let Some(win) = app_handle.get_webview_window("main")
                                        {
                                            let _ = win.show();
                                            let _ = win.set_always_on_top(true);
                                        }
                                        let _ = show_item_http.set_checked(true);
                                        let generation =
                                            ALERT_GEN.fetch_add(1, Ordering::Relaxed) + 1;
                                        schedule_auto_hide(
                                            app_handle.clone(),
                                            show_item_http.clone(),
                                            generation,
                                        );
                                    }
                                }
                            }
                        }
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                            response_body.len(),
                            response_body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            send_hud_reply,
            install_claude_hook,
            check_claude_hook_status,
            set_tray_tooltip,
            set_auto_hide_paused,
            set_bridge_enabled,
            set_hud_focusable,
            set_hud_bounds,
            set_voice_enabled,
            send_test_alert
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn local_http_parser_requires_bounded_body_and_no_browser_origin() {
        let request =
            b"POST /event HTTP/1.1\r\nHost: 127.0.0.1:4789\r\nContent-Length: 2\r\n\r\n{}";
        let parsed = read_local_request(&mut Cursor::new(request)).expect("read request");
        assert_eq!(parsed, Some(("POST /event HTTP/1.1".into(), "{}".into())));

        let browser_request = b"POST /event HTTP/1.1\r\nOrigin: https://attacker.example\r\nContent-Length: 2\r\n\r\n{}";
        assert_eq!(
            read_local_request(&mut Cursor::new(browser_request)).unwrap(),
            None
        );

        let oversized = format!(
            "POST /event HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            MAX_HTTP_BODY_BYTES + 1
        );
        assert_eq!(
            read_local_request(&mut Cursor::new(oversized)).unwrap(),
            None
        );

        let chunked = b"POST /event HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n";
        assert_eq!(read_local_request(&mut Cursor::new(chunked)).unwrap(), None);
    }

    fn merged(settings: Value) -> Value {
        let mut settings = settings;
        merge_claude_hooks(&mut settings).expect("merge should succeed");
        settings
    }

    fn devhud_hook_count(value: &Value, needle: &str) -> usize {
        match value {
            Value::String(text) => usize::from(text.contains(needle)),
            Value::Array(items) => items
                .iter()
                .map(|item| devhud_hook_count(item, needle))
                .sum(),
            Value::Object(map) => map
                .values()
                .map(|item| devhud_hook_count(item, needle))
                .sum(),
            _ => 0,
        }
    }

    #[test]
    fn reply_hotkeys_parse_and_are_unique() {
        let mut seen = Vec::new();
        for (accelerator, event_name) in REPLY_HOTKEYS {
            let parsed = accelerator
                .parse::<tauri_plugin_global_shortcut::Shortcut>()
                .unwrap_or_else(|e| panic!("{accelerator} is not a valid accelerator: {e}"));
            assert!(
                !seen.contains(&parsed),
                "{accelerator} is registered more than once"
            );
            seen.push(parsed);
            assert!(
                event_name.starts_with("hotkey-"),
                "{event_name} should be a hotkey-* frontend event"
            );
        }
        assert_eq!(seen.len(), 2);
    }

    #[test]
    fn empty_settings_get_all_three_hooks() {
        let settings = merged(json!({}));
        for event in CLAUDE_HOOK_EVENTS {
            assert_eq!(
                devhud_hook_count(&settings["hooks"][event], DEVHUD_EVENT_URL),
                1,
                "{event} should hold exactly one devhud hook"
            );
            assert_eq!(
                settings["hooks"][event][0]["hooks"][0]["type"],
                json!("http")
            );
        }
    }

    #[test]
    fn existing_settings_are_preserved() {
        let original = json!({
            "model": "opus",
            "theme": "dark",
            "permissions": { "allow": ["Bash(npm test)"] },
            "hooks": {
                "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "notify-send done" }] }],
                "SessionStart": [{ "matcher": "startup", "hooks": [{ "type": "command", "command": "echo hi" }] }],
            },
        });

        let settings = merged(original.clone());
        let mut unmerged = settings.clone();
        let report = merge_claude_hooks(&mut unmerged).expect("second merge ok");

        assert_eq!(unmerged, settings, "second merge must not change anything");
        assert!(report.added.is_empty());
        assert_eq!(report.already_present.len(), CLAUDE_HOOK_EVENTS.len());

        assert_eq!(settings["model"], json!("opus"));
        assert_eq!(settings["theme"], json!("dark"));
        assert_eq!(
            settings["permissions"],
            json!({ "allow": ["Bash(npm test)"] })
        );
        assert_eq!(
            settings["hooks"]["SessionStart"], original["hooks"]["SessionStart"],
            "unrelated hook events must survive untouched"
        );
        assert_eq!(
            settings["hooks"]["Stop"][0]["hooks"][0]["command"],
            json!("notify-send done"),
            "an existing Stop handler must stay first and unchanged"
        );
        assert_eq!(
            devhud_hook_count(&settings["hooks"]["Stop"], DEVHUD_EVENT_URL),
            1
        );
    }

    #[test]
    fn a_hand_edited_event_is_skipped_not_clobbered() {
        let original = json!({
            "hooks": { "Notification": "see docs/notifications.txt" },
        });

        let mut settings = original.clone();
        let report = merge_claude_hooks(&mut settings).expect("merge ok");

        assert_eq!(report.skipped, vec!["Notification".to_string()]);
        assert_eq!(
            settings["hooks"]["Notification"],
            original["hooks"]["Notification"]
        );
        assert_eq!(report.added.len(), 2);
    }

    #[test]
    fn non_object_roots_are_rejected() {
        let mut settings = json!(["not", "an", "object"]);
        assert!(merge_claude_hooks(&mut settings).is_err());
        assert_eq!(settings, json!(["not", "an", "object"]));
    }

    #[test]
    fn install_creates_missing_file_and_is_idempotent_on_disk() {
        let dir = std::env::temp_dir().join(format!("devhud-hook-test-{}", std::process::id()));
        let path = dir.join(".claude").join("settings.json");
        let _ = std::fs::remove_dir_all(&dir);

        let first = install_claude_hook_at(&path).expect("create settings");
        assert_eq!(first.added.len(), CLAUDE_HOOK_EVENTS.len());
        assert!(path.exists(), "the settings file should be created");

        let written = std::fs::read_to_string(&path).expect("read back");
        let parsed: Value = serde_json::from_str(&written).expect("valid JSON on disk");
        assert_eq!(
            devhud_hook_count(&parsed, DEVHUD_EVENT_URL),
            CLAUDE_HOOK_EVENTS.len()
        );

        let second = install_claude_hook_at(&path).expect("second install");
        assert!(second.added.is_empty(), "second run adds nothing");
        assert_eq!(second.already_present.len(), CLAUDE_HOOK_EVENTS.len());
        assert_eq!(
            std::fs::read_to_string(&path).expect("read back again"),
            written,
            "a no-op install must not rewrite the file"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_json_on_disk_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("devhud-hook-bad-{}", std::process::id()));
        let path = dir.join("settings.json");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(&path, "{ not json").expect("seed bad file");

        assert!(install_claude_hook_at(&path).is_err());
        assert_eq!(
            std::fs::read_to_string(&path).expect("read back"),
            "{ not json",
            "unparseable settings must never be overwritten"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_hook_bodies_become_hud_alerts() {
        let stop = normalize_event_payload(r#"{"hook_event_name":"Stop"}"#);
        let stop: Value = serde_json::from_str(&stop).expect("valid alert JSON");
        assert_eq!(stop["summary"], json!("Claude finished responding"));
        assert_eq!(stop["actionable"], json!(false));

        let permission = normalize_event_payload(
            r#"{"hook_event_name":"PermissionRequest","tool_name":"Bash"}"#,
        );
        let permission: Value = serde_json::from_str(&permission).expect("valid alert JSON");
        assert_eq!(permission["summary"], json!("Permission needed: Bash"));
        assert_eq!(permission["actionable"], json!(true));
    }

    #[test]
    fn plain_agent_payloads_pass_through() {
        let body = r#"{"kind":"ci","repo":"devhud","summary":"build red"}"#;
        assert_eq!(normalize_event_payload(body), body);
        assert_eq!(normalize_event_payload("not json"), "not json");
    }

    #[test]
    fn bridge_off_acknowledges_without_emitting() {
        let claude_stop = r#"{"hook_event_name":"Stop"}"#;

        assert_eq!(event_action(false, claude_stop), EventAction::Paused);
        assert_eq!(
            event_action(false, r#"{"kind":"ci","repo":"devhud"}"#),
            EventAction::Paused,
            "the bridge toggle must silence ordinary agent payloads too"
        );

        let EventAction::Emit(payload) = event_action(true, claude_stop) else {
            panic!("a running bridge should emit");
        };
        let payload: Value = serde_json::from_str(&payload).expect("alert JSON");
        assert_eq!(payload["summary"], json!("Claude finished responding"));

        set_bridge_enabled(false);
        assert!(!BRIDGE_ENABLED.load(Ordering::Relaxed));
        set_bridge_enabled(true);
        assert!(
            BRIDGE_ENABLED.load(Ordering::Relaxed),
            "the bridge toggle must be reversible"
        );
    }

    #[test]
    fn auto_hide_respects_pause_and_newer_alerts() {
        assert!(auto_hide_allowed(3, 3, false));
        assert!(!auto_hide_allowed(3, 3, true), "a paused HUD keeps its alert");
        assert!(
            !auto_hide_allowed(3, 4, false),
            "a newer alert supersedes the older hide"
        );
        assert!(!auto_hide_allowed(3, 4, true));

        set_auto_hide_paused(true);
        assert!(AUTO_HIDE_PAUSED.load(Ordering::Relaxed));
        set_auto_hide_paused(false);
        assert!(
            !AUTO_HIDE_PAUSED.load(Ordering::Relaxed),
            "the pause must be reversible"
        );
    }

    #[test]
    fn tooltip_words_each_alert_count() {
        assert_eq!(tray_tooltip(0), "devhud — All clear");
        assert_eq!(tray_tooltip(1), "devhud — 1 alert");
        assert_eq!(tray_tooltip(2), "devhud — 2 alerts");
        assert_eq!(tray_tooltip(8), "devhud — 8 alerts");
        assert_eq!(tray_tooltip(usize::MAX), format!("devhud — {} alerts", usize::MAX));
        assert_ne!(
            tray_tooltip(0),
            tray_tooltip(1),
            "all clear and one alert must read differently"
        );
        assert!(
            !tray_tooltip(1).contains("alerts"),
            "a single alert should stay singular"
        );
    }

    #[test]
    fn hook_status_reflects_the_settings_file() {
        let dir = std::env::temp_dir().join(format!("devhud-hook-status-{}", std::process::id()));
        let path = dir.join(".claude").join("settings.json");
        let _ = std::fs::remove_dir_all(&dir);

        assert!(
            !check_claude_hook_status_at(&path),
            "a missing settings file is not connected"
        );

        install_claude_hook_at(&path).expect("install hook");
        assert!(
            check_claude_hook_status_at(&path),
            "a freshly installed hook should report connected"
        );

        let unrelated = dir.join("unrelated.json");
        std::fs::write(
            &unrelated,
            json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "echo hi" }] }] } })
                .to_string(),
        )
        .expect("seed unrelated settings");
        assert!(
            !check_claude_hook_status_at(&unrelated),
            "other hooks alone are not a devhud connection"
        );

        let elsewhere = dir.join("elsewhere.json");
        std::fs::write(
            &elsewhere,
            json!({ "permissions": { "allow": [DEVHUD_EVENT_URL] } }).to_string(),
        )
        .expect("seed misplaced url");
        assert!(
            !check_claude_hook_status_at(&elsewhere),
            "the url outside the hooks section does not count"
        );

        let broken = dir.join("broken.json");
        std::fs::write(&broken, "{ not json").expect("seed broken settings");
        assert!(
            !check_claude_hook_status_at(&broken),
            "unparseable settings report not connected"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hud_bounds_center_stays_stable_across_resizes() {
        let mut anchor = None;
        let x_expand = compute_centered_hud_x(900, 120, 465, Some((0, 1920)), &mut anchor);
        assert_eq!(x_expand, 728);
        let x_collapse =
            compute_centered_hud_x(x_expand, 465, 120, Some((0, 1920)), &mut anchor);
        assert_eq!(x_collapse, 900);

        // A user drag changes pos_x externally, so the anchor resets to the new center.
        let x_dragged = compute_centered_hud_x(20, 120, 465, Some((0, 1920)), &mut anchor);
        assert_eq!(x_dragged, 0);
    }
}
