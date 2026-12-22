use serde::Serialize;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;
use tauri::{
    Emitter, Manager,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{HWND, POINT},
    UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
    UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, SetForegroundWindow},
};

static CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
/// Open alerts, mirrored from the frontend so tray clicks can do the right thing.
static ALERT_COUNT: AtomicUsize = AtomicUsize::new(0);
/// Foreground window captured before the HUD takes keyboard focus, so closing
/// quick reply hands focus back to the game or editor the user came from.
static PREV_FOREGROUND: AtomicIsize = AtomicIsize::new(0);
/// A polling watcher for clicks outside the HUD; manages its own thread.
static OUTSIDE_WATCH: AtomicBool = AtomicBool::new(false);
/// Master switch for `POST /event`. Off means agents are acknowledged but the
/// HUD stays quiet.
static BRIDGE_ENABLED: AtomicBool = AtomicBool::new(true);
/// Mirrors the Settings `Voice reply` toggle so the global `Alt+V`
/// shortcut never steals focus when voice input is turned off.
static VOICE_ENABLED: AtomicBool = AtomicBool::new(false);
/// Tracks whether `Alt+V` is currently held down so auto-repeat presses are ignored.
static VOICE_KEY_HELD: AtomicBool = AtomicBool::new(false);
static VOICE_CHILD: Mutex<Option<Child>> = Mutex::new(None);
static VOICE_GENERATION: AtomicU64 = AtomicU64::new(0);
static REPLY_QUEUE: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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

const VOICE_DICTATION_SCRIPT: &str = include_str!("voice_dictation.ps1");

/// Where agents and hooks deliver events into the HUD.
const DEVHUD_EVENT_URL: &str = "http://127.0.0.1:4789/event";

/// Logical size the panel needs before its first painted animation frame. The
/// window is widened while still hidden, so the Genie curtain never clips.
const HUD_PANEL_WIDTH: f64 = 372.0;
const HUD_PANEL_MIN_HEIGHT: f64 = 96.0;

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TargetSession {
    hwnd: isize,
    title: String,
    harness: String,
}

#[cfg(windows)]
fn get_process_exe_name(hwnd: HWND) -> String {
    use windows_sys::Win32::Foundation::{BOOL, HANDLE};
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    unsafe extern "system" {
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: BOOL, dw_process_id: u32) -> HANDLE;
        fn QueryFullProcessImageNameW(
            h_process: HANDLE,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> BOOL;
        fn CloseHandle(h_object: HANDLE) -> BOOL;
    }

    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return String::new();
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 260];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(handle);
        if ok == 0 || size == 0 {
            return String::new();
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        full.rsplit('\\')
            .next()
            .unwrap_or("")
            .to_lowercase()
    }
}

#[cfg(windows)]
fn classify_window_harness(exe: &str, title: &str) -> Option<&'static str> {
    let lower = title.to_lowercase();
    if lower.contains("devhud") {
        return None;
    }
    let is_terminal = matches!(
        exe,
        "windowsterminal.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "cmd.exe"
            | "warp.exe"
            | "alacritty.exe"
            | "wezterm-gui.exe"
    );
    match exe {
        "codex.exe" => Some("codex"),
        "claude.exe" => Some("claude"),
        "opencode.exe" => Some("opencode"),
        "cursor.exe" => Some("cursor"),
        "hermes.exe" => Some("hermes"),
        _ if is_terminal => {
            if lower.contains("codex") {
                Some("codex")
            } else if lower.contains("claude") {
                Some("claude")
            } else if lower.contains("opencode") {
                Some("opencode")
            } else if lower.contains("hermes") {
                Some("hermes")
            } else {
                Some("other")
            }
        }
        _ => None,
    }
}

#[cfg(windows)]
#[tauri::command]
fn list_target_sessions() -> Vec<TargetSession> {
    use windows_sys::Win32::Foundation::{BOOL, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, IsWindowVisible};

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]).trim().to_string();
        if title.is_empty() {
            return 1;
        }
        let exe = get_process_exe_name(hwnd);
        if let Some(harness) = classify_window_harness(&exe, &title) {
            let list = &mut *(lparam as *mut Vec<TargetSession>);
            list.push(TargetSession {
                hwnd: hwnd as isize,
                title,
                harness: harness.to_string(),
            });
        }
        1
    }

    let mut sessions: Vec<TargetSession> = Vec::new();
    unsafe {
        EnumWindows(Some(enum_proc), &mut sessions as *mut Vec<TargetSession> as LPARAM);
    }
    sessions
}

#[cfg(not(windows))]
#[tauri::command]
fn list_target_sessions() -> Vec<TargetSession> {
    Vec::new()
}

#[tauri::command]
fn send_hud_reply(payload: String) {
    if let Ok(parsed) = serde_json::from_str::<Value>(&payload) {
        if parsed.get("type").and_then(|t| t.as_str()) == Some("message") {
            if let Some(text) = parsed.get("text").and_then(|t| t.as_str()) {
                let text = text.to_string();
                let target_hwnd = parsed
                    .get("hwnd")
                    .and_then(|v| v.as_i64())
                    .map(|v| v as isize)
                    .unwrap_or(0);
                #[cfg(windows)]
                std::thread::spawn(move || {
                    use std::os::windows::process::CommandExt;
                    let _ = std::process::Command::new("powershell")
                        .args(["-NoProfile", "-Command", "Set-Clipboard -Value $env:DEVHUD_REPLY_TEXT"])
                        .env("DEVHUD_REPLY_TEXT", &text)
                        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                        .output();
                    std::thread::sleep(std::time::Duration::from_millis(80));
                    let target = if target_hwnd != 0 {
                        target_hwnd
                    } else {
                        PREV_FOREGROUND.load(Ordering::Relaxed)
                    };
                    if target != 0 {
                        unsafe {
                            SetForegroundWindow(target as *mut core::ffi::c_void);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(30));
                    }
                    unsafe extern "system" {
                        fn keybd_event(b_vk: u8, b_scan: u8, dw_flags: u32, dw_extra_info: usize);
                    }
                    const KEYEVENTF_KEYUP: u32 = 0x0002;
                    const VK_CONTROL: u8 = 0x11;
                    const VK_V: u8 = 0x56;
                    unsafe {
                        keybd_event(VK_CONTROL, 0, 0, 0);
                        keybd_event(VK_V, 0, 0, 0);
                        keybd_event(VK_V, 0, KEYEVENTF_KEYUP, 0);
                        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0);
                    }
                });
            }
        }
    }
    if let Ok(mut q) = REPLY_QUEUE.lock() {
        q.push_back(payload);
        if q.len() > 32 {
            q.pop_front();
        }
    }
}

/// Remember the window that owned the desktop before the HUD took focus.
#[cfg(windows)]
fn remember_foreground(window: &tauri::WebviewWindow) {
    let current = unsafe { GetForegroundWindow() } as isize;
    let own = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    if current != 0 && current != own {
        PREV_FOREGROUND.store(current, Ordering::Relaxed);
    }
}

#[cfg(not(windows))]
fn remember_foreground(_window: &tauri::WebviewWindow) {}

#[cfg(windows)]
fn restore_foreground() {
    let prev = PREV_FOREGROUND.swap(0, Ordering::Relaxed);
    if prev != 0 {
        unsafe {
            SetForegroundWindow(prev as HWND);
        }
    }
}

#[cfg(not(windows))]
fn restore_foreground() {}

#[cfg(windows)]
fn left_button_down() -> bool {
    let state = unsafe { GetAsyncKeyState(VK_LBUTTON as i32) };
    state < 0
}

#[cfg(not(windows))]
fn left_button_down() -> bool {
    false
}

#[cfg(windows)]
fn cursor_position() -> Option<(i32, i32)> {
    let mut point = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut point) } == 0 {
        None
    } else {
        Some((point.x, point.y))
    }
}

#[cfg(not(windows))]
fn cursor_position() -> Option<(i32, i32)> {
    None
}

/// Widen the window while it is still hidden, then show it without activating,
/// so the first painted frame already has the panel's final width.
fn show_hud_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        // Always resize first, even if already visible, so the Genie capture
        // has the correct width from the very first frame.
        resize_hud(&window, HUD_PANEL_WIDTH, HUD_PANEL_MIN_HEIGHT);
        let _ = window.set_ignore_cursor_events(CLICK_THROUGH.load(Ordering::Relaxed));
        let _ = window.show();
        let _ = window.set_always_on_top(true);
    }
}

/// Deliver the alert first, then reveal the window. The hidden webview still
/// commits the new state, so the screenshot-free first frame shows the alert
/// count instead of a placeholder pill.
fn reveal_for_alert(app: &tauri::AppHandle, payload: String) {
    let already_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let _ = app.emit("hud-alert", payload);
    if !already_visible {
        std::thread::sleep(Duration::from_millis(200));
        show_hud_window(app);
    }
}

fn force_show_hud(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    show_hud_window(app);
    let _ = show_item.set_checked(true);
}

/// Tray click. With no alerts there is no feed to show, so summon quick reply
/// instead of leaving an empty window behind.
fn toggle_hud(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        if ALERT_COUNT.load(Ordering::Relaxed) > 0 {
            // Pending alerts keep the pill on screen; collapse to it instead of
            // hiding the queue, which the alert-driven lifecycle would re-show.
            let _ = app.emit("hud-collapse", ());
        } else {
            let _ = window.hide();
            let _ = show_item.set_checked(false);
        }
        return;
    }
    if ALERT_COUNT.load(Ordering::Relaxed) == 0 {
        focus_hud_for_reply(app, show_item);
        let _ = app.emit("hotkey-quick-reply", ());
    } else {
        show_hud_window(app);
        let _ = show_item.set_checked(true);
    }
}

/// Bring the HUD forward for keyboard use: the window is declared
/// `focusable: false` in tauri.conf.json so it never steals focus from games,
/// so it has to become focusable before it can accept a quick or voice reply.
fn focus_hud_for_reply(app: &tauri::AppHandle, show_item: &CheckMenuItem<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        remember_foreground(&window);
        resize_hud(&window, HUD_PANEL_WIDTH, HUD_PANEL_MIN_HEIGHT);
        let _ = window.set_ignore_cursor_events(CLICK_THROUGH.load(Ordering::Relaxed));
        let _ = window.set_focusable(true);
        let _ = window.show();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = show_item.set_checked(true);
    }
}

fn click_inside_hud(
    x: i32,
    y: i32,
    win_x: i32,
    win_y: i32,
    win_w: u32,
    win_h: u32,
) -> bool {
    x >= win_x && x < win_x + win_w as i32 && y >= win_y && y < win_y + win_h as i32
}

/// Close the panel when the user clicks anywhere outside it. A focus-change
/// event cannot do this while a game owns focus and the HUD stays
/// non-activating, so poll the left button only while the panel is open.
#[tauri::command]
fn watch_outside_click(app: tauri::AppHandle, active: bool) {
    if !active {
        OUTSIDE_WATCH.store(false, Ordering::Relaxed);
        return;
    }
    if OUTSIDE_WATCH.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut was_down = left_button_down();
        while OUTSIDE_WATCH.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(24));
            let down = left_button_down();
            let pressed = down && !was_down;
            was_down = down;
            // Ignore the click that opened the HUD (tray item, hotkey, pill).
            if !pressed || started.elapsed() < Duration::from_millis(260) {
                continue;
            }
            let Some(window) = app.get_webview_window("main") else {
                break;
            };
            let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
                continue;
            };
            let Some((x, y)) = cursor_position() else {
                continue;
            };
            if !click_inside_hud(
                x,
                y,
                pos.x,
                pos.y,
                size.width,
                size.height,
            ) {
                OUTSIDE_WATCH.store(false, Ordering::Relaxed);
                let _ = app.emit("hud-outside-click", ());
            }
        }
    });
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

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessStatus {
    id: String,
    installed: bool,
    connected: bool,
}

fn cli_on_path(bin: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    let candidates: Vec<String> = if cfg!(windows) {
        vec![format!("{bin}.exe"), format!("{bin}.cmd"), bin.to_string()]
    } else {
        vec![bin.to_string()]
    };
    std::env::split_paths(&path_var).any(|dir| {
        candidates
            .iter()
            .any(|name| dir.join(name).is_file())
    })
}

fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
}

fn codex_config_path() -> Result<std::path::PathBuf, String> {
    home_dir()
        .map(|h| h.join(".codex").join("config.toml"))
        .ok_or_else(|| "Could not locate home directory".to_string())
}

fn opencode_config_path() -> Result<std::path::PathBuf, String> {
    home_dir()
        .map(|h| h.join(".config").join("opencode").join("opencode.json"))
        .ok_or_else(|| "Could not locate home directory".to_string())
}

fn show_settings_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn has_connected_harness(statuses: &[HarnessStatus]) -> bool {
    statuses.iter().any(|status| status.connected)
}

#[tauri::command]
fn tray_action(app: tauri::AppHandle, action: String) {
    if let Some(tray_win) = app.get_webview_window("tray") {
        let _ = tray_win.hide();
    }
    match action.as_str() {
        "quick_reply" => {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
            let _ = app.emit("hotkey-quick-reply", ());
        }
        "test_alert" => {
            let payload = serde_json::json!({
                "kind": "info",
                "repo": "devhud",
                "summary": "Test notification from tray",
                "actionable": false
            })
            .to_string();
            let _ = app.emit("hud-alert", payload);
        }
        "click_through" => {
            let next = !CLICK_THROUGH.load(Ordering::Relaxed);
            CLICK_THROUGH.store(next, Ordering::Relaxed);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_ignore_cursor_events(next);
            }
        }
        "settings" => {
            show_settings_window(&app);
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

#[tauri::command]
fn play_notification_sound(actionable: bool) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn MessageBeep(u_type: u32) -> i32;
        }
        // MB_ICONASTERISK (0x40) for info, MB_ICONEXCLAMATION (0x30) for approvals
        let kind = if actionable { 0x0000_0030 } else { 0x0000_0040 };
        unsafe {
            MessageBeep(kind);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = actionable;
}

#[tauri::command]
fn check_harness_statuses() -> Vec<HarnessStatus> {
    let home = home_dir();

    let claude_installed = cli_on_path("claude");
    let claude_connected = claude_installed && check_claude_hook_status();

    let codex_installed = cli_on_path("codex")
        || home.as_ref().is_some_and(|h| h.join(".codex").is_dir());
    let codex_connected = codex_installed
        && codex_config_path()
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .is_some_and(|raw| raw.contains(DEVHUD_EVENT_URL));

    let opencode_installed = cli_on_path("opencode")
        || home.as_ref().is_some_and(|h| {
            h.join(".config").join("opencode").is_dir() || h.join(".opencode").is_dir()
        });
    let opencode_connected = opencode_installed
        && opencode_config_path()
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .is_some_and(|raw| raw.contains(DEVHUD_EVENT_URL));

    vec![
        HarnessStatus {
            id: "claude".to_string(),
            installed: claude_installed,
            connected: claude_connected,
        },
        HarnessStatus {
            id: "codex".to_string(),
            installed: codex_installed,
            connected: codex_connected,
        },
        HarnessStatus {
            id: "opencode".to_string(),
            installed: opencode_installed,
            connected: opencode_connected,
        },
    ]
}

#[tauri::command]
fn install_harness_hook(harness: String) -> Result<String, String> {
    match harness.as_str() {
        "claude" => {
            let report = install_claude_hook()?;
            Ok(format!("Updated {}", report.path))
        }
        "codex" => {
            let path = codex_config_path()?;
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let existing = std::fs::read_to_string(&path).unwrap_or_default();
            if existing.contains(DEVHUD_EVENT_URL) {
                return Ok("Codex is already connected to devhud.".to_string());
            }
            if existing.lines().any(|line| {
                let trimmed = line.trim_start();
                trimmed.starts_with("notify") && trimmed[6..].trim_start().starts_with('=')
            }) {
                return Err(
                    "~/.codex/config.toml already has a `notify` hook. Use the Codex setup prompt below instead so devhud doesn't overwrite it."
                        .to_string(),
                );
            }
            let snippet = format!(
                "# devhud notifications\nnotify = [\"powershell\", \"-NoProfile\", \"-Command\", \"Invoke-RestMethod -Uri '{DEVHUD_EVENT_URL}' -Method Post -ContentType 'application/json' -Body (ConvertTo-Json @{{ agent = 'Codex'; title = 'Task update'; body = ($args -join ' '); kind = 'info' }}) | Out-Null\"]\n"
            );
            let next = if existing.is_empty() {
                snippet
            } else {
                format!("{snippet}\n{existing}")
            };
            std::fs::write(&path, next).map_err(|e| e.to_string())?;
            Ok("Added devhud notify hook to ~/.codex/config.toml.".to_string())
        }
        "opencode" => {
            let path = opencode_config_path()?;
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut root: Value = std::fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_else(|| serde_json::json!({}));
            if value_mentions(&root, DEVHUD_EVENT_URL) {
                return Ok("OpenCode is already connected to devhud.".to_string());
            }
            let obj = root
                .as_object_mut()
                .ok_or_else(|| "opencode.json root is not a JSON object".to_string())?;
            obj.insert(
                "devhud".to_string(),
                serde_json::json!({ "eventUrl": DEVHUD_EVENT_URL }),
            );
            let formatted = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
            std::fs::write(&path, format!("{formatted}\n")).map_err(|e| e.to_string())?;
            Ok("Added devhud eventUrl to ~/.config/opencode/opencode.json.".to_string())
        }
        _ => Err(format!("Unknown harness: {harness}")),
    }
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
    ALERT_COUNT.store(count, Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tray_tooltip(count)));
    }
}

#[tauri::command]
fn set_hud_focusable(app: tauri::AppHandle, focusable: bool) {
    if let Some(window) = app.get_webview_window("main") {
        if focusable {
            remember_foreground(&window);
            let _ = window.set_focusable(true);
            let _ = window.set_focus();
        } else {
            let _ = window.set_focusable(false);
            // Quick reply owned the keyboard; hand it back where it came from.
            restore_foreground();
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

/// Resize the pill or panel around its horizontal centre, in logical pixels.
fn resize_hud(window: &tauri::WebviewWindow, width: f64, height: f64) {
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

#[tauri::command]
fn set_hud_bounds(app: tauri::AppHandle, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window("main") {
        resize_hud(&window, width, height);
    }
}

#[tauri::command]
fn set_voice_enabled(enabled: bool) {
    VOICE_ENABLED.store(enabled, Ordering::Relaxed);
    if !enabled {
        VOICE_KEY_HELD.store(false, Ordering::Relaxed);
    }
}

fn stop_voice_dictation_process() {
    if let Ok(mut slot) = VOICE_CHILD.lock() {
        if let Some(mut child) = slot.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
fn start_voice_dictation(app: tauri::AppHandle) {
    let generation = VOICE_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    stop_voice_dictation_process();

    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            VOICE_DICTATION_SCRIPT,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let emit_error = |message: String| {
        let _ = app.emit(
            "voice-dictation",
            json!({ "kind": "error", "message": message }).to_string(),
        );
    };

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            emit_error(format!("Could not start Windows speech recognition: {err}"));
            return;
        }
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        emit_error("Windows speech recognition did not open an output stream.".into());
        return;
    };
    // A stop may land while the process is spawning: only keep the child if this
    // session is still the current one, otherwise kill it so it cannot linger.
    let mut pending = Some(child);
    if let Ok(mut slot) = VOICE_CHILD.lock() {
        if VOICE_GENERATION.load(Ordering::SeqCst) == generation {
            *slot = pending.take();
        }
    }
    if let Some(mut orphan) = pending {
        let _ = orphan.kill();
        let _ = orphan.wait();
        return;
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if VOICE_GENERATION.load(Ordering::SeqCst) != generation {
                break;
            }
            let line = line.trim().trim_start_matches('\u{feff}');
            if !line.is_empty() {
                let _ = app_handle.emit("voice-dictation", line.to_string());
            }
        }
        if VOICE_GENERATION.load(Ordering::SeqCst) == generation {
            let _ = app_handle.emit("voice-dictation", json!({ "kind": "closed" }).to_string());
        }
    });
}

#[tauri::command]
fn stop_voice_dictation() {
    VOICE_GENERATION.fetch_add(1, Ordering::SeqCst);
    stop_voice_dictation_process();
}

fn voice_shortcut_event(
    enabled: bool,
    held: &AtomicBool,
    state: ShortcutState,
) -> Option<&'static str> {
    match state {
        ShortcutState::Pressed => {
            if !enabled || held.swap(true, Ordering::Relaxed) {
                return None;
            }
            Some("hotkey-voice-reply")
        }
        ShortcutState::Released => {
            held.store(false, Ordering::Relaxed);
            enabled.then_some("hotkey-voice-reply-released")
        }
    }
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
    reveal_for_alert(&app, payload);
}

/// Turn a Claude Code hook event body into the alert shape the HUD renders.
/// Anything that is not a Claude hook event is passed through unchanged.
fn normalize_event_payload(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return body.to_string();
    };
    if let Some(event) = value.get("hook_event_name").and_then(Value::as_str) {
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

        return json!({
            "kind": "agent",
            "repo": "claude",
            "summary": summary,
            "actionable": event == "PermissionRequest",
        })
        .to_string();
    }

    if value.get("title").is_some() || value.get("agent").is_some() {
        let repo = value
            .get("agent")
            .and_then(Value::as_str)
            .or_else(|| value.get("repo").and_then(Value::as_str))
            .unwrap_or("agent");
        let title = value
            .get("title")
            .and_then(Value::as_str)
            .or_else(|| value.get("summary").and_then(Value::as_str))
            .unwrap_or("Update");
        let detail = value.get("body").and_then(Value::as_str);
        let summary = match detail {
            Some(d) if !d.is_empty() && d != title => format!("{title} — {d}"),
            _ => title.to_string(),
        };
        let raw_kind = value.get("kind").and_then(Value::as_str).unwrap_or("info");
        let actionable = value
            .get("actionable")
            .and_then(Value::as_bool)
            .unwrap_or(raw_kind == "approval");

        return json!({
            "kind": "agent",
            "repo": repo,
            "summary": summary,
            "actionable": actionable,
        })
        .to_string();
    }

    body.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_settings_window(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == "settings" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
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
                CheckMenuItem::with_id(app, "toggle", "Quick Reply (Alt+G)", true, true, None::<&str>)?;
            let test_alert_item =
                MenuItem::with_id(app, "test_alert", "Send Test Alert", true, None::<&str>)?;
            let click_through_item = CheckMenuItem::with_id(
                app,
                "click_through",
                "Click-Through Mode",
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
                    &test_alert_item,
                    &click_through_item,
                    &settings_item,
                    &sep,
                    &quit_item,
                ],
            )?;

            let show_item_tray = show_item.clone();

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("devhud — Developer HUD")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(move |tray, event| {
                    if let TrayIconEvent::Click {
                        button,
                        button_state: MouseButtonState::Up,
                        position,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if button == MouseButton::Right {
                            if let Some(tray_win) = app.get_webview_window("tray") {
                                let x = (position.x as i32 - 110).max(8);
                                let y = (position.y as i32 - 212).max(8);
                                let _ = tray_win.set_position(tauri::Position::Physical(
                                    tauri::PhysicalPosition { x, y },
                                ));
                                let _ = tray_win.show();
                                let _ = tray_win.set_focus();
                            }
                        } else if button == MouseButton::Left {
                            toggle_hud(app, &show_item_tray);
                        }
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
                            if event_name == "hotkey-voice-reply" {
                                let Some(emit_name) = voice_shortcut_event(
                                    VOICE_ENABLED.load(Ordering::Relaxed),
                                    &VOICE_KEY_HELD,
                                    event.state(),
                                ) else {
                                    return;
                                };
                                if emit_name == "hotkey-voice-reply" {
                                    focus_hud_for_reply(app, &show_item_hotkey);
                                }
                                let _ = app.emit(emit_name, ());
                                return;
                            }
                            if event.state() != ShortcutState::Pressed {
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
                                        reveal_for_alert(&app_handle, payload);
                                        response_body = "{}".to_string();
                                        let _ = show_item_http.set_checked(true);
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

            if !has_connected_harness(&check_harness_statuses()) {
                show_settings_window(app.handle());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            send_hud_reply,
            list_target_sessions,
            install_claude_hook,
            check_claude_hook_status,
            play_notification_sound,
            tray_action,
            check_harness_statuses,
            install_harness_hook,
            set_tray_tooltip,
            set_bridge_enabled,
            set_hud_focusable,
            set_hud_bounds,
            set_voice_enabled,
            start_voice_dictation,
            stop_voice_dictation,
            send_test_alert,
            watch_outside_click
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                VOICE_GENERATION.fetch_add(1, Ordering::SeqCst);
                stop_voice_dictation_process();
            }
        });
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
    fn voice_shortcut_deduplicates_repeats_and_emits_release() {
        let held = AtomicBool::new(false);
        assert_eq!(
            voice_shortcut_event(false, &held, ShortcutState::Pressed),
            None
        );
        assert_eq!(
            voice_shortcut_event(true, &held, ShortcutState::Pressed),
            Some("hotkey-voice-reply")
        );
        assert_eq!(
            voice_shortcut_event(true, &held, ShortcutState::Pressed),
            None
        );
        assert_eq!(
            voice_shortcut_event(true, &held, ShortcutState::Released),
            Some("hotkey-voice-reply-released")
        );
        assert_eq!(
            voice_shortcut_event(true, &held, ShortcutState::Pressed),
            Some("hotkey-voice-reply")
        );
        assert_eq!(
            voice_shortcut_event(false, &held, ShortcutState::Released),
            None
        );
        assert!(!held.load(Ordering::Relaxed));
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
    fn outside_click_ignores_the_hud_surface_but_not_the_game_behind_it() {
        // HUD rect is 1000x540 at (760, 0), i.e. a 1920x1080 top-centre panel.
        assert!(click_inside_hud(768, 10, 760, 0, 1000, 540));
        assert!(click_inside_hud(1259, 539, 760, 0, 1000, 540));
        assert!(!click_inside_hud(700, 10, 760, 0, 1000, 540));
        assert!(!click_inside_hud(1770, 10, 760, 0, 1000, 540));
        assert!(!click_inside_hud(768, 720, 760, 0, 1000, 540));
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
    fn has_connected_harness_detects_any_connected_entry() {
        assert!(!has_connected_harness(&[]));
        assert!(!has_connected_harness(&[HarnessStatus {
            id: "claude".to_string(),
            installed: true,
            connected: false,
        }]));
        assert!(has_connected_harness(&[
            HarnessStatus {
                id: "claude".to_string(),
                installed: true,
                connected: false,
            },
            HarnessStatus {
                id: "codex".to_string(),
                installed: true,
                connected: true,
            },
        ]));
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
