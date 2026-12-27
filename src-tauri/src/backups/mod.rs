pub mod cloud;
pub mod commands;
pub mod drive;
pub mod parts;
pub mod rewind;

use crate::app::locks::LockExt;
use serde::Serialize;
use std::{
    fs,
    io::{Read, Seek, Write},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub const FOLDER: &str = ".monolab-backups";

const SKIP: [&str; 2] = [FOLDER, ".monolab-trash"];

pub static INCLUDE_GIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub static ONLY_CHANGES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn skip_git() -> bool {
    !INCLUDE_GIT.load(std::sync::atomic::Ordering::Relaxed)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub file_name: String,
    pub size_mib: f64,
    pub created_at: u64,
    pub note: String,
    pub worlds_only: bool,
    #[specta(optional)]
    pub whole_mib: Option<f64>,
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|value| value.as_secs()).unwrap_or_default()
}

pub fn world_dirs(server: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(server) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_dir() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let keep = path.join("level.dat").is_file() || name.ends_with("_nether") || name.ends_with("_the_end");
            keep.then_some(name)
        })
        .collect()
}

pub enum Pack<'a> {
    All,
    Worlds,
    Picked(&'a [String]),
}

pub fn create(server: &Path, note: &str, vault: &Path, worlds_only: bool) -> Result<BackupFile, String> {
    make(server, note, vault, if worlds_only { Pack::Worlds } else { Pack::All }, &crate::app::progress::Task::quiet())
}

pub fn create_zip(server: &Path, note: &str, vault: &Path) -> Result<BackupFile, String> {
    make_as(server, note, vault, Pack::All, &crate::app::progress::Task::quiet(), false)
}

pub fn create_followed(
    server: &Path,
    note: &str,
    vault: &Path,
    worlds_only: bool,
    task: &crate::app::progress::Task,
) -> Result<BackupFile, String> {
    make(server, note, vault, if worlds_only { Pack::Worlds } else { Pack::All }, task)
}

pub fn create_picked(
    server: &Path,
    note: &str,
    vault: &Path,
    picks: &[String],
    task: &crate::app::progress::Task,
) -> Result<BackupFile, String> {
    make(server, note, vault, Pack::Picked(picks), task)
}

struct Count<'a> {
    task: &'a crate::app::progress::Task,
    done: u64,
    total: u64,
}

fn make(server: &Path, note: &str, vault: &Path, what: Pack, task: &crate::app::progress::Task) -> Result<BackupFile, String> {
    make_as(server, note, vault, what, task, ONLY_CHANGES.load(std::sync::atomic::Ordering::Relaxed))
}

fn gather(root: &Path, here: &Path, only: Option<&[String]>, out: &mut parts::Found) -> Result<(), String> {
    let inside = |path: &Path| path.strip_prefix(root).ok().map(|one| one.to_string_lossy().replace('\\', "/"));
    if here.is_file() {
        out.files.extend(inside(here).map(|name| (name, here.to_path_buf())));
        return Ok(());
    }
    if here != root {
        out.dirs.extend(inside(here));
    }
    let entries = fs::read_dir(here).map_err(|error| format!("{}: {error}", here.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if SKIP.contains(&name.as_str()) || (here == root && name == ".git" && skip_git()) {
            continue;
        }
        if here == root && only.is_some_and(|list| !path.is_dir() || !list.contains(&name)) {
            continue;
        }
        if path.is_dir() {
            gather(root, &path, only, out)?;
        } else {
            out.files.extend(inside(&path).map(|name| (name, path)));
        }
    }
    Ok(())
}

fn make_as(
    server: &Path,
    note: &str,
    vault: &Path,
    what: Pack,
    task: &crate::app::progress::Task,
    only_changes: bool,
) -> Result<BackupFile, String> {
    let worlds_only = matches!(what, Pack::Worlds);
    let note = if worlds_only {
        format!("{note} worlds only")
    } else if matches!(what, Pack::Picked(_)) {
        format!("{note} picked")
    } else {
        note.to_string()
    };
    let note = note.as_str();
    let only = worlds_only.then(|| world_dirs(server));
    if let Some(list) = &only {
        if list.is_empty() {
            return Err("No world folder to back up. Start the server once.".into());
        }
    }
    let out = vault;
    fs::create_dir_all(out).map_err(|error| format!("Could not create the backup folder: {error}"))?;
    if only_changes {
        let mut found = parts::Found { files: Vec::new(), dirs: Vec::new() };
        match &what {
            Pack::Picked(picks) => {
                for one in picks.iter().map(|one| server.join(one)).filter(|one| one.exists()) {
                    gather(server, &one, None, &mut found)?;
                }
            }
            _ => gather(server, server, only.as_deref(), &mut found)?,
        }
        let total = found.files.iter().map(|(_, path)| fs::metadata(path).map(|one| one.len()).unwrap_or(0)).sum();
        return parts::make(out, note, worlds_only, found, &mut Count { task, done: 0, total });
    }
    let created_at = unix_now();
    let file_name = format!("{created_at}-{}.zip", safe(note));
    let path = out.join(&file_name);

    let staging = out.join(format!(".{file_name}.making"));
    let file = fs::File::create(&staging).map_err(|error| format!("Could not create the backup file: {error}"))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let total = match &what {
        Pack::Picked(picks) => picks.iter().map(|one| pack_size(server, &server.join(one), None)).sum(),
        _ => pack_size(server, server, only.as_deref()),
    };
    let mut count = Count { task, done: 0, total };
    let packed = match what {
        Pack::Picked(picks) => pack_picked(&mut writer, server, picks, options, &mut count),
        _ => pack(&mut writer, server, server, options, only.as_deref(), &mut count),
    };
    if let Err(error) = packed {
        let _ = writer.finish();
        let _ = fs::remove_file(&staging);
        return Err(error);
    }
    writer.finish().map_err(|error| format!("Could not finish the backup: {error}"))?;
    fs::rename(&staging, &path).map_err(|error| format!("Could not move the backup file: {error}"))?;

    let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    Ok(BackupFile {
        file_name,
        size_mib: (size as f64) / 1024.0 / 1024.0,
        created_at,
        note: note.to_string(),
        worlds_only,
        whole_mib: None,
    })
}

fn safe(note: &str) -> String {
    let cleaned: String = note.chars().map(|letter| if letter.is_alphanumeric() || letter == '-' { letter } else { '_' }).collect();
    if cleaned.is_empty() {
        "backup".into()
    } else {
        cleaned.chars().take(40).collect()
    }
}

fn pack<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    root: &Path,
    here: &Path,
    options: SimpleFileOptions,
    only: Option<&[String]>,
    count: &mut Count,
) -> Result<(), String> {
    count.task.check()?;
    let entries = fs::read_dir(here).map_err(|error| format!("{}: {error}", here.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if SKIP.contains(&name.as_str()) || (here == root && name == ".git" && skip_git()) {
            continue;
        }
        if here == root {
            if let Some(list) = only {
                if !path.is_dir() || !list.iter().any(|one| one == &name) {
                    continue;
                }
            }
        }
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let inside = relative.to_string_lossy().replace('\\', "/");
        if path.is_dir() {
            writer.add_directory(format!("{inside}/"), options).map_err(|error| error.to_string())?;
            pack(writer, root, &path, options, only, count)?;
            continue;
        }
        add_file(writer, &path, inside, options, count)?;
    }
    Ok(())
}

fn pack_size(root: &Path, here: &Path, only: Option<&[String]>) -> u64 {
    if here.is_file() {
        return fs::metadata(here).map(|meta| meta.len()).unwrap_or(0);
    }
    let Ok(entries) = fs::read_dir(here) else { return 0 };
    let mut total = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if SKIP.contains(&name.as_str()) || (here == root && name == ".git" && skip_git()) {
            continue;
        }
        if here == root {
            if let Some(list) = only {
                if !path.is_dir() || !list.iter().any(|one| one == &name) {
                    continue;
                }
            }
        }
        total += if path.is_dir() { pack_size(root, &path, only) } else { entry.metadata().map(|meta| meta.len()).unwrap_or(0) };
    }
    total
}

fn add_file<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    path: &Path,
    inside: String,
    options: SimpleFileOptions,
    count: &mut Count,
) -> Result<(), String> {
    let Ok(mut source) = fs::File::open(path) else {
        return Ok(());
    };
    writer.start_file(inside.as_str(), options).map_err(|error| error.to_string())?;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        count.task.check()?;
        let read = match source.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(_) => break,
        };
        writer.write_all(&buffer[..read]).map_err(|error| error.to_string())?;
        count.done += read as u64;
        count.task.step(count.done, count.total, "bytes", &inside);
    }
    Ok(())
}

fn pack_picked<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    server: &Path,
    picks: &[String],
    options: SimpleFileOptions,
    count: &mut Count,
) -> Result<(), String> {
    for one in picks {
        let path = server.join(one);
        if path.is_dir() {
            writer.add_directory(format!("{one}/"), options).map_err(|error| error.to_string())?;
            pack(writer, server, &path, options, None, count)?;
        } else if path.is_file() {
            add_file(writer, &path, one.clone(), options, count)?;
        }
    }
    Ok(())
}

pub fn list(vault: &Path) -> Vec<BackupFile> {
    let Ok(entries) = fs::read_dir(vault) else {
        return Vec::new();
    };
    let mut found: Vec<BackupFile> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let rest = stem(&name)?;
            let (stamp, note) = rest.split_once('-')?;
            let size = entry.metadata().ok()?.len();
            let head = name.ends_with(parts::END).then(|| parts::head(&entry.path()).unwrap_or_default());
            Some(BackupFile {
                size_mib: parts::mib(size + head.as_ref().map_or(0, |one| one.added)),
                whole_mib: head.map(|one| parts::mib(one.total)),
                created_at: stamp.parse().ok()?,
                worlds_only: note.ends_with("worlds_only"),
                note: note.replace('_', " "),
                file_name: name,
            })
        })
        .collect();
    found.sort_by_key(|a| std::cmp::Reverse(a.created_at));
    found
}

fn stem(file_name: &str) -> Option<&str> {
    file_name.strip_suffix(".zip").or_else(|| file_name.strip_suffix(parts::END))
}

fn unlink(vault: &Path, file_name: &str) -> Result<(), String> {
    let path = pick(vault, file_name)?;
    fs::remove_file(path).map_err(|error| format!("Could not delete the backup: {error}"))
}

pub fn remove(vault: &Path, file_name: &str) -> Result<(), String> {
    unlink(vault, file_name)?;
    if file_name.ends_with(parts::END) {
        parts::gc(vault);
    }
    Ok(())
}

fn remove_all(vault: &Path, names: &[String]) {
    let mut parted = false;
    for name in names {
        parted |= unlink(vault, name).is_ok() && name.ends_with(parts::END);
    }
    if parted {
        parts::gc(vault);
    }
}

pub fn task_note(name: &str) -> String {
    let short: String = name.trim().chars().take(24).collect();
    if short.is_empty() {
        "Auto".into()
    } else {
        format!("Auto {short}")
    }
}

pub fn sweep_task(vault: &Path, note: &str, keep: u32) {
    if keep == 0 {
        return;
    }
    let mark = safe(note);
    let ours = |file_name: &str| {
        let Some(rest) = stem(file_name).and_then(|rest| rest.split_once('-')).map(|(_, rest)| rest) else {
            return false;
        };
        [mark.clone(), safe(&format!("{note} worlds only")), safe(&format!("{note} picked"))].iter().any(|one| one == rest)
    };
    let mut mine: Vec<BackupFile> = list(vault).into_iter().filter(|one| ours(&one.file_name)).collect();
    mine.sort_by_key(|one| std::cmp::Reverse(one.created_at));
    remove_all(vault, &mine.into_iter().skip(keep as usize).map(|one| one.file_name).collect::<Vec<_>>());
}

pub fn sweep(vault: &Path, days: u32, keep_auto: u32) {
    let cutoff = unix_now().saturating_sub(u64::from(days) * 24 * 60 * 60);
    let mut autos = 0;
    let mut gone = Vec::new();
    let mut all = list(vault);
    all.sort_by_key(|one| std::cmp::Reverse(one.created_at));
    for one in all {
        let too_old = days > 0 && one.created_at < cutoff;
        let auto = one.note.starts_with("Auto");
        if auto {
            autos += 1;
        }
        let too_many = auto && keep_auto > 0 && autos > keep_auto;
        if too_old || too_many {
            gone.push(one.file_name);
        }
    }
    remove_all(vault, &gone);
}

pub fn restore(server: &Path, file_name: &str, vault: &Path) -> Result<BackupFile, String> {
    let path = pick(vault, file_name)?;
    let mut archive = Archive::open(&path)?;
    archive.verify(&|_| true)?;
    let safety = create(server, "Before rollback", vault, false)?;
    let items = archive.items(&crate::app::progress::Task::quiet())?;
    if is_worlds_only(file_name) {
        let mut tops: Vec<&str> = items.iter().filter_map(|one| one.name.split_once('/')).map(|(top, _)| top).collect();
        tops.sort_unstable();
        tops.dedup();
        for top in tops.into_iter().filter(|top| !top.is_empty() && *top != "." && *top != ".." && !top.contains('\\')) {
            let dir = server.join(top);
            if dir.is_dir() {
                fs::remove_dir_all(&dir).map_err(|error| format!("Could not roll back {top}: {error}"))?;
            }
        }
    }
    for item in &items {
        let target = server.join(&item.name);
        if item.dir {
            let _ = fs::create_dir_all(&target);
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut out = fs::File::create(&target).map_err(|error| format!("Could not roll back {}: {error}", item.name))?;
        archive.copy(item.at, &mut out).map_err(|error| format!("Could not roll back {}: {error}", item.name))?;
    }
    Ok(safety)
}

pub struct Item {
    pub at: usize,
    pub name: String,
    pub size: u64,
    pub sum: u32,
    pub dir: bool,
}

pub enum Archive {
    Zip(Box<ZipArchive<std::io::BufReader<fs::File>>>),
    Parts(parts::Opened),
}

impl Archive {
    pub fn open(path: &Path) -> Result<Self, String> {
        if path.to_string_lossy().ends_with(parts::END) {
            return parts::Opened::open(path).map(Self::Parts);
        }
        let file = fs::File::open(path).map_err(|error| format!("Could not open the backup: {error}"))?;
        ZipArchive::new(std::io::BufReader::new(file))
            .map(|zip| Self::Zip(Box::new(zip)))
            .map_err(|error| format!("The backup is corrupted: {error}"))
    }

    pub fn verify(&self, wanted: &dyn Fn(&str) -> bool) -> Result<(), String> {
        match self {
            Self::Zip(_) => Ok(()),
            Self::Parts(one) => one.verify(wanted),
        }
    }

    pub fn names(&self) -> Vec<String> {
        match self {
            Self::Zip(zip) => zip.file_names().filter_map(|name| Some(name.ok()?.to_string())).collect(),
            Self::Parts(one) => one.book.files.iter().map(|one| one.p.clone()).collect(),
        }
    }

    pub fn items(&mut self, task: &crate::app::progress::Task) -> Result<Vec<Item>, String> {
        let mut out = Vec::new();
        match self {
            Self::Zip(zip) => {
                let count = zip.len();
                for at in 0..count {
                    task.check()?;
                    task.step(at as u64, count as u64, "items", "Reading the backup");
                    let item = zip.by_index_raw(at).map_err(|error| format!("Could not read the backup: {error}"))?;
                    let Some(inside) = item.enclosed_name() else { continue };
                    if inside.components().any(|part| part == Component::ParentDir) {
                        continue;
                    }
                    let name = inside.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
                    out.push(Item { at, name, size: item.size(), sum: item.crc32(), dir: item.is_dir() });
                }
            }
            Self::Parts(one) => {
                let fits = |name: &str| crate::app::paths::check_relative(name).is_ok();
                let dirs = one.book.dirs.iter().filter(|name| fits(name));
                out.extend(dirs.map(|name| Item { at: 0, name: name.clone(), size: 0, sum: 0, dir: true }));
                let files = one.book.files.iter().enumerate().filter(|(_, file)| fits(&file.p));
                out.extend(files.map(|(at, file)| Item { at, name: file.p.clone(), size: file.s, sum: file.c, dir: false }));
            }
        }
        Ok(out)
    }

    pub fn copy(&mut self, at: usize, out: &mut dyn Write) -> Result<(), String> {
        match self {
            Self::Zip(zip) => {
                let mut item = zip.by_index(at).map_err(|error| error.to_string())?;
                std::io::copy(&mut item, out).map(drop).map_err(|error| error.to_string())
            }
            Self::Parts(one) => one.copy(at, out),
        }
    }

    pub fn read(&mut self, name: &str, limit: u64) -> Option<Result<Vec<u8>, ReadError>> {
        let (at, size) = match self {
            Self::Zip(zip) => {
                let at = zip.index_for_name(name)?;
                (at, zip.by_index_raw(at).ok()?.size())
            }
            Self::Parts(one) => one.book.files.iter().enumerate().find(|(_, file)| file.p == name).map(|(at, file)| (at, file.s))?,
        };
        if size > limit {
            return Some(Err(ReadError::Large));
        }
        let mut bytes = Capped { bytes: Vec::new(), limit };
        Some(match self.copy(at, &mut bytes) {
            Ok(()) => Ok(bytes.bytes),
            Err(error) => Err(ReadError::Broken(format!("Could not read the backup: {error}"))),
        })
    }
}

pub enum ReadError {
    Large,
    Broken(String),
}

struct Capped {
    bytes: Vec<u8>,
    limit: u64,
}

impl Write for Capped {
    fn write(&mut self, more: &[u8]) -> std::io::Result<usize> {
        if (self.bytes.len() + more.len()) as u64 > self.limit {
            return Err(std::io::Error::other("That file is too large."));
        }
        self.bytes.extend_from_slice(more);
        Ok(more.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub path: String,
    pub size_bytes: u64,
    pub state: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupContents {
    pub entries: Vec<BackupEntry>,
    pub exact: bool,
}

pub fn compare(
    then: Vec<(String, u64)>,
    mut now: std::collections::HashMap<String, u64>,
    worlds_only: bool,
    mut same: impl FnMut(&str, usize) -> bool,
) -> Vec<BackupEntry> {
    let top = |path: &str| path.split('/').next().unwrap_or(path).to_string();
    let tops: std::collections::HashSet<String> = then.iter().map(|(path, _)| top(path)).collect();
    let mut out = Vec::with_capacity(then.len());
    for (at, (path, size)) in then.into_iter().enumerate() {
        let state = match now.remove(&path) {
            None => "Removed",
            Some(here) if here != size => "Changed",
            Some(_) if same(&path, at) => "Same",
            Some(_) => "Changed",
        };
        out.push(BackupEntry { path, size_bytes: size, state: state.into() });
    }
    for (path, size) in now {
        if !worlds_only || tops.contains(&top(&path)) {
            out.push(BackupEntry { path, size_bytes: size, state: "Added".into() });
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

fn bare(file_name: &str) -> &str {
    file_name.trim_end_matches(".zip").trim_end_matches(".tar.gz").trim_end_matches(parts::END)
}

pub fn far_note(file_name: &str) -> String {
    let label = bare(file_name);
    let label = label.split_once('-').filter(|(at, _)| at.bytes().all(|one| one.is_ascii_digit())).map_or(label, |(_, rest)| rest);
    match label {
        "before-restore" => "Before rollback".into(),
        "before-partial-restore" => "Before partial rollback picked".into(),
        _ => {
            let words = label.replace(['-', '_'], " ");
            let mut letters = words.chars();
            letters.next().map_or_else(String::new, |first| first.to_uppercase().chain(letters).collect())
        }
    }
}

pub fn is_worlds_only(file_name: &str) -> bool {
    bare(file_name).ends_with("worlds_only")
}

pub fn is_partial(file_name: &str) -> bool {
    is_worlds_only(file_name) || bare(file_name).ends_with("picked")
}

fn walk(root: &Path, here: &Path, out: &mut std::collections::HashMap<String, u64>) {
    let Ok(entries) = fs::read_dir(here) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if here == root && (SKIP.contains(&name.as_str()) || (name == ".git" && skip_git())) {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            walk(root, &path, out);
        } else if let (Ok(meta), Ok(relative)) = (entry.metadata(), path.strip_prefix(root)) {
            out.insert(relative.to_string_lossy().replace('\\', "/"), meta.len());
        }
    }
}

fn open_archive(vault: &Path, file_name: &str) -> Result<Archive, String> {
    Archive::open(&pick(vault, file_name)?)
}

pub fn contents(server: &Path, vault: &Path, file_name: &str, task: &crate::app::progress::Task) -> Result<BackupContents, String> {
    let items = open_archive(vault, file_name)?.items(task)?;
    let sums: Vec<u32> = items.iter().filter(|one| !one.dir).map(|one| one.sum).collect();
    let then: Vec<(String, u64)> = items.into_iter().filter(|one| !one.dir).map(|one| (one.name, one.size)).collect();
    task.step(0, 0, "items", "Listing the server's files");
    let mut now = std::collections::HashMap::new();
    walk(server, server, &mut now);
    task.check()?;
    let wanted: Vec<(usize, u64)> =
        then.iter().enumerate().filter(|(_, (path, size))| now.get(path) == Some(size)).map(|(at, (_, size))| (at, *size)).collect();
    let same = same_files(server, &then, &sums, &wanted, task)?;
    let entries = compare(then, now, is_partial(file_name), |_, at| same.contains(&at));
    Ok(BackupContents { entries, exact: true })
}

fn same_files(
    server: &Path,
    then: &[(String, u64)],
    sums: &[u32],
    wanted: &[(usize, u64)],
    task: &crate::app::progress::Task,
) -> Result<std::collections::HashSet<usize>, String> {
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    let total: u64 = wanted.iter().map(|(_, size)| size).sum();
    let done = AtomicU64::new(0);
    let next = AtomicUsize::new(0);
    let left = AtomicUsize::new(0);
    let stop = task.flag();
    let found = std::sync::Mutex::new(std::collections::HashSet::new());
    let threads = std::thread::available_parallelism().map_or(2, |one| one.get()).clamp(1, 4);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            left.fetch_add(1, Ordering::SeqCst);
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::SeqCst);
                    if index >= wanted.len() || stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let (at, _) = wanted[index];
                    if crc_counted(&server.join(&then[at].0), &done, &stop) == Some(sums[at]) {
                        found.locked().insert(at);
                    }
                }
                left.fetch_sub(1, Ordering::SeqCst);
            });
        }
        while left.load(Ordering::SeqCst) > 0 {
            task.step(done.load(Ordering::Relaxed), total, "bytes", "Comparing files");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    });
    task.check()?;
    task.step(total, total, "bytes", "Comparing files");
    Ok(found.into_inner().unwrap_or_else(|poison| poison.into_inner()))
}

fn crc_counted(path: &Path, done: &std::sync::atomic::AtomicU64, stop: &std::sync::atomic::AtomicBool) -> Option<u32> {
    use std::sync::atomic::Ordering;
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = crc32fast::Hasher::new();
    let mut buffer = vec![0_u8; 256 * 1024];
    loop {
        if stop.load(Ordering::Relaxed) {
            return None;
        }
        match file.read(&mut buffer) {
            Ok(0) => return Some(hasher.finalize()),
            Ok(read) => {
                hasher.update(&buffer[..read]);
                done.fetch_add(read as u64, Ordering::Relaxed);
            }
            Err(_) => return None,
        }
    }
}

pub fn entry_text(vault: &Path, file_name: &str, inside: &str) -> Result<Option<String>, String> {
    match open_archive(vault, file_name)?.read(inside, TEXT_LIMIT) {
        None => Err("That file isn't in the backup.".into()),
        Some(Err(ReadError::Large)) => Ok(None),
        Some(Err(ReadError::Broken(error))) => Err(error),
        Some(Ok(bytes)) => Ok(as_text(bytes)),
    }
}

pub fn entry_bytes(vault: &Path, file_name: &str, inside: &[String], limit: u64) -> Result<Option<Vec<u8>>, String> {
    let mut archive = open_archive(vault, file_name)?;
    match inside.iter().find_map(|name| archive.read(name, limit)) {
        None => Ok(None),
        Some(Err(ReadError::Large)) => Err("That file is too large.".into()),
        Some(Err(ReadError::Broken(error))) => Err(error),
        Some(Ok(bytes)) => Ok(Some(bytes)),
    }
}

pub const TEXT_LIMIT: u64 = 1024 * 1024;

pub fn as_text(bytes: Vec<u8>) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

pub fn clean_picks(paths: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for one in paths {
        let path = crate::app::paths::check_relative(one).map_err(|_| format!("Not a path inside the server: {one}"))?;
        out.push(path.to_string_lossy().replace('\\', "/"));
    }
    out.sort();
    out.dedup();
    let all = out.clone();
    out.retain(|one| !all.iter().any(|other| other != one && one.starts_with(&format!("{other}/"))));
    if out.is_empty() {
        return Err("Choose at least one file to restore.".into());
    }
    Ok(out)
}

pub fn picked(picks: &[String], inside: &str) -> bool {
    picks.iter().any(|one| inside == one || inside.starts_with(&format!("{one}/")))
}

pub fn restore_paths(server: &Path, file_name: &str, vault: &Path, picks: &[String]) -> Result<BackupFile, String> {
    let picks = clean_picks(picks)?;
    let mut archive = open_archive(vault, file_name)?;
    archive.verify(&|name| picked(&picks, name))?;
    let safety = make(server, "Before partial rollback", vault, Pack::Picked(&picks), &crate::app::progress::Task::quiet())?;
    for item in archive.items(&crate::app::progress::Task::quiet())? {
        let name = item.name.as_str();
        if !picked(&picks, name) {
            continue;
        }
        let relative = crate::app::paths::check_relative(name).map_err(|_| format!("Not a path inside the server: {name}"))?;
        if item.dir {
            let _ = fs::create_dir_all(server.join(&relative));
            continue;
        }
        if let Some(parent) = server.join(&relative).parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let target = crate::app::paths::resolve_new_in_server(server, name).map_err(|_| format!("Not a path inside the server: {name}"))?;
        let mut out = fs::File::create(&target).map_err(|error| format!("Could not roll back {name}: {error}"))?;
        archive.copy(item.at, &mut out).map_err(|error| format!("Could not roll back {name}: {error}"))?;
    }
    Ok(safety)
}

pub fn pick(vault: &Path, file_name: &str) -> Result<PathBuf, String> {
    if file_name.contains(['/', '\\']) {
        return Err("The backup name is malformed.".into());
    }
    let path = crate::app::paths::resolve_in_server(vault, file_name).map_err(|error| match error {
        crate::app::paths::PathError::Missing => "That backup was not found.".to_string(),
        _ => "The backup name is malformed.".to_string(),
    })?;
    if !path.is_file() {
        return Err("That backup was not found.".into());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parted(server: &Path, note: &str, vault: &Path) -> BackupFile {
        make_as(server, note, vault, Pack::All, &crate::app::progress::Task::quiet(), true).unwrap()
    }

    fn stored(vault: &Path) -> usize {
        fs::read_dir(vault.join("parts")).unwrap().flatten().map(|one| fs::read_dir(one.path()).unwrap().count()).sum()
    }

    #[test]
    fn ssh_backups_are_named_after_why_they_were_made() {
        for (file, note) in [
            ("1798350258-manual.tar.gz", "Manual"),
            ("1798350258-manual_picked.tar.gz", "Manual picked"),
            ("1798350258-auto_worlds_only.tar.gz", "Auto worlds only"),
            ("1798350258-before-restore.tar.gz", "Before rollback"),
            ("1798350258-before-partial-restore.tar.gz", "Before partial rollback picked"),
            ("1798350258-before-modpack-import.tar.gz", "Before modpack import"),
            ("my-own.tar.gz", "My own"),
        ] {
            assert_eq!(far_note(file), note);
        }
    }

    #[test]
    fn stores_only_what_changed_and_puts_any_point_back() {
        let home = std::env::temp_dir().join(format!("monolab-parts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let (server, vault) = (home.join("server"), home.join("vault"));
        fs::create_dir_all(server.join("world/region")).unwrap();
        fs::create_dir_all(server.join("empty")).unwrap();
        fs::write(server.join("world/level.dat"), b"one").unwrap();
        let mut region: Vec<u8> = (0..3_000_000_u32).map(|at| (at.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        fs::write(server.join("world/region/r.0.0.mca"), &region).unwrap();
        fs::write(server.join("server.properties"), b"motd=a").unwrap();
        fs::write(server.join("blank"), b"").unwrap();

        let first = parted(&server, "First", &vault);
        let parts_then = stored(&vault);
        assert_eq!(parts_then, 3_000_000_usize.div_ceil(256 * 1024) + 2);

        std::thread::sleep(std::time::Duration::from_millis(1100));
        let whole_first = region.clone();
        region[1_000_000] ^= 0xFF;
        fs::write(server.join("world/region/r.0.0.mca"), &region).unwrap();
        fs::write(server.join("later.txt"), b"later").unwrap();
        let second = parted(&server, "Second", &vault);
        assert_eq!(stored(&vault), parts_then + 2);
        assert!(second.size_mib < 0.5 && second.whole_mib.unwrap() > 2.8, "{second:?}");
        assert_eq!(list(&vault).len(), 2);

        let quiet = crate::app::progress::Task::quiet();
        let seen = contents(&server, &vault, &first.file_name, &quiet).unwrap();
        let state = |path: &str| seen.entries.iter().find(|one| one.path == path).unwrap().state.clone();
        assert_eq!(
            (state("world/region/r.0.0.mca").as_str(), state("server.properties").as_str(), state("later.txt").as_str()),
            ("Changed", "Same", "Added")
        );
        assert_eq!(entry_text(&vault, &first.file_name, "server.properties").unwrap().as_deref(), Some("motd=a"));
        assert!(entry_text(&vault, &first.file_name, "nope").is_err());

        fs::remove_file(server.join("blank")).unwrap();
        fs::remove_dir(server.join("empty")).unwrap();
        restore(&server, &first.file_name, &vault).unwrap();
        assert!(fs::read(server.join("world/region/r.0.0.mca")).unwrap() == whole_first);
        assert!(server.join("empty").is_dir() && server.join("blank").is_file());

        remove(&vault, &first.file_name).unwrap();
        restore_paths(&server, &second.file_name, &vault, &["world/region".into()]).unwrap();
        assert!(fs::read(server.join("world/region/r.0.0.mca")).unwrap() == region, "deleting one backup hurt another");

        let zip = home.join("out.zip");
        parts::to_zip(&vault.join(&second.file_name), &zip).unwrap();
        let mut archive = Archive::open(&zip).unwrap();
        assert!(archive.read("world/region/r.0.0.mca", 1 << 30).is_some_and(|one| one.is_ok_and(|bytes| bytes == region)));

        for one in list(&vault) {
            remove(&vault, &one.file_name).unwrap();
        }
        assert_eq!(stored(&vault), 0);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_backup_being_read_keeps_its_parts() {
        let home = std::env::temp_dir().join(format!("monolab-parts-open-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let (server, vault) = (home.join("server"), home.join("vault"));
        fs::create_dir_all(&server).unwrap();
        fs::write(server.join("a.txt"), b"old").unwrap();
        let made = parted(&server, "First", &vault);
        let mut archive = Archive::open(&vault.join(&made.file_name)).unwrap();
        remove(&vault, &made.file_name).unwrap();
        assert!(archive.read("a.txt", 100).is_some_and(|one| one.is_ok_and(|bytes| bytes == b"old")));
        drop(archive);
        parts::gc(&vault);
        assert_eq!(stored(&vault), 0);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_damaged_backup_changes_nothing_and_the_next_one_heals_it() {
        let home = std::env::temp_dir().join(format!("monolab-parts-bad-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let (server, vault) = (home.join("server"), home.join("vault"));
        fs::create_dir_all(&server).unwrap();
        fs::write(server.join("a.txt"), b"old").unwrap();
        let made = parted(&server, "First", &vault);
        let folder = fs::read_dir(vault.join("parts")).unwrap().flatten().next().unwrap().path();
        let part = fs::read_dir(folder).unwrap().flatten().next().unwrap().path();
        fs::write(&part, b"\0\0\0\0").unwrap();
        fs::write(server.join("a.txt"), b"new").unwrap();
        assert!(restore(&server, &made.file_name, &vault).is_err());
        assert_eq!(fs::read(server.join("a.txt")).unwrap(), b"new");
        assert_eq!(list(&vault).len(), 1, "a safety backup was made for nothing");
        fs::write(server.join("b.txt"), b"old").unwrap();
        parted(&server, "Second", &vault);
        restore(&server, &made.file_name, &vault).unwrap();
        assert_eq!(fs::read(server.join("a.txt")).unwrap(), b"old");
        fs::write(vault.join("1-Broken.parts"), b"x").unwrap();
        remove(&vault, &made.file_name).unwrap();
        assert!(stored(&vault) > 0, "parts were deleted while a backup could not be read");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn keeps_only_the_newest_backups_of_one_task() {
        let vault = std::env::temp_dir().join(format!("monolab-sweep-task-{}", std::process::id()));
        let _ = fs::remove_dir_all(&vault);
        fs::create_dir_all(&vault).unwrap();
        let note = task_note("Hourly worlds");
        for (stamp, tail) in [
            (1, "Auto_Hourly_worlds_worlds_only"),
            (2, "Auto_Hourly_worlds_worlds_only"),
            (3, "Auto_Hourly_worlds_worlds_only"),
            (4, "Auto_Hourly_worlds2"),
            (5, "Manual"),
        ] {
            fs::write(vault.join(format!("{stamp}-{tail}.zip")), b"x").unwrap();
        }
        sweep_task(&vault, &note, 2);
        let mut left: Vec<String> = list(&vault).into_iter().map(|one| one.file_name).collect();
        left.sort();
        assert_eq!(
            left,
            vec![
                "2-Auto_Hourly_worlds_worlds_only.zip",
                "3-Auto_Hourly_worlds_worlds_only.zip",
                "4-Auto_Hourly_worlds2.zip",
                "5-Manual.zip"
            ]
        );
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn keeps_only_the_newest_auto_backups() {
        let vault = std::env::temp_dir().join(format!("se-bk-keep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&vault);
        std::fs::create_dir_all(&vault).unwrap();
        let now = unix_now();
        for at in 0..5 {
            std::fs::write(vault.join(format!("{}-Auto.zip", now - at * 60)), b"x").unwrap();
        }
        std::fs::write(vault.join(format!("{}-Auto_worlds_only.zip", now - 600)), b"x").unwrap();
        std::fs::write(vault.join(format!("{}-Before_upgrade.zip", now - 9000)), b"x").unwrap();
        sweep(&vault, 0, 2);
        let left: Vec<String> = list(&vault).into_iter().map(|one| one.note).collect();
        assert_eq!(left, vec!["Auto", "Auto", "Before upgrade"]);
        sweep(&vault, 0, 0);
        assert_eq!(list(&vault).len(), 3);
        let _ = std::fs::remove_dir_all(&vault);
    }

    #[test]
    fn packs_only_the_worlds_and_puts_them_where_told() {
        let home = std::env::temp_dir().join(format!("se-bk-{}", std::process::id()));
        let server = home.join("server_1");
        let away = home.join("somewhere");
        let make = |path: std::path::PathBuf| std::fs::create_dir_all(&path).unwrap();

        make(server.join("world"));
        std::fs::write(server.join("world").join("level.dat"), b"x").unwrap();
        std::fs::write(server.join("world").join("region.mca"), b"x").unwrap();
        make(server.join("world_nether/DIM-1"));
        std::fs::write(server.join("world_nether/DIM-1/r.mca"), b"x").unwrap();
        make(server.join("mods"));
        std::fs::write(server.join("mods").join("big.jar"), vec![0_u8; 4096]).unwrap();
        std::fs::write(server.join("server.properties"), b"x").unwrap();
        make(away.clone());

        let found = world_dirs(&server);
        assert!(found.iter().any(|one| one == "world"), "{found:?}");
        assert!(found.iter().any(|one| one == "world_nether"), "{found:?}");
        assert!(!found.iter().any(|one| one == "mods"), "{found:?}");

        let made = create(&server, "Auto", &away, true).unwrap();
        assert!(made.worlds_only);
        assert!(made.note.ends_with("worlds only"), "{}", made.note);
        assert!(!server.join(FOLDER).exists(), "a backup was created in the server folder");
        let kept = away.clone();
        assert!(kept.join(&made.file_name).is_file(), "did not land elsewhere");
        assert!(list(&away).iter().any(|one| one.file_name == made.file_name && one.worlds_only), "listed as a full backup");

        let zip = fs::File::open(kept.join(&made.file_name)).unwrap();
        let mut archive = ZipArchive::new(zip).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect();
        assert!(names.iter().any(|one| one.contains("world/level.dat")), "{names:?}");
        assert!(names.iter().any(|one| one.contains("world_nether/")), "{names:?}");
        assert!(!names.iter().any(|one| one.contains("mods/")), "mods were included: {names:?}");
        assert!(!names.iter().any(|one| one.contains("server.properties")), "top-level files were included: {names:?}");

        assert_eq!(list(&away).len(), 1);
        assert_eq!(list(&server.join(FOLDER)).len(), 0, "looking at the old place");

        let whole = create(&server, "Manual", &away, false).unwrap();
        assert!(!whole.worlds_only);
        let zip = fs::File::open(kept.join(&whole.file_name)).unwrap();
        let mut archive = ZipArchive::new(zip).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect();
        assert!(names.iter().any(|one| one.contains("mods/big.jar")), "{names:?}");

        std::fs::write(server.join("world").join("later.mca"), b"y").unwrap();
        std::fs::write(server.join("mods").join("new.jar"), b"y").unwrap();
        restore(&server, &made.file_name, &away).unwrap();
        assert!(server.join("world").join("level.dat").is_file());
        assert!(!server.join("world").join("later.mca").exists(), "a chunk made after the world backup stayed");
        assert!(server.join("mods").join("new.jar").is_file(), "a world restore touched mods");

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn packs_a_folder_and_puts_it_back() {
        let stamp = unix_now();
        let root = std::env::temp_dir().join(format!("se-backup-test-{stamp}"));
        let vault = std::env::temp_dir().join(format!("se-backup-vault-{stamp}"));
        let world = root.join("world");
        fs::create_dir_all(&world).unwrap();
        fs::write(root.join("server.properties"), b"level-name=world\n").unwrap();
        fs::write(world.join("level.dat"), b"first").unwrap();
        fs::create_dir_all(root.join(FOLDER)).unwrap();
        fs::write(root.join(FOLDER).join("garbage.zip"), b"x").unwrap();

        let made = create(&root, "Manual", &vault, false).unwrap();
        assert!(made.file_name.ends_with(".zip"));
        assert_eq!(list(&vault).len(), 1);
        let zip = fs::File::open(vault.join(&made.file_name)).unwrap();
        let mut archive = ZipArchive::new(zip).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect();
        assert!(!names.iter().any(|one| one.contains("garbage.zip")), "old backups were included: {names:?}");

        let inside = ["world/gone.dat".to_string(), "world/level.dat".to_string()];
        assert_eq!(entry_bytes(&vault, &made.file_name, &inside, 100).unwrap().as_deref(), Some(b"first".as_slice()));
        assert_eq!(entry_bytes(&vault, &made.file_name, &inside[..1], 100).unwrap(), None);
        assert!(entry_bytes(&vault, &made.file_name, &inside, 2).is_err());

        fs::write(world.join("level.dat"), b"second").unwrap();
        restore(&root, &made.file_name, &vault).unwrap();
        assert_eq!(fs::read(world.join("level.dat")).unwrap(), b"first");
        assert_eq!(list(&vault).len(), 2);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn compares_and_puts_back_only_picked_files() {
        let stamp = unix_now();
        let root = std::env::temp_dir().join(format!("se-bk-pick-{stamp}"));
        let vault = std::env::temp_dir().join(format!("se-bk-pick-vault-{stamp}"));
        fs::create_dir_all(root.join("world/region")).unwrap();
        fs::write(root.join("server.properties"), b"pvp=true\n").unwrap();
        fs::write(root.join("world/level.dat"), b"one").unwrap();
        fs::write(root.join("world/region/r.0.0.mca"), b"abc").unwrap();
        fs::write(root.join("gone.txt"), b"bye").unwrap();
        let made = create(&root, "Manual", &vault, false).unwrap();

        fs::write(root.join("server.properties"), b"pvp=false\n").unwrap();
        fs::write(root.join("world/region/r.0.0.mca"), b"xyz").unwrap();
        fs::remove_file(root.join("gone.txt")).unwrap();
        fs::write(root.join("new.txt"), b"hi").unwrap();
        let seen = contents(&root, &vault, &made.file_name, &crate::app::progress::Task::quiet()).unwrap();
        let state = |path: &str| seen.entries.iter().find(|one| one.path == path).map(|one| one.state.clone()).unwrap_or_default();
        assert_eq!(state("server.properties"), "Changed");
        assert_eq!(state("world/region/r.0.0.mca"), "Changed", "same size, other bytes");
        assert_eq!(state("world/level.dat"), "Same");
        assert_eq!(state("gone.txt"), "Removed");
        assert_eq!(state("new.txt"), "Added");
        assert_eq!(entry_text(&vault, &made.file_name, "server.properties").unwrap().as_deref(), Some("pvp=true\n"));

        std::thread::sleep(std::time::Duration::from_millis(1100));
        let safety = restore_paths(&root, &made.file_name, &vault, &["world".into(), "world/level.dat".into(), "gone.txt".into()]).unwrap();
        assert_eq!(fs::read(root.join("world/region/r.0.0.mca")).unwrap(), b"abc");
        assert_eq!(fs::read(root.join("gone.txt")).unwrap(), b"bye");
        assert_eq!(fs::read(root.join("server.properties")).unwrap(), b"pvp=false\n", "not picked");
        let kept = contents(&root, &vault, &safety.file_name, &crate::app::progress::Task::quiet()).unwrap();
        assert!(kept.entries.iter().any(|one| one.path == "world/region/r.0.0.mca"), "{:?}", kept.entries);
        assert!(!kept.entries.iter().any(|one| one.path == "server.properties" && one.state != "Added"));
        assert!(restore_paths(&root, &made.file_name, &vault, &["../x".into()]).is_err());
        assert_eq!(clean_picks(&["a/b".into(), "a".into(), "a".into()]).unwrap(), vec!["a".to_string()]);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn refuses_a_name_that_climbs_out() {
        let root = std::env::temp_dir().join("se-backup-escape");
        assert!(pick(&root, "../secret.zip").is_err());
        assert!(pick(&root, "a/b.zip").is_err());
    }
}
