const LET_GO_AFTER: u64 = 600;

#[derive(Default)]
pub struct Awake {
    pub busy_at: u64,
    held: bool,
}

impl Awake {
    pub fn hold(&mut self, on: bool) {
        if on != self.held {
            self.held = on;
            tell_system(on);
        }
    }
}

pub fn wanted(mode: &str, on: bool, busy: bool, busy_at: &mut u64, now: u64) -> bool {
    match mode {
        "running" => on,
        "players" => {
            if on && busy {
                *busy_at = now;
            }
            on && now.saturating_sub(*busy_at) < LET_GO_AFTER
        }
        _ => false,
    }
}

#[cfg(windows)]
fn tell_system(on: bool) {
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
    unsafe {
        SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
    }
}

#[cfg(not(windows))]
fn tell_system(_on: bool) {}

#[cfg(test)]
mod tests {
    use super::wanted;

    #[test]
    fn lets_go_ten_minutes_after_the_last_player() {
        let mut at = 0;
        assert!(wanted("players", true, true, &mut at, 10_000));
        assert!(wanted("players", true, false, &mut at, 10_599));
        assert!(!wanted("players", true, false, &mut at, 10_600));
        assert!(!wanted("players", false, true, &mut at, 10_601));
    }

    #[test]
    fn running_ignores_players_and_off_never_holds() {
        let mut at = 0;
        assert!(wanted("running", true, false, &mut at, 5));
        assert!(!wanted("running", false, false, &mut at, 5));
        assert!(!wanted("off", true, true, &mut at, 5));
    }
}
