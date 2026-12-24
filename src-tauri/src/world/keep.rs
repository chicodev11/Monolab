use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use tauri::AppHandle;

use crate::app::locks::LockExt;
use crate::app::store;
use crate::{far_list, far_read_bytes, instance_data_dir, is_far, remote, RegionStamps, ServerInstance};

pub const MOST_REGIONS: u64 = 1024 * 1024 * 1024;
pub const MOST_MAP: u64 = 512 * 1024 * 1024;
pub const MOST_SURFACE: u64 = 256 * 1024 * 1024;
const MOST_REGION: u64 = 96 * 1024 * 1024;
const LISTED: Duration = Duration::from_secs(20);

pub fn prefix(rx: i32, rz: i32) -> String {
    format!("r.{rx}.{rz}.")
}

pub fn file_name(rx: i32, rz: i32, stamp: (u64, u64), end: &str) -> String {
    format!("{}{}-{}.{end}", prefix(rx, rz), stamp.0, stamp.1)
}

pub fn folder_name(folder: &str) -> String {
    folder.chars().map(|one| if one.is_ascii_alphanumeric() || matches!(one, '-' | '_') { one } else { '.' }).collect()
}

pub fn read(path: &Path) -> Option<Vec<u8>> {
    let bytes = fs::read(path).ok()?;
    if let Ok(file) = fs::File::options().append(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(bytes)
}

pub fn save(folder: &Path, start: &str, name: &str, bytes: &[u8]) {
    if fs::create_dir_all(folder).is_err() || store::write_bytes(&folder.join(name), bytes).is_err() {
        return;
    }
    for one in fs::read_dir(folder).into_iter().flatten().flatten() {
        let found = one.file_name();
        let found = found.to_string_lossy();
        if found.starts_with(start) && found != name {
            let _ = fs::remove_file(one.path());
        }
    }
}

pub fn trim(root: &Path, most: u64) {
    fn walk(at: &Path, out: &mut Vec<(SystemTime, u64, std::path::PathBuf)>) {
        for one in fs::read_dir(at).into_iter().flatten().flatten() {
            let Ok(meta) = one.metadata() else { continue };
            if meta.is_dir() {
                walk(&one.path(), out);
            } else {
                out.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len(), one.path()));
            }
        }
    }
    let mut files = Vec::new();
    walk(root, &mut files);
    let mut total: u64 = files.iter().map(|one| one.1).sum();
    if total <= most {
        return;
    }
    files.sort();
    for (_, size, path) in files {
        if total <= most / 10 * 9 {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total -= size;
        }
    }
}

type Listed = (Instant, String, Arc<RegionStamps>);
type Turns = HashMap<String, Arc<tokio::sync::Mutex<()>>>;
static LISTS: Mutex<Option<HashMap<String, Listed>>> = Mutex::new(None);
static TURNS: Mutex<Option<Turns>> = Mutex::new(None);

pub fn turn(key: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut held = TURNS.locked();
    let all = held.get_or_insert_with(HashMap::new);
    all.retain(|_, one| Arc::strong_count(one) > 1);
    all.entry(key.to_string()).or_default().clone()
}

pub fn forget(id: &str) {
    if let Some(all) = LISTS.locked().as_mut() {
        all.retain(|key, _| key.split('|').next() != Some(id));
    }
}

pub fn region_stamps(rows: &[(String, u64, u64)]) -> RegionStamps {
    rows.iter().filter_map(|(name, at, size)| super::trim::region_coords(name).map(|spot| (spot, (*at, *size)))).collect()
}

async fn rows_of(app: &AppHandle, instance: &ServerInstance, folder: &str) -> Vec<(String, u64, u64)> {
    if is_far(instance) {
        let rows = far_list(app, instance, folder).await.unwrap_or_default();
        return rows.into_iter().filter(|one| !one.directory).map(|one| (one.name, one.modified_at, one.size_bytes)).collect();
    }
    fs::read_dir(Path::new(&instance.path).join(folder))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|one| {
            let meta = one.metadata().ok()?;
            let at = meta.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |gap| gap.as_secs());
            Some((one.file_name().to_string_lossy().into_owned(), at, meta.len()))
        })
        .collect()
}

pub async fn regions(app: &AppHandle, instance: &ServerInstance, folders: &[String]) -> (String, Arc<RegionStamps>) {
    let key = format!("{}|{}", instance.id, folders.join("|"));
    let one = turn(&key);
    let _held = one.lock().await;
    if let Some((at, folder, stamps)) = LISTS.locked().as_ref().and_then(|all| all.get(&key)) {
        if at.elapsed() < LISTED {
            return (folder.clone(), stamps.clone());
        }
    }
    let mut found = (String::new(), Arc::new(RegionStamps::default()));
    for folder in folders {
        let stamps = region_stamps(&rows_of(app, instance, folder).await);
        if !stamps.is_empty() {
            found = (folder.clone(), Arc::new(stamps));
            break;
        }
    }
    LISTS.locked().get_or_insert_with(HashMap::new).insert(key, (Instant::now(), found.0.clone(), found.1.clone()));
    found
}

pub fn kept_region(app: &AppHandle, instance: &ServerInstance, folder: &str, rx: i32, rz: i32, stamp: (u64, u64)) -> Option<Vec<u8>> {
    let root = instance_data_dir(app, &instance.id).ok()?.join("region-cache").join(folder_name(folder));
    read(&root.join(file_name(rx, rz, stamp, "mca")))
}

pub async fn region_file(
    app: &AppHandle,
    instance: &ServerInstance,
    folder: &str,
    rx: i32,
    rz: i32,
    stamp: Option<(u64, u64)>,
) -> Result<Option<Vec<u8>>, String> {
    let relative = format!("{folder}/r.{rx}.{rz}.mca");
    if !is_far(instance) {
        return match fs::read(Path::new(&instance.path).join(&relative)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("Could not read the world file: {error}")),
        };
    }
    let one = turn(&format!("{}|{relative}", instance.id));
    let _held = one.lock().await;
    if let Some(bytes) = stamp.and_then(|stamp| kept_region(app, instance, folder, rx, rz, stamp)) {
        return Ok(Some(bytes));
    }
    match far_read_bytes(app, instance, &relative, MOST_REGION).await {
        Ok(bytes) => {
            if let Some(stamp) = stamp {
                let root = instance_data_dir(app, &instance.id)?.join("region-cache");
                save(&root.join(folder_name(folder)), &prefix(rx, rz), &file_name(rx, rz, stamp, "mca"), &bytes);
                trim(&root, MOST_REGIONS);
            }
            Ok(Some(bytes))
        }
        Err(error) if remote::is_missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("monolab-keep-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        path
    }

    #[test]
    fn names_files_by_place_time_and_size() {
        assert_eq!(file_name(-1, 2, (10, 20), "mca"), "r.-1.2.10-20.mca");
        assert_ne!(file_name(-1, 2, (10, 20), "mca"), file_name(-1, 2, (11, 20), "mca"));
        assert_ne!(file_name(-1, 2, (10, 20), "mca"), file_name(-1, 2, (10, 21), "mca"));
        assert_eq!(folder_name("world/DIM-1/region"), "world.DIM-1.region");
        let rows = [("r.1.-2.mca".to_string(), 5, 6), ("r.1.-2.mcc".to_string(), 1, 1), ("notes.txt".to_string(), 1, 1)];
        assert_eq!(region_stamps(&rows), RegionStamps::from([((1, -2), (5, 6))]));
    }

    #[test]
    fn keeps_one_copy_of_each_region() {
        let root = folder("copy");
        for (rx, stamp) in [(1, (1, 9)), (1, (2, 9)), (11, (1, 9))] {
            save(&root, &prefix(rx, 0), &file_name(rx, 0, stamp, "mca"), b"region");
        }
        let mut names: Vec<String> =
            fs::read_dir(&root).unwrap().flatten().map(|one| one.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["r.1.0.2-9.mca", "r.11.0.1-9.mca"]);
        assert_eq!(read(&root.join("r.1.0.2-9.mca")).unwrap(), b"region");
        assert!(read(&root.join("r.1.0.1-9.mca")).is_none());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn drops_what_was_used_longest_ago() {
        let root = folder("trim");
        for (at, name) in ["a", "b", "c", "d"].iter().enumerate() {
            let one = root.join("world").join(name);
            fs::create_dir_all(root.join("world")).unwrap();
            fs::write(&one, [0u8; 100]).unwrap();
            let when = SystemTime::now() - Duration::from_secs(1000 - at as u64 * 100);
            fs::File::options().append(true).open(&one).unwrap().set_modified(when).unwrap();
        }
        trim(&root, 400);
        assert_eq!(fs::read_dir(root.join("world")).unwrap().count(), 4);
        read(&root.join("world/a")).unwrap();
        trim(&root, 250);
        let mut names: Vec<String> =
            fs::read_dir(root.join("world")).unwrap().flatten().map(|one| one.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["a", "d"]);
        fs::remove_dir_all(&root).unwrap();
    }
}
