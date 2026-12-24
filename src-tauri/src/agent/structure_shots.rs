use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::server::block_log::BlockEdit;

const WAIT: Duration = Duration::from_secs(50);
const KINDS: [&str; 2] = ["data:image/jpeg;base64,", "data:image/png;base64,"];

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ShotAsk {
    pub id: String,
    pub server: String,
    pub world: String,
    pub area: [i32; 6],
    pub view: String,
    pub edits: Vec<BlockEdit>,
}

#[derive(Clone, Debug, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub image: String,
    pub missing: bool,
    pub plain: bool,
    pub error: String,
}

#[derive(Default)]
struct Held {
    next: u64,
    all: Vec<(ShotAsk, Option<Shot>)>,
}

fn held() -> &'static (Mutex<Held>, Condvar) {
    static HELD: OnceLock<(Mutex<Held>, Condvar)> = OnceLock::new();
    HELD.get_or_init(Default::default)
}

fn lock() -> std::sync::MutexGuard<'static, Held> {
    held().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn open() -> Vec<ShotAsk> {
    lock().all.iter().filter(|(_, shot)| shot.is_none()).map(|(ask, _)| ask.clone()).collect()
}

pub fn take(app: &AppHandle, mut ask: ShotAsk) -> Result<Shot, String> {
    let id = {
        let mut held = lock();
        held.next += 1;
        ask.id = format!("s{}", held.next);
        let id = ask.id.clone();
        held.all.push((ask, None));
        id
    };
    let _ = app.emit_to("main", "structure-shots", open());
    wait(&id, WAIT)
}

fn wait(id: &str, most: Duration) -> Result<Shot, String> {
    let until = Instant::now() + most;
    let mut all = lock();
    loop {
        let at = all.all.iter().position(|(ask, _)| ask.id == id).ok_or("The picture is gone.")?;
        let left = until.saturating_duration_since(Instant::now());
        if all.all[at].1.is_some() || left.is_zero() {
            let shot =
                all.all.remove(at).1.ok_or("The app window didn't draw the picture in time. Try a smaller area, or use read_structure.")?;
            return if shot.error.is_empty() { Ok(shot) } else { Err(shot.error) };
        }
        all = held().1.wait_timeout(all, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
    }
}

pub fn picture(data: &str) -> Option<(&str, &str)> {
    let kind = KINDS.iter().find(|kind| data.starts_with(**kind))?;
    Some((kind.trim_start_matches("data:").trim_end_matches(";base64,"), &data[kind.len()..]))
}

#[tauri::command]
#[specta::specta]
pub fn structure_shots() -> Vec<ShotAsk> {
    open()
}

#[tauri::command]
#[specta::specta]
pub fn answer_structure_shot(id: String, mut shot: Shot) {
    if shot.error.is_empty() && picture(&shot.image).is_none() {
        shot.error = "The picture could not be drawn.".into();
    }
    if let Some(one) = lock().all.iter_mut().find(|(ask, _)| ask.id == id) {
        one.1 = Some(shot);
    }
    held().1.notify_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(id: &str) {
        let ask = ShotAsk { id: id.into(), server: "a".into(), world: "w".into(), area: [0; 6], view: "all".into(), edits: Vec::new() };
        lock().all.push((ask, None));
    }

    #[test]
    fn hands_the_picture_to_the_one_who_asked() {
        put("t1");
        answer_structure_shot("t1".into(), Shot { image: "data:image/jpeg;base64,AAAA".into(), ..Shot::default() });
        let shot = wait("t1", Duration::from_secs(1)).unwrap();
        assert_eq!(picture(&shot.image), Some(("image/jpeg", "AAAA")));
        assert!(wait("t1", Duration::ZERO).is_err());
    }

    #[test]
    fn gives_up_and_refuses_what_is_no_picture() {
        put("t2");
        assert!(wait("t2", Duration::ZERO).unwrap_err().contains("in time"));
        put("t3");
        answer_structure_shot("t3".into(), Shot { image: "hello".into(), ..Shot::default() });
        assert!(wait("t3", Duration::from_secs(1)).is_err());
    }
}
