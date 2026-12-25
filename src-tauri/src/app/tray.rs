use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Window};
use tauri_plugin_notification::NotificationExt;

pub const QUIT_REQUESTED: &str = "quit-requested";
pub const HIDDEN_ARG: &str = "--hidden";

const LAST_VERSION: &str = "last-version.txt";

pub fn just_updated(root: &std::path::Path, version: &str) -> bool {
    let path = root.join(LAST_VERSION);
    let last = super::store::read_text(&path).ok().flatten();
    if last.as_deref().map(str::trim) == Some(version) {
        return false;
    }
    let _ = super::store::write(&path, version);
    true
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn ask_to_quit(app: &AppHandle) {
    show_main(app);
    let _ = app.emit_to("main", QUIT_REQUESTED, ());
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Monolab")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit" => ask_to_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn on_close(window: &Window) {
    let app = window.app_handle();
    let mut settings = crate::read_app_settings(app);
    if !settings.close_to_tray {
        ask_to_quit(app);
        return;
    }
    let _ = window.hide();
    if !settings.tray_hint_shown {
        settings.tray_hint_shown = true;
        let _ = crate::write_app_settings(app, &settings);
        let _ = app.notification().builder().title("Monolab").body("Monolab is still running in the tray. Use Quit there to exit.").show();
    }
}

#[tauri::command]
#[specta::specta]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command(async)]
#[specta::specta]
pub fn autostart_enabled(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if on { launcher.enable() } else { launcher.disable() }.map_err(|error| format!("Could not change Start with Windows: {error}"))
}

#[cfg(test)]
mod tests {
    use super::just_updated;

    #[test]
    fn the_window_shows_once_after_an_update() {
        let root = std::env::temp_dir().join(format!("monolab-last-version-{}", std::process::id()));
        std::fs::create_dir_all(&root).expect("folder");
        assert!(just_updated(&root, "1.2.4"));
        assert!(!just_updated(&root, "1.2.4"));
        assert!(just_updated(&root, "1.2.5"));
        assert!(!just_updated(&root, "1.2.5"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
