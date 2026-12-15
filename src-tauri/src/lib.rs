use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let screen_size = monitor.size();
                    let win_size = window.outer_size().unwrap_or(tauri::PhysicalSize {
                        width: 360,
                        height: 220,
                    });
                    let x = (screen_size.width as i32 - win_size.width as i32) / 2;
                    let _ = window.set_always_on_top(true);
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition { x, y: 6 },
                    ));
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
