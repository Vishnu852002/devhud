use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};

static CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
static ALERT_GEN: AtomicU64 = AtomicU64::new(0);
static REPLY_QUEUE: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

#[tauri::command]
fn send_hud_reply(payload: String) {
    if let Ok(mut q) = REPLY_QUEUE.lock() {
        q.push_back(payload);
        if q.len() > 32 {
            q.pop_front();
        }
    }
}

fn schedule_auto_hide(app: tauri::AppHandle, show_item: CheckMenuItem<tauri::Wry>, generation: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        if ALERT_GEN.load(Ordering::Relaxed) == generation {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.hide();
            }
            let _ = show_item.set_checked(false);
        }
    });
}

fn set_hud_visible(
    app: &tauri::AppHandle,
    show_item: &CheckMenuItem<tauri::Wry>,
    visible: bool,
) {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let screen_size = monitor.size();
                    let win_size = window.outer_size().unwrap_or(tauri::PhysicalSize {
                        width: 300,
                        height: 200,
                    });
                    let x = (screen_size.width as i32 - win_size.width as i32) / 2;
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition { x, y: 0 },
                    ));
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

            let mut tray_builder = TrayIconBuilder::new()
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

            let app_handle = app.handle().clone();
            let show_item_http = show_item.clone();
            std::thread::spawn(move || {
                if let Ok(listener) = TcpListener::bind("127.0.0.1:4789") {
                    for stream in listener.incoming().flatten() {
                        let mut stream = stream;
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
                        let mut buf = [0u8; 4096];
                        let mut total = 0;
                        while total < buf.len() {
                            match stream.read(&mut buf[total..]) {
                                Ok(0) | Err(_) => break,
                                Ok(n) => {
                                    total += n;
                                    let s = String::from_utf8_lossy(&buf[..total]);
                                    if let Some(idx) = s.find("\r\n\r\n") {
                                        if !s[idx + 4..].trim().is_empty() {
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                        let mut response_body = "ok".to_string();
                        if total > 0 {
                            let req = String::from_utf8_lossy(&buf[..total]);
                            if req.starts_with("GET /reply") {
                                response_body = REPLY_QUEUE
                                    .lock()
                                    .ok()
                                    .and_then(|mut q| q.pop_front())
                                    .unwrap_or_default();
                            } else if let Some(body_idx) = req.find("\r\n\r\n") {
                                let body = req[body_idx + 4..].trim();
                                if !body.is_empty() {
                                    let _ = app_handle.emit("hud-alert", body.to_string());
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.show();
                                        let _ = win.set_always_on_top(true);
                                    }
                                    let _ = show_item_http.set_checked(true);
                                    let generation = ALERT_GEN.fetch_add(1, Ordering::Relaxed) + 1;
                                    schedule_auto_hide(
                                        app_handle.clone(),
                                        show_item_http.clone(),
                                        generation,
                                    );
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
        .invoke_handler(tauri::generate_handler![send_hud_reply])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
