use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindowBuilder};

const MOST: usize = 3;
const WITHIN: Duration = Duration::from_secs(120);

static REVIVING: AtomicBool = AtomicBool::new(false);
static TIMES: Mutex<Vec<Instant>> = Mutex::new(Vec::new());

pub fn reviving() -> bool {
    REVIVING.load(Ordering::SeqCst)
}

fn may_try(times: &mut Vec<Instant>, now: Instant) -> bool {
    times.retain(|one| now.duration_since(*one) < WITHIN);
    if times.len() >= MOST {
        return false;
    }
    times.push(now);
    true
}

fn allowed() -> bool {
    may_try(&mut times_locked(), Instant::now())
}

fn times_locked() -> std::sync::MutexGuard<'static, Vec<Instant>> {
    TIMES.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn rebuild(app: &AppHandle) {
    if REVIVING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let shown = app.get_window("main").is_none_or(|window| window.is_visible().unwrap_or(true));
        if let Some(window) = app.get_window("main") {
            let _ = window.destroy();
        }
        for _ in 0..50 {
            std::thread::sleep(Duration::from_millis(200));
            if app.get_window("main").is_some() {
                continue;
            }
            let Some(config) = app.config().app.windows.first().cloned() else { break };
            let made = WebviewWindowBuilder::from_config(&app, &config).and_then(|one| one.build());
            if made.is_ok() {
                watch(&app);
                crate::fit_main_to_screen(&app);
                if shown {
                    super::tray::show_main(&app);
                }
                break;
            }
        }
        REVIVING.store(false, Ordering::SeqCst);
    });
}

#[cfg(windows)]
pub fn watch(app: &AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;
    let Some(window) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = window.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(move |view, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                if allowed() {
                    rebuild(&app);
                }
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED && allowed() {
                if let Some(view) = view {
                    view.Reload()?;
                }
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn watch(_app: &AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_trying_when_it_keeps_failing() {
        let start = Instant::now();
        let mut times = Vec::new();
        assert!((0..MOST).all(|_| may_try(&mut times, start)));
        assert!(!may_try(&mut times, start));
        assert!(may_try(&mut times, start + WITHIN));
    }
}
