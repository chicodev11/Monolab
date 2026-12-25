use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

pub trait LockExt<T> {
    fn locked(&self) -> MutexGuard<'_, T>;
}

impl<T> LockExt<T> for Mutex<T> {
    fn locked(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

static HELD: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub struct ServerHold(String);

impl Drop for ServerHold {
    fn drop(&mut self) {
        HELD.locked().remove(&self.0);
    }
}

pub fn hold_server(id: &str) -> Result<ServerHold, String> {
    if HELD.locked().insert(id.to_string()) {
        Ok(ServerHold(id.to_string()))
    } else {
        Err("This server's files are being changed right now. Try again when that's done.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{hold_server, LockExt};
    use std::sync::{Arc, Mutex};

    #[test]
    fn a_server_is_held_by_one_job_at_a_time() {
        let first = hold_server("held-test").unwrap();
        assert!(hold_server("held-test").is_err());
        assert!(hold_server("held-test-other").is_ok());
        drop(first);
        assert!(hold_server("held-test").is_ok());
    }

    #[test]
    fn locked_survives_a_poisoned_mutex() {
        let shared = Arc::new(Mutex::new(1));
        let other = Arc::clone(&shared);
        let _ = std::thread::spawn(move || {
            let _guard = other.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert!(shared.is_poisoned());
        *shared.locked() += 1;
        assert_eq!(*shared.locked(), 2);
    }
}
