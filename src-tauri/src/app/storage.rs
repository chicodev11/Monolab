use crate::app::data_root::MonolabDirs;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub const CACHE: &str = "cache";
const CACHES: [&str; 8] =
    ["world-mirror", "chunk-stats", "region-cache", "mod-jars", "past-regions", "map-surface", "map-tiles", "map-cache"];
const DAY: u64 = 24 * 60 * 60;
const TRASH_ROUND: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Clone, Debug, Default, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerStorage {
    pub id: String,
    pub name: String,
    pub cache: u64,
    pub backups: u64,
    pub history: u64,
    pub other: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageUse {
    pub servers: Vec<ServerStorage>,
    pub map: u64,
    pub trash: u64,
    pub chats: u64,
    pub client: u64,
}

pub fn take_old(old: &Path, new: &Path) {
    if old.is_dir() && !new.exists() {
        let _ = fs::rename(old, new);
    }
}

fn size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    fs::read_dir(path).map(|entries| entries.flatten().map(|entry| size(&entry.path())).sum()).unwrap_or(0)
}

fn with_side_files(file: &Path) -> u64 {
    ["", "-wal", "-shm"].iter().map(|end| size(&PathBuf::from(format!("{}{end}", file.display())))).sum()
}

fn server_storage(home: &Path, id: &str, name: &str) -> ServerStorage {
    let mut out = ServerStorage { id: id.into(), name: name.into(), ..ServerStorage::default() };
    for entry in fs::read_dir(home).into_iter().flatten().flatten() {
        let bytes = size(&entry.path());
        let folder = entry.file_name().to_string_lossy().to_string();
        match folder.as_str() {
            CACHE => out.cache += bytes,
            "backups" => out.backups += bytes,
            "rewind" => out.history += bytes,
            one if CACHES.contains(&one) => out.cache += bytes,
            _ => out.other += bytes,
        }
    }
    out
}

fn clear_folder(home: &Path) -> u64 {
    let mut gone = 0;
    for name in CACHES.iter().copied().chain([CACHE]) {
        let folder = home.join(name);
        let before = size(&folder);
        if before > 0 {
            let _ = fs::remove_dir_all(&folder);
            gone += before.saturating_sub(size(&folder));
        }
    }
    gone
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().monolab_data_dir().map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_use(app: AppHandle) -> Result<StorageUse, String> {
    let root = root(&app)?;
    let mut servers = Vec::new();
    for one in crate::load_instances(&app)? {
        servers.push(server_storage(&crate::instance_data_dir(&app, &one.id)?, &one.id, &one.name));
    }
    servers.sort_by_key(|one| std::cmp::Reverse(one.cache + one.backups + one.history + one.other));
    Ok(StorageUse {
        servers,
        map: with_side_files(&root.join(crate::world::meshstore::FILE)),
        trash: size(&root.join("trash")),
        chats: size(&root.join("claude-accounts")),
        client: size(&root.join("client-jars")) + size(&root.join("minecraft")),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn clear_storage_cache(app: AppHandle, server: Option<String>) -> Result<u64, String> {
    let mut gone = 0;
    for one in crate::load_instances(&app)? {
        if server.as_ref().is_some_and(|id| id != &one.id) {
            continue;
        }
        gone += clear_folder(&crate::instance_data_dir(&app, &one.id)?);
        if let Some(store) = crate::world::meshstore::store() {
            store.forget(&one.id);
        }
    }
    Ok(gone)
}

pub fn too_old(deleted_at: u64, now: u64, days: u32) -> bool {
    days > 0 && deleted_at > 0 && now.saturating_sub(deleted_at) >= u64::from(days) * DAY
}

pub fn watch_trash(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            let days = crate::read_app_settings(&app).trash_days;
            let now = crate::unix_now();
            for entry in crate::load_trash_entries(&app).unwrap_or_default() {
                if too_old(entry.deleted_at, now, days) {
                    let _ = crate::server::commands::purge_trash_instance(app.clone(), entry.id);
                }
            }
            std::thread::sleep(TRASH_ROUND);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("monolab-storage-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn moves_an_old_cache_once() {
        let home = folder("move");
        fs::create_dir_all(home.join("map-tiles")).unwrap();
        fs::write(home.join("map-tiles/a"), "1").unwrap();
        fs::create_dir_all(home.join(CACHE)).unwrap();
        take_old(&home.join("map-tiles"), &home.join("cache/map-tiles"));
        assert!(home.join("cache/map-tiles/a").is_file() && !home.join("map-tiles").exists());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn clears_only_what_can_be_made_again() {
        let home = folder("clear");
        for name in ["cache/map-tiles", "region-cache", "backups", "rewind", "clips"] {
            fs::create_dir_all(home.join(name)).unwrap();
            fs::write(home.join(name).join("a"), "12345").unwrap();
        }
        let before = server_storage(&home, "a", "A");
        assert_eq!((before.cache, before.backups, before.history, before.other), (10, 5, 5, 5));
        assert_eq!(clear_folder(&home), 10);
        let after = server_storage(&home, "a", "A");
        assert_eq!((after.cache, after.backups, after.history, after.other), (0, 5, 5, 5));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn empties_the_trash_only_when_asked() {
        assert!(!too_old(1, 900 * DAY, 0));
        assert!(too_old(DAY, 31 * DAY, 30));
        assert!(!too_old(2 * DAY, 31 * DAY, 30));
    }
}
