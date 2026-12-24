use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;
use tauri::AppHandle;
use zip::ZipArchive;

use super::blockview::region_candidates;
use super::keep;
use super::modjars::stamp_of;
use super::terrain;
use super::trim::region_coords;
use crate::app::locks::LockExt;
use crate::server::commands::read_history;
use crate::server::history::{self, Cells};
use crate::{backup_folder, backups, instance_by_id, instance_data_dir, is_far, level_name_any, off_runtime, RegionStamps, ServerInstance};
use crate::{block_log_supported, remote_addon_data_dir};

const MOST_REGION: u64 = 256 * 1024 * 1024;
const MOST_KEPT: u64 = 1024 * 1024 * 1024;
const MOST_LISTS: usize = 256;
const RECORD: &str = "record:";
const EXACT: &str = "log:";
const SAVE_LAG_MS: u64 = 60 * 60 * 1000;
const FAR_ROWS: usize = 50_000;
const CELLS_FOR: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PastPoint {
    pub file: String,
    pub at: u64,
    pub note: String,
    pub recorded: bool,
}

#[derive(Clone)]
pub struct Past {
    path: PathBuf,
    recorded: Option<i64>,
    exact: Option<(u64, String)>,
    pub stamp: String,
    pub folder: String,
    pub regions: Arc<RegionStamps>,
}

type Lists = HashMap<String, (String, Arc<RegionStamps>)>;
static LISTS: Mutex<Option<Lists>> = Mutex::new(None);

fn regions_in(path: &Path, folders: &[String]) -> Option<(String, RegionStamps)> {
    let zip = ZipArchive::new(std::io::BufReader::new(fs::File::open(path).ok()?)).ok()?;
    let mut found: HashMap<&str, RegionStamps> = HashMap::new();
    for name in zip.file_names().filter_map(|name| name.ok()) {
        let Some((folder, file)) = name.rsplit_once('/') else { continue };
        if let (Some(folder), Some(spot)) = (folders.iter().find(|one| *one == folder), region_coords(file)) {
            found.entry(folder).or_default().insert(spot, (0, 0));
        }
    }
    folders.iter().find_map(|folder| Some((folder.clone(), found.remove(folder.as_str())?)))
}

fn open(path: PathBuf, folders: &[String]) -> Option<Past> {
    let meta = fs::metadata(&path).ok()?;
    let at = meta.modified().ok()?.duration_since(UNIX_EPOCH).map_or(0, |gap| gap.as_secs());
    let stamp = stamp_of(&[(path.to_string_lossy().into_owned(), meta.len(), at)]);
    let key = format!("{stamp}|{}", folders.join("|"));
    if let Some((folder, regions)) = LISTS.locked().as_ref().and_then(|all| all.get(&key)).cloned() {
        return Some(Past { path, recorded: None, exact: None, stamp, folder, regions });
    }
    let (folder, regions) = regions_in(&path, folders).unwrap_or_default();
    let regions = Arc::new(regions);
    let mut held = LISTS.locked();
    let all = held.get_or_insert_with(HashMap::new);
    if all.len() >= MOST_LISTS {
        all.clear();
    }
    all.insert(key, (folder.clone(), regions.clone()));
    Some(Past { path, recorded: None, exact: None, stamp, folder, regions })
}

pub async fn find(app: &AppHandle, instance: &ServerInstance, world: &str, file: &str) -> Result<Option<Past>, String> {
    if file.is_empty() {
        return Ok(None);
    }
    let folders = region_candidates(&level_name_any(app, instance).await, world);
    if let Some(at) = file.strip_prefix(EXACT) {
        let at: u64 = at.parse().map_err(|_| "The backup name is malformed.".to_string())?;
        if !block_log_supported(instance) {
            return Err("The exact time needs the block log, which works on Paper servers.".into());
        }
        let (folder, regions) = keep::regions(app, instance, &folders).await;
        let path = terrain::db_of(app, &instance.id)?;
        let recorded = if is_far(instance) {
            None
        } else {
            off_runtime(|| terrain::times(&path, std::slice::from_ref(&folder)))
                .into_iter()
                .rev()
                .find(|one| one.unsigned_abs() * 1000 <= at)
        };
        return Ok(Some(Past { path, recorded, exact: Some((at, world.to_string())), stamp: format!("log-{at}"), folder, regions }));
    }
    if is_far(instance) {
        return Err("Backups and terrain records can be looked at only for servers on this computer.".into());
    }
    if let Some(at) = file.strip_prefix(RECORD) {
        let at: i64 = at.parse().map_err(|_| "The backup name is malformed.".to_string())?;
        let (folder, regions) = keep::regions(app, instance, &folders).await;
        return Ok(Some(Past {
            path: terrain::db_of(app, &instance.id)?,
            recorded: Some(at),
            exact: None,
            stamp: format!("record-{at}"),
            folder,
            regions,
        }));
    }
    let path = backups::pick(&backup_folder(app, instance)?, file)?;
    off_runtime(|| open(path, &folders)).ok_or_else(|| "The backup can't be read.".to_string()).map(Some)
}

fn unpack(path: &Path, inside: &str) -> Result<Option<Vec<u8>>, String> {
    let file = fs::File::open(path).map_err(|error| format!("Could not open the backup: {error}"))?;
    let mut zip = ZipArchive::new(std::io::BufReader::new(file)).map_err(|error| format!("The backup is corrupted: {error}"))?;
    let Ok(item) = zip.by_name(inside) else { return Ok(None) };
    let mut bytes = Vec::new();
    item.take(MOST_REGION + 1).read_to_end(&mut bytes).map_err(|error| format!("Could not read the backup: {error}"))?;
    if bytes.len() as u64 > MOST_REGION {
        return Err("That file is too large.".into());
    }
    Ok(Some(bytes))
}

type Held = (String, Instant, Arc<Cells>);
static CELLS: Mutex<Option<Held>> = Mutex::new(None);

async fn cells_of(app: &AppHandle, instance: &ServerInstance, world: &str, at: u64, recorded: Option<i64>) -> Result<Arc<Cells>, String> {
    let key = format!("{}|{world}|{at}", instance.id);
    let turn = keep::turn(&format!("past-cells|{}", instance.id));
    let _held = turn.lock().await;
    if let Some((_, _, cells)) = CELLS.locked().as_ref().filter(|(one, since, _)| *one == key && since.elapsed() < CELLS_FOR) {
        return Ok(cells.clone());
    }
    let base = recorded.map_or_else(|| crate::unix_now() * 1000, |one| one.unsigned_abs() * 1000);
    let span = (base.saturating_sub(SAVE_LAG_MS).min(at), at);
    let cells = if is_far(instance) {
        far_cells(app, instance, world, span).await?
    } else {
        let path = Path::new(&instance.path).join(remote_addon_data_dir(instance)).join(history::FILE);
        off_runtime(|| history::cells_at(&path, world, span))?
    };
    let cells = Arc::new(cells);
    *CELLS.locked() = Some((key, Instant::now(), cells.clone()));
    Ok(cells)
}

fn day_at(at: u64) -> String {
    chrono::DateTime::from_timestamp_millis(at as i64)
        .map(|one| one.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

async fn far_cells(app: &AppHandle, instance: &ServerInstance, world: &str, span: (u64, u64)) -> Result<Cells, String> {
    let mut out = Cells::new();
    let first = day_at(span.0);
    for day in log_days(app, instance, world).await?.into_iter().filter(|day| *day >= first) {
        let mut want = history::Want::new(false, &day);
        want.world = world.to_string();
        want.limit = FAR_ROWS - 1;
        let found = read_history(app, instance, &want).await?;
        if found.rows.len() >= FAR_ROWS {
            return Err("Too many blocks changed that day to look back over SSH.".into());
        }
        for one in found.blocks() {
            history::wind_back(&mut out, (one.at, [one.x, one.y, one.z]), (one.from, one.to), span);
        }
    }
    Ok(out)
}

async fn log_days(app: &AppHandle, instance: &ServerInstance, world: &str) -> Result<Vec<String>, String> {
    let mut want = history::Want::new(false, "");
    want.world = world.to_string();
    let mut days = read_history(app, instance, &want).await?.day_names().0;
    days.sort_by(|a, b| b.cmp(a));
    Ok(days)
}

impl Past {
    pub async fn region(&self, app: &AppHandle, instance: &ServerInstance, rx: i32, rz: i32) -> Result<Option<Vec<u8>>, String> {
        let Some(today) = self.regions.get(&(rx, rz)).copied() else { return Ok(None) };
        let turn = keep::turn(&format!("past|{}|{}|{rx}|{rz}", self.stamp, self.folder));
        let _held = turn.lock().await;
        let root = instance_data_dir(app, &instance.id)?.join("past-regions");
        let mut cells = None;
        let mut base = None;
        if let Some((at, world)) = &self.exact {
            cells = Some(cells_of(app, instance, world, *at, self.recorded).await?);
            if self.recorded.is_none() {
                base = keep::region_file(app, instance, &self.folder, rx, rz, Some(today)).await?;
            }
        }
        off_runtime(|| {
            let place = root.join(&self.stamp).join(keep::folder_name(&self.folder));
            let plain = format!("r.{rx}.{rz}.mca");
            let name = if self.recorded.is_some() || self.exact.is_some() { keep::file_name(rx, rz, today, "mca") } else { plain.clone() };
            if let Some(bytes) = keep::read(&place.join(&name)) {
                return Ok(Some(bytes));
            }
            let found = match self.recorded {
                Some(at) => {
                    let now = fs::read(Path::new(&instance.path).join(&self.folder).join(&plain)).ok();
                    terrain::region_at(&self.path, &self.folder, (rx, rz), at, now.as_deref())?
                }
                None if self.exact.is_some() => base,
                None => unpack(&self.path, &format!("{}/{plain}", self.folder))?,
            };
            let changed = cells.as_ref().and_then(|cells| cells.get(&(rx, rz))).filter(|cells| !cells.is_empty());
            let found = match (found, changed) {
                (Some(bytes), Some(changed)) => Some(terrain::with_cells(&bytes, (rx, rz), changed)),
                (found, _) => found,
            };
            if let Some(bytes) = &found {
                keep::save(&place, &keep::prefix(rx, rz), &name, bytes);
                keep::trim(&root, MOST_KEPT);
            }
            Ok(found)
        })
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn past_points(app: AppHandle, id: String, world: String) -> Result<Vec<PastPoint>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(Vec::new());
    }
    let folders = region_candidates(&level_name_any(&app, &instance).await, &world);
    let vault = backup_folder(&app, &instance)?;
    let db = terrain::db_of(&app, &id)?;
    Ok(off_runtime(|| {
        let mut found: Vec<PastPoint> = crate::in_parallel(backups::list(&vault), |one| {
            let past = open(vault.join(&one.file_name), &folders)?;
            (!past.regions.is_empty()).then_some(PastPoint { file: one.file_name, at: one.created_at, note: one.note, recorded: false })
        })
        .into_iter()
        .flatten()
        .collect();
        found.extend(terrain::times(&db, &folders).into_iter().map(|at| PastPoint {
            file: format!("{RECORD}{at}"),
            at: at.unsigned_abs(),
            note: String::new(),
            recorded: true,
        }));
        found.sort_by_key(|one| one.at);
        found
    }))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn past_days(app: AppHandle, id: String, world: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(Vec::new());
    }
    log_days(&app, &instance, &world).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn past_known(app: AppHandle, id: String, world: String, past: String) -> Result<Option<Vec<(i32, i32)>>, String> {
    let instance = instance_by_id(&app, &id)?;
    let Some(past) = find(&app, &instance, &world, &past).await? else { return Ok(None) };
    match past.recorded {
        Some(at) if past.exact.is_none() => off_runtime(|| terrain::known(&past.path, &past.folder, at)).map(Some),
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn finds_the_regions_of_one_world_in_a_backup() {
        let path = std::env::temp_dir().join(format!("monolab-past-{}.zip", std::process::id()));
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, body) in [
            ("world/region/r.0.-1.mca", "ground"),
            ("world/entities/r.0.0.mca", "mobs"),
            ("world/DIM-1/region/r.2.2.mca", "nether"),
            ("world/region/readme.txt", "no"),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let folders = region_candidates("world", "minecraft:overworld");
        let past = open(path.clone(), &folders).unwrap();
        assert_eq!(past.folder, "world/region");
        assert_eq!(past.regions.keys().copied().collect::<Vec<_>>(), [(0, -1)]);
        assert_eq!(unpack(&path, "world/region/r.0.-1.mca").unwrap().unwrap(), b"ground");
        assert!(unpack(&path, "world/region/r.9.9.mca").unwrap().is_none());
        assert!(open(path.clone(), &region_candidates("world", "minecraft:the_end")).unwrap().regions.is_empty());
        let _ = fs::remove_file(path);
    }
}
