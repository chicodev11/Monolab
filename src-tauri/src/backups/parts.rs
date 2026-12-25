use super::{safe, BackupFile, Count};
use crate::app::locks::LockExt;
use flate2::{read::GzDecoder, read::ZlibDecoder, write::GzEncoder, write::ZlibEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub const END: &str = ".parts";
const STORE: &str = "parts";
const PART: usize = 256 * 1024;
const NAME: usize = 40;
const SETTLED_MS: u64 = 5_000;

static TURN: Mutex<()> = Mutex::new(());
static OPEN: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Head {
    pub v: u32,
    pub added: u64,
    pub total: u64,
    pub at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub p: String,
    pub s: u64,
    pub c: u32,
    pub m: u64,
    pub h: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Book {
    pub files: Vec<Entry>,
    pub dirs: Vec<String>,
}

pub struct Found {
    pub files: Vec<(String, PathBuf)>,
    pub dirs: Vec<String>,
}

fn name_of(bytes: &[u8]) -> String {
    let mut name = format!("{:x}", Sha256::digest(bytes));
    name.truncate(NAME);
    name
}

fn place(vault: &Path, name: &str) -> Result<PathBuf, String> {
    if name.len() != NAME || !name.bytes().all(|one| one.is_ascii_hexdigit()) {
        return Err("The backup is corrupted: a part name is malformed.".into());
    }
    Ok(vault.join(STORE).join(&name[..2]).join(name))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|one| one.as_millis() as u64).unwrap_or_default()
}

fn read_part(vault: &Path, name: &str) -> Result<Vec<u8>, String> {
    let missing = |error: String| format!("The backup is damaged, so nothing was changed. A part is missing or broken: {error}");
    let packed = fs::read(place(vault, name)?).map_err(|error| missing(error.to_string()))?;
    let mut bytes = Vec::with_capacity(PART);
    ZlibDecoder::new(packed.as_slice()).take(PART as u64 + 1).read_to_end(&mut bytes).map_err(|error| missing(error.to_string()))?;
    if name_of(&bytes) != name {
        return Err(missing(name.to_string()));
    }
    Ok(bytes)
}

fn keep_part(vault: &Path, bytes: &[u8]) -> Result<(String, u64), String> {
    let name = name_of(bytes);
    let path = place(vault, &name)?;
    if path.is_file() && read_part(vault, &name).is_ok() {
        return Ok((name, 0));
    }
    let fail = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::StorageFull => "There isn't enough free disk space for the backup.".to_string(),
        _ => format!("Could not create the backup file: {error}"),
    };
    fs::create_dir_all(path.parent().unwrap_or(vault)).map_err(fail)?;
    let mut packer = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 2), Compression::fast());
    packer.write_all(bytes).map_err(fail)?;
    let packed = packer.finish().map_err(fail)?;
    let staging = path.with_extension("making");
    fs::write(&staging, &packed).map_err(fail)?;
    fs::rename(&staging, &path).map_err(fail)?;
    Ok((name, packed.len() as u64))
}

fn reader(path: &Path) -> Result<BufReader<GzDecoder<fs::File>>, String> {
    let file = fs::File::open(path).map_err(|error| format!("Could not open the backup: {error}"))?;
    Ok(BufReader::new(GzDecoder::new(file)))
}

fn head_from(reader: &mut impl BufRead) -> Result<Head, String> {
    let mut line = String::new();
    reader.read_line(&mut line).map_err(|error| format!("The backup is corrupted: {error}"))?;
    let head: Head = serde_json::from_str(&line).map_err(|error| format!("The backup is corrupted: {error}"))?;
    if head.v != 1 {
        return Err("This backup was made by a newer Monolab. Update Monolab to open it.".into());
    }
    Ok(head)
}

pub fn head(path: &Path) -> Result<Head, String> {
    head_from(&mut reader(path)?)
}

pub fn book(path: &Path) -> Result<(Head, Book), String> {
    let mut reader = reader(path)?;
    let head = head_from(&mut reader)?;
    let book = serde_json::from_reader(reader).map_err(|error| format!("The backup is corrupted: {error}"))?;
    Ok((head, book))
}

fn write_book(path: &Path, head: &Head, book: &Book) -> Result<u64, String> {
    let fail = |error: std::io::Error| format!("Could not finish the backup: {error}");
    let staging = path.with_extension("making");
    let mut out = GzEncoder::new(fs::File::create(&staging).map_err(fail)?, Compression::fast());
    let mut text = serde_json::to_vec(head).map_err(|error| error.to_string())?;
    text.push(b'\n');
    text.extend(serde_json::to_vec(book).map_err(|error| error.to_string())?);
    out.write_all(&text).map_err(fail)?;
    out.finish().and_then(|file| file.sync_all()).map_err(fail)?;
    fs::rename(&staging, path).map_err(fail)?;
    Ok(fs::metadata(path).map(|one| one.len()).unwrap_or_default())
}

fn newest(vault: &Path) -> Option<(Head, Book)> {
    let mut names: Vec<(u64, PathBuf)> = fs::read_dir(vault)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            Some((name.strip_suffix(END)?.split_once('-')?.0.parse().ok()?, entry.path()))
        })
        .collect();
    names.sort_by_key(|one| std::cmp::Reverse(one.0));
    let mut merged: Option<(Head, Book)> = None;
    for (_, path) in names.into_iter().take(4) {
        let Ok((head, book)) = book(&path) else { continue };
        match &mut merged {
            None => merged = Some((head, book)),
            Some((first, all)) => {
                let known: HashSet<&str> = all.files.iter().map(|one| one.p.as_str()).collect();
                let more: Vec<Entry> =
                    book.files.into_iter().filter(|one| !known.contains(one.p.as_str()) && one.m + SETTLED_MS < head.at_ms).collect();
                all.files.extend(more);
                first.at_ms = first.at_ms.max(head.at_ms);
            }
        }
    }
    merged
}

pub(super) fn make(vault: &Path, note: &str, worlds_only: bool, found: Found, count: &mut Count) -> Result<BackupFile, String> {
    let _turn = TURN.locked();
    let at_ms = now_ms();
    let before = newest(vault);
    let known: HashMap<&str, &Entry> = before
        .iter()
        .flat_map(|(head, book)| book.files.iter().filter(|one| one.m + SETTLED_MS < head.at_ms).map(|one| (one.p.as_str(), one)))
        .collect();
    let mut added = 0;
    let mut book = Book { files: Vec::with_capacity(found.files.len()), dirs: found.dirs };
    let mut buffer = vec![0_u8; PART];
    for (inside, path) in found.files {
        count.task.check()?;
        let Ok(mut source) = fs::File::open(&path) else { continue };
        let meta = source.metadata().ok();
        let size = meta.as_ref().map(|one| one.len()).unwrap_or_default();
        let changed = meta
            .and_then(|one| one.modified().ok())
            .and_then(|one| one.duration_since(UNIX_EPOCH).ok())
            .map(|one| one.as_millis() as u64)
            .unwrap_or(u64::MAX / 2);
        if let Some(old) = known.get(inside.as_str()) {
            let whole = |name: &String| place(vault, name).is_ok_and(|path| path.metadata().is_ok_and(|one| one.len() > 0));
            if old.s == size && old.m == changed && old.h.iter().all(whole) {
                book.files.push((*old).clone());
                count.done += size;
                count.task.step(count.done, count.total, "bytes", &inside);
                continue;
            }
        }
        let mut entry = Entry { p: inside, s: 0, c: 0, m: changed, h: Vec::new() };
        let mut sum = crc32fast::Hasher::new();
        loop {
            count.task.check()?;
            let mut filled = 0;
            while filled < PART {
                match source.read(&mut buffer[filled..]) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => filled += read,
                }
            }
            if filled == 0 {
                break;
            }
            sum.update(&buffer[..filled]);
            let (name, new) = keep_part(vault, &buffer[..filled])?;
            entry.h.push(name);
            entry.s += filled as u64;
            added += new;
            count.done += filled as u64;
            count.task.step(count.done, count.total, "bytes", &entry.p);
            if filled < PART {
                break;
            }
        }
        entry.c = sum.finalize();
        if entry.s != size {
            entry.m = u64::MAX / 2;
        }
        book.files.push(entry);
    }
    let created_at = at_ms / 1000;
    let file_name = format!("{created_at}-{}{END}", safe(note));
    let head = Head { v: 1, added, total: book.files.iter().map(|one| one.s).sum(), at_ms };
    let size = added + write_book(&vault.join(&file_name), &head, &book)?;
    Ok(BackupFile { file_name, size_mib: mib(size), created_at, note: note.into(), worlds_only, whole_mib: Some(mib(head.total)) })
}

pub fn mib(bytes: u64) -> f64 {
    bytes as f64 / 1024.0 / 1024.0
}

pub fn gc(vault: &Path) {
    let _turn = TURN.locked();
    let open = OPEN.locked();
    if open.iter().any(|one| one == vault) {
        return;
    }
    if let Err(error) = clean(vault) {
        eprintln!("[backup] parts were not cleaned up: {error}");
    }
}

fn clean(vault: &Path) -> Result<(), String> {
    let store = vault.join(STORE);
    if !store.is_dir() {
        return Ok(());
    }
    let mut used: HashSet<String> = HashSet::new();
    for entry in fs::read_dir(vault).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.file_name().to_string_lossy().ends_with(END) {
            used.extend(book(&entry.path())?.1.files.into_iter().flat_map(|one| one.h));
        }
    }
    for folder in fs::read_dir(&store).map_err(|error| error.to_string())?.flatten() {
        for part in fs::read_dir(folder.path()).map_err(|error| error.to_string())?.flatten() {
            let name = part.file_name().to_string_lossy().to_string();
            let ours = name.trim_end_matches(".making");
            if ours.len() == NAME && ours.bytes().all(|one| one.is_ascii_hexdigit()) && !used.contains(&name) {
                let _ = fs::remove_file(part.path());
            }
        }
    }
    Ok(())
}

struct Reading(PathBuf);

impl Reading {
    fn begin(vault: &Path) -> Self {
        OPEN.locked().push(vault.to_path_buf());
        Self(vault.to_path_buf())
    }
}

impl Drop for Reading {
    fn drop(&mut self) {
        let mut open = OPEN.locked();
        if let Some(at) = open.iter().position(|one| *one == self.0) {
            open.swap_remove(at);
        }
    }
}

pub struct Opened {
    vault: PathBuf,
    pub book: Book,
    _reading: Reading,
}

impl Opened {
    pub fn open(path: &Path) -> Result<Self, String> {
        let vault = path.parent().ok_or("That backup was not found.")?.to_path_buf();
        let reading = Reading::begin(&vault);
        Ok(Self { book: book(path)?.1, vault, _reading: reading })
    }

    pub fn verify(&self, wanted: impl Fn(&str) -> bool) -> Result<(), String> {
        let mut seen = HashSet::new();
        for entry in self.book.files.iter().filter(|one| wanted(&one.p)) {
            let mut size = 0;
            for name in &entry.h {
                if seen.insert(name) {
                    size += read_part(&self.vault, name)?.len() as u64;
                }
            }
            if size > entry.s {
                return Err("The backup is corrupted: a file has the wrong size.".into());
            }
        }
        Ok(())
    }

    pub fn copy(&self, at: usize, out: &mut dyn Write) -> Result<(), String> {
        for name in &self.book.files[at].h {
            out.write_all(&read_part(&self.vault, name)?).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

pub fn to_zip(path: &Path, target: &Path) -> Result<(), String> {
    let opened = Opened::open(path)?;
    let file = fs::File::create(target).map_err(|error| format!("Could not create the backup file: {error}"))?;
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
    for dir in &opened.book.dirs {
        writer.add_directory(format!("{dir}/"), options).map_err(|error| error.to_string())?;
    }
    for (at, entry) in opened.book.files.iter().enumerate() {
        writer.start_file(entry.p.as_str(), options).map_err(|error| error.to_string())?;
        opened.copy(at, &mut writer)?;
    }
    writer.finish().map(drop).map_err(|error| format!("Could not finish the backup: {error}"))
}
