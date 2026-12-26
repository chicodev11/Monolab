use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const MAX_FILE: u64 = 512 * 1024;
const MAX_FILES: usize = 20_000;
const MAX_DEPTH: usize = 10;
pub const KEEP: usize = 3_000;

const TEXT_EXTENSIONS: &[&str] = &[
    "properties",
    "yml",
    "yaml",
    "json",
    "json5",
    "jsonc",
    "toml",
    "txt",
    "cfg",
    "conf",
    "config",
    "ini",
    "xml",
    "csv",
    "md",
    "sk",
    "js",
    "mjs",
    "ts",
    "lua",
    "py",
    "mcfunction",
    "mcmeta",
    "snbt",
    "lang",
    "zs",
    "sh",
    "bat",
    "cmd",
    "ps1",
    "env",
    "hocon",
    "secret",
    "list",
    "kts",
    "gradle",
];

const SKIP_DIRS: &[&str] = &[
    ".git",
    ".rewind",
    "logs",
    "crash-reports",
    "cache",
    ".cache",
    "libraries",
    "versions",
    "backups",
    "node_modules",
    "debug",
    ".fabric",
    ".mixin.out",
    "bluemap",
    "dynmap",
    "squaremap",
    "region",
    "entities",
    "poi",
    "playerdata",
    "stats",
    "DIM-1",
    "DIM1",
    "bundler",
    "jre",
    "java",
    "runtime",
    "server-data",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
struct Seen {
    mtime: u64,
    size: u64,
    hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RewindEntry {
    pub id: String,
    pub at: u64,
    pub path: String,
    pub kind: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
}

pub type Listing = Vec<(String, u64, u64)>;

pub enum Look {
    Text(String),
    Skip,
}

const LIST_END: &str = "//listed";

fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

pub fn far_command(folder: &str) -> String {
    let dirs: Vec<String> = SKIP_DIRS.iter().map(|one| format!("-iname {}", quoted(one))).collect();
    let files: Vec<String> = TEXT_EXTENSIONS.iter().map(|one| format!("-iname {}", quoted(&format!("*.{one}")))).collect();
    format!(
        "cd {} && {{ LC_ALL=C find . -maxdepth {} -type d \\( {} -o -name '.?*' ! -name .minecraft \\) -prune -o -type f \\( -name level.dat -o -size -{} \\( {} \\) \\) -printf '%T@\\t%s\\t%P\\n' 2>/dev/null; find . -maxdepth 0 -printf '{LIST_END}\\n'; }}",
        quoted(folder),
        MAX_DEPTH + 1,
        dirs.join(" -o "),
        MAX_FILE / 512 + 1,
        files.join(" -o "),
    )
}

pub fn far_listing(text: &str) -> Option<Listing> {
    let body = text.trim_end().strip_suffix(LIST_END)?;
    let rows: Listing = body
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let at = parts.next()?.parse::<f64>().ok()?;
            let size = parts.next()?.parse::<u64>().ok()?;
            Some((parts.next()?.to_string(), (at * 1000.0) as u64, size))
        })
        .collect();
    let worlds: Vec<String> = rows
        .iter()
        .filter_map(|(path, _, _)| path.strip_suffix("level.dat"))
        .filter(|one| one.ends_with('/'))
        .map(str::to_string)
        .collect();
    let mut out: Listing = rows
        .into_iter()
        .filter(|(path, _, size)| {
            let name = path.rsplit('/').next().unwrap_or(path);
            tracked_name(name) && *size <= MAX_FILE && !app_state(path) && !worlds.iter().any(|one| path.starts_with(one.as_str()))
        })
        .filter(|(path, _, _)| crate::app::paths::check_relative(path).is_ok())
        .collect();
    out.sort();
    out.truncate(MAX_FILES);
    Some(out)
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RewindVersions {
    pub before: Option<String>,
    pub after: Option<String>,
    pub current: Option<String>,
}

pub struct Store {
    dir: PathBuf,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|one| one.as_secs()).unwrap_or(0)
}

fn now_millis() -> u128 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0)
}

pub fn hash_of(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

fn tracked_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower == "eula.txt" || lower.ends_with(".lock") {
        return false;
    }
    if matches!(lower.as_str(), "ops.json" | "whitelist.json" | "banned-players.json" | "banned-ips.json") {
        return true;
    }
    lower.rsplit_once('.').is_some_and(|(_, ext)| TEXT_EXTENSIONS.contains(&ext))
}

fn skip_dir(dir: &Path, name: &str) -> bool {
    SKIP_DIRS.iter().any(|one| one.eq_ignore_ascii_case(name))
        || name.starts_with('.') && name != ".minecraft"
        || dir.join("level.dat").is_file()
}

const APP_STATE: &[&str] = &[
    "live.json",
    "net.json",
    "watch.json",
    "watch-live.json",
    "watch.on",
    "loaded.json",
    "inventories.json",
    "integrations.json",
    "commands.json",
    "web-status.json",
    "relay-ips.json",
    "studio/live.json",
    "studio/status.json",
];

fn app_state(path: &str) -> bool {
    if matches!(path, "usercache.json" | "usernamecache.json") {
        return true;
    }
    ["plugins/Monolab/", "plugins/data/monolab/", "config/monolab/"]
        .iter()
        .find_map(|home| path.strip_prefix(home))
        .is_some_and(|rest| APP_STATE.contains(&rest) || rest.ends_with(".tmp") || rest.starts_with("map/") || rest.starts_with("players/"))
}

fn without_comments(text: &str) -> Vec<&str> {
    text.lines().map(str::trim_end).filter(|line| !line.trim_start().starts_with('#')).collect()
}

fn only_comments_changed(path: &str, before: &str, after: &str) -> bool {
    path.ends_with(".properties") && without_comments(before) == without_comments(after)
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8_000).any(|byte| *byte == 0)
}

pub fn walk(root: &Path) -> Vec<(String, u64, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(read) = fs::read_dir(&dir) else { continue };
        for one in read.flatten() {
            if out.len() >= MAX_FILES {
                return out;
            }
            let Ok(kind) = one.file_type() else { continue };
            if kind.is_symlink() {
                continue;
            }
            let name = one.file_name().to_string_lossy().to_string();
            let path = one.path();
            if kind.is_dir() {
                if depth < MAX_DEPTH && !skip_dir(&path, &name) {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !tracked_name(&name) {
                continue;
            }
            let Ok(meta) = one.metadata() else { continue };
            if meta.len() > MAX_FILE {
                continue;
            }
            let mtime = meta.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map(|at| at.as_millis() as u64).unwrap_or(0);
            let Ok(relative) = path.strip_prefix(root) else { continue };
            let relative = relative.to_string_lossy().replace('\\', "/");
            if app_state(&relative) {
                continue;
            }
            out.push((relative, mtime, meta.len()));
        }
    }
    out
}

impl Store {
    pub fn open(dir: PathBuf) -> Self {
        Store { dir }
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn log_path(&self) -> PathBuf {
        self.dir.join("log.jsonl")
    }

    fn object_path(&self, hash: &str) -> Option<PathBuf> {
        if hash.len() < 3 || !hash.chars().all(|one| one.is_ascii_hexdigit()) {
            return None;
        }
        Some(self.dir.join("objects").join(&hash[..2]).join(hash))
    }

    fn read_index(&self) -> Option<HashMap<String, Seen>> {
        let text = fs::read_to_string(self.index_path()).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn write_index(&self, index: &HashMap<String, Seen>) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        let text = serde_json::to_string(index).map_err(|error| error.to_string())?;
        let temp = self.dir.join("index.json.tmp");
        fs::write(&temp, text).map_err(|error| error.to_string())?;
        fs::rename(&temp, self.index_path()).map_err(|error| error.to_string())
    }

    fn keep_object(&self, hash: &str, bytes: &[u8]) -> Result<(), String> {
        let path = self.object_path(hash).ok_or("Bad content id.")?;
        if path.is_file() {
            return Ok(());
        }
        fs::create_dir_all(path.parent().ok_or("Bad content path.")?).map_err(|error| error.to_string())?;
        let mut encoder = GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(bytes).map_err(|error| error.to_string())?;
        let packed = encoder.finish().map_err(|error| error.to_string())?;
        let temp = path.with_extension("tmp");
        fs::write(&temp, packed).map_err(|error| error.to_string())?;
        fs::rename(&temp, &path).map_err(|error| error.to_string())
    }

    pub fn read_object(&self, hash: &str) -> Option<String> {
        let packed = fs::read(self.object_path(hash)?).ok()?;
        let mut text = String::new();
        GzDecoder::new(packed.as_slice()).read_to_string(&mut text).ok()?;
        Some(text)
    }

    fn append(&self, entries: &[RewindEntry]) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        let mut file = fs::OpenOptions::new().create(true).append(true).open(self.log_path()).map_err(|error| error.to_string())?;
        let mut text = String::new();
        for one in entries {
            text.push_str(&serde_json::to_string(one).map_err(|error| error.to_string())?);
            text.push('\n');
        }
        file.write_all(text.as_bytes()).map_err(|error| error.to_string())
    }

    pub fn entries(&self) -> Vec<RewindEntry> {
        let Ok(file) = fs::File::open(self.log_path()) else { return Vec::new() };
        BufReader::new(file).lines().map_while(Result::ok).filter_map(|line| serde_json::from_str(&line).ok()).collect()
    }

    pub fn list(&self, path: Option<&str>, limit: usize) -> Vec<RewindEntry> {
        let mut all = self.entries();
        all.reverse();
        all.into_iter()
            .filter(|one| !app_state(&one.path) && path.is_none_or(|wanted| one.path == wanted) && !self.comment_only(one))
            .take(limit)
            .collect()
    }

    fn comment_only(&self, entry: &RewindEntry) -> bool {
        if entry.kind != "changed" || !entry.path.ends_with(".properties") {
            return false;
        }
        let text = |hash: &Option<String>| hash.as_deref().and_then(|one| self.read_object(one));
        match (text(&entry.before), text(&entry.after)) {
            (Some(before), Some(after)) => only_comments_changed(&entry.path, &before, &after),
            _ => false,
        }
    }

    pub fn unread(&self, listing: &Listing) -> Vec<String> {
        let index = self.read_index().unwrap_or_default();
        listing
            .iter()
            .filter(|(path, mtime, size)| index.get(path).is_none_or(|one| one.mtime != *mtime || one.size != *size))
            .map(|one| one.0.clone())
            .collect()
    }

    pub fn look(&self, bytes: &[u8]) -> Result<Look, String> {
        if looks_binary(bytes) {
            return Ok(Look::Skip);
        }
        let hash = hash_of(bytes);
        self.keep_object(&hash, bytes)?;
        Ok(Look::Text(hash))
    }

    pub fn scan(&self, root: &Path, by: &dyn Fn(&str, u64) -> Option<String>) -> Result<Vec<RewindEntry>, String> {
        let read = |relative: &str| match fs::read(root.join(relative)) {
            Ok(bytes) => self.look(&bytes),
            Err(_) => Ok(Look::Skip),
        };
        self.record(walk(root), &read, by)
    }

    pub fn record(
        &self,
        listing: Listing,
        read: &dyn Fn(&str) -> Result<Look, String>,
        by: &dyn Fn(&str, u64) -> Option<String>,
    ) -> Result<Vec<RewindEntry>, String> {
        let first = self.read_index().is_none();
        let mut index = self.read_index().unwrap_or_default();
        let mut found = HashSet::new();
        let mut out = Vec::new();
        let mut counter = 0u32;
        let mut stamp = || {
            counter += 1;
            format!("{}-{counter:04}", now_millis())
        };
        let mut changed_index = first;
        for (relative, mtime, size) in listing {
            found.insert(relative.clone());
            let known = index.get(&relative);
            if known.is_some_and(|one| one.mtime == mtime && one.size == size) {
                continue;
            }
            let Look::Text(hash) = read(&relative)? else { continue };
            changed_index = true;
            let before = known.map(|one| one.hash.clone());
            if before.as_deref() == Some(hash.as_str()) {
                index.insert(relative, Seen { mtime, size, hash });
                continue;
            }
            let quiet = relative.ends_with(".properties")
                && before
                    .as_deref()
                    .and_then(|one| self.read_object(one))
                    .zip(self.read_object(&hash))
                    .is_some_and(|(old, new)| only_comments_changed(&relative, &old, &new));
            if !first && !quiet {
                out.push(RewindEntry {
                    id: stamp(),
                    at: now_secs(),
                    path: relative.clone(),
                    kind: if before.is_some() { "changed" } else { "added" }.into(),
                    before,
                    after: Some(hash.clone()),
                    size,
                    by: by(&relative, now_secs()),
                });
            }
            index.insert(relative, Seen { mtime, size, hash });
        }
        let gone: Vec<String> = index.keys().filter(|one| !found.contains(*one)).cloned().collect();
        for relative in gone {
            let Some(seen) = index.remove(&relative) else { continue };
            changed_index = true;
            if app_state(&relative) {
                continue;
            }
            let who = by(&relative, now_secs());
            out.push(RewindEntry {
                id: stamp(),
                at: now_secs(),
                path: relative,
                kind: "deleted".into(),
                before: Some(seen.hash),
                after: None,
                size: 0,
                by: who,
            });
        }
        if changed_index {
            self.write_index(&index)?;
        }
        self.append(&out)?;
        if !out.is_empty() {
            self.trim(KEEP)?;
        }
        Ok(out)
    }

    pub fn trim(&self, keep: usize) -> Result<(), String> {
        let all = self.entries();
        if all.len() <= keep + keep / 10 {
            return Ok(());
        }
        let kept = &all[all.len() - keep..];
        let temp = self.dir.join("log.jsonl.tmp");
        let mut text = String::new();
        for one in kept {
            text.push_str(&serde_json::to_string(one).map_err(|error| error.to_string())?);
            text.push('\n');
        }
        fs::write(&temp, text).map_err(|error| error.to_string())?;
        fs::rename(&temp, self.log_path()).map_err(|error| error.to_string())?;
        let mut used: HashSet<String> = kept.iter().flat_map(|one| [one.before.clone(), one.after.clone()]).flatten().collect();
        used.extend(self.read_index().unwrap_or_default().into_values().map(|one| one.hash));
        let Ok(buckets) = fs::read_dir(self.dir.join("objects")) else { return Ok(()) };
        for bucket in buckets.flatten() {
            let Ok(files) = fs::read_dir(bucket.path()) else { continue };
            for file in files.flatten() {
                let name = file.file_name().to_string_lossy().to_string();
                if !used.contains(&name) {
                    let _ = fs::remove_file(file.path());
                }
            }
        }
        Ok(())
    }

    pub fn find(&self, id: &str) -> Option<RewindEntry> {
        self.entries().into_iter().find(|one| one.id == id)
    }

    pub fn versions(&self, root: &Path, id: &str) -> Result<RewindVersions, String> {
        let entry = self.find(id).ok_or("That change is no longer in the history.")?;
        let current = crate::app::paths::check_relative(&entry.path).ok().and_then(|rel| fs::read_to_string(root.join(rel)).ok());
        Ok(self.versions_with(&entry, current))
    }

    pub fn versions_with(&self, entry: &RewindEntry, current: Option<String>) -> RewindVersions {
        let text = |hash: &Option<String>| hash.as_deref().and_then(|one| self.read_object(one));
        RewindVersions { before: text(&entry.before), after: text(&entry.after), current }
    }

    pub fn side(&self, id: &str, side: &str) -> Result<(RewindEntry, Option<String>, Option<String>), String> {
        let entry = self.find(id).ok_or("That change is no longer in the history.")?;
        let hash = match side {
            "before" => entry.before.clone(),
            "after" => entry.after.clone(),
            _ => return Err("Choose before or after.".into()),
        };
        let text = match &hash {
            Some(hash) => Some(self.read_object(hash).ok_or("The saved content is missing.")?),
            None => None,
        };
        Ok((entry, hash, text))
    }

    pub fn note_restored(&self, entry: &RewindEntry, hash: Option<String>, mtime: u64, size: u64) -> Result<RewindEntry, String> {
        let mut index = self.read_index().unwrap_or_default();
        let previous = match &hash {
            Some(hash) => index.insert(entry.path.clone(), Seen { mtime, size, hash: hash.clone() }),
            None => index.remove(&entry.path),
        };
        self.write_index(&index)?;
        let done = RewindEntry {
            id: format!("{}-r", now_millis()),
            at: now_secs(),
            path: entry.path.clone(),
            kind: "restored".into(),
            before: previous.map(|one| one.hash),
            after: hash,
            size: entry.size,
            by: None,
        };
        self.append(std::slice::from_ref(&done))?;
        Ok(done)
    }

    pub fn restore(&self, root: &Path, id: &str, side: &str) -> Result<RewindEntry, String> {
        let (entry, hash, text) = self.side(id, side)?;
        let relative = crate::app::paths::check_relative(&entry.path)?;
        let (mut mtime, mut size) = (0, 0);
        match text {
            Some(text) => {
                if let Some(parent) = relative.parent().filter(|one| !one.as_os_str().is_empty()) {
                    fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not create the folder: {error}"))?;
                }
                let target = crate::app::paths::resolve_new_in_server(root, &entry.path)?;
                fs::write(&target, text.as_bytes()).map_err(|error| format!("Could not write the file: {error}"))?;
                let meta = fs::metadata(&target).map_err(|error| error.to_string())?;
                mtime = meta.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map(|at| at.as_millis() as u64).unwrap_or(0);
                size = meta.len();
            }
            None => {
                if root.join(&relative).exists() {
                    let real = crate::app::paths::resolve_in_server(root, &entry.path)?;
                    fs::remove_file(real).map_err(|error| format!("Could not delete the file: {error}"))?;
                }
            }
        }
        self.note_restored(&entry, hash, mtime, size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> (PathBuf, Store) {
        let base = std::env::temp_dir().join(format!("se-rewind-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("server");
        fs::create_dir_all(root.join("plugins/Essentials")).unwrap();
        fs::create_dir_all(root.join("world")).unwrap();
        fs::write(root.join("world/level.dat"), b"\0\0").unwrap();
        fs::write(root.join("world/notes.txt"), b"inside a world").unwrap();
        fs::write(root.join("server.properties"), "motd=hi\n").unwrap();
        fs::write(root.join("plugins/Essentials/config.yml"), "a: 1\n").unwrap();
        fs::write(root.join("server.jar"), b"PK\0\0").unwrap();
        (root.canonicalize().map(crate::plain_path).unwrap(), Store::open(base.join("store")))
    }

    fn touch(path: &Path, text: &str) {
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(path, text).unwrap();
    }

    #[test]
    fn walks_text_files_but_not_worlds_or_jars() {
        let (root, _) = sandbox("walk");
        let mut names: Vec<String> = walk(&root).into_iter().map(|one| one.0).collect();
        names.sort();
        assert_eq!(names, vec!["plugins/Essentials/config.yml".to_string(), "server.properties".to_string()]);
    }

    #[test]
    fn first_look_is_quiet_then_changes_are_recorded() {
        let (root, store) = sandbox("record");
        assert!(store.scan(&root, &|_, _| None).unwrap().is_empty());
        assert!(store.scan(&root, &|_, _| None).unwrap().is_empty());

        touch(&root.join("server.properties"), "motd=changed\npvp=false\n");
        fs::write(root.join("plugins/new.yml"), "x: y\n").unwrap();
        fs::remove_file(root.join("plugins/Essentials/config.yml")).unwrap();
        let mut seen = store.scan(&root, &|_, _| None).unwrap();
        seen.sort_by(|a, b| a.path.cmp(&b.path));
        let kinds: Vec<(&str, &str)> = seen.iter().map(|one| (one.path.as_str(), one.kind.as_str())).collect();
        assert_eq!(
            kinds,
            vec![("plugins/Essentials/config.yml", "deleted"), ("plugins/new.yml", "added"), ("server.properties", "changed")]
        );

        let changed = seen.iter().find(|one| one.path == "server.properties").unwrap();
        let versions = store.versions(&root, &changed.id).unwrap();
        assert_eq!(versions.before.as_deref(), Some("motd=hi\n"));
        assert_eq!(versions.after.as_deref(), Some("motd=changed\npvp=false\n"));
        assert_eq!(store.list(None, 10).len(), 3);
        assert_eq!(store.list(Some("server.properties"), 10).len(), 1);
    }

    #[test]
    fn restores_both_ways_and_records_it() {
        let (root, store) = sandbox("restore");
        store.scan(&root, &|_, _| None).unwrap();
        touch(&root.join("server.properties"), "motd=broken settings\n");
        fs::remove_file(root.join("plugins/Essentials/config.yml")).unwrap();
        fs::remove_dir(root.join("plugins/Essentials")).unwrap();
        let seen = store.scan(&root, &|_, _| None).unwrap();
        let changed = seen.iter().find(|one| one.kind == "changed").unwrap();
        let deleted = seen.iter().find(|one| one.kind == "deleted").unwrap();

        store.restore(&root, &changed.id, "before").unwrap();
        assert_eq!(fs::read_to_string(root.join("server.properties")).unwrap(), "motd=hi\n");
        store.restore(&root, &deleted.id, "before").unwrap();
        assert_eq!(fs::read_to_string(root.join("plugins/Essentials/config.yml")).unwrap(), "a: 1\n");
        assert!(store.scan(&root, &|_, _| None).unwrap().is_empty());
        assert_eq!(store.list(None, 1)[0].kind, "restored");

        store.restore(&root, &deleted.id, "after").unwrap();
        assert!(!root.join("plugins/Essentials/config.yml").exists());
        assert!(store.restore(&root, "no-such-id", "before").is_err());
    }

    #[test]
    fn trimming_keeps_the_newest_and_their_content() {
        let (root, store) = sandbox("trim");
        store.scan(&root, &|_, _| None).unwrap();
        for at in 0..30 {
            touch(&root.join("server.properties"), &format!("motd={at}\n{}", "x".repeat(at)));
            store.scan(&root, &|_, _| None).unwrap();
        }
        store.trim(5).unwrap();
        let left = store.entries();
        assert_eq!(left.len(), 5);
        let last = left.last().unwrap();
        assert!(store.versions(&root, &last.id).unwrap().after.is_some());
        let objects: usize =
            fs::read_dir(store.dir.join("objects")).unwrap().flatten().map(|one| fs::read_dir(one.path()).unwrap().count()).sum();
        assert!(objects <= 8, "old content should be dropped, found {objects}");
    }

    #[test]
    fn a_new_date_line_in_properties_is_not_a_change() {
        let (root, store) = sandbox("stamp");
        touch(&root.join("server.properties"), "#Minecraft server properties\n#Wed Dec 16 20:00:00 KST 2026\nmotd=hi\n");
        store.scan(&root, &|_, _| None).unwrap();
        touch(&root.join("server.properties"), "#Minecraft server properties\n#Thu Dec 17 00:17:03 KST 2026\nmotd=hi\n");
        assert!(store.scan(&root, &|_, _| None).unwrap().is_empty());
        touch(&root.join("server.properties"), "#Minecraft server properties\n#Thu Dec 17 01:00:00 KST 2026\nmotd=bye\n");
        let seen = store.scan(&root, &|_, _| None).unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(store.versions(&root, &seen[0].id).unwrap().before.as_deref().map(|text| text.contains("motd=hi")), Some(true));
        assert_eq!(store.list(None, 10).len(), 1);
    }

    #[test]
    fn files_the_addon_writes_itself_stay_out() {
        let (root, store) = sandbox("own");
        fs::create_dir_all(root.join("plugins/Monolab/studio/recipe")).unwrap();
        store.scan(&root, &|_, _| None).unwrap();
        touch(&root.join("plugins/Monolab/live.json"), "{}");
        touch(&root.join("plugins/Monolab/net.json"), "{}");
        touch(&root.join("plugins/Monolab/studio/status.json"), "{}");
        touch(&root.join("plugins/Monolab/studio/recipe/sword.yml"), "a: 1\n");
        let seen = store.scan(&root, &|_, _| None).unwrap();
        let paths: Vec<&str> = seen.iter().map(|one| one.path.as_str()).collect();
        assert_eq!(paths, ["plugins/Monolab/studio/recipe/sword.yml"]);
        assert!(app_state("plugins/Monolab/map/status.json") && app_state("plugins/data/monolab/live.json"));
        assert!(app_state("plugins/Monolab/watch.json") && app_state("plugins/Monolab/watch.json.tmp"));
        assert!(app_state("plugins/Monolab/watch-live.json") && app_state("usercache.json"));
        assert!(!app_state("plugins/Monolab/config.yml"));
        assert!(!app_state("plugins/Other/live.json"));
    }

    #[test]
    fn content_ids_are_checked() {
        let (_, store) = sandbox("ids");
        assert!(store.object_path("../../etc").is_none());
        assert!(store.read_object("zz").is_none());
    }

    #[test]
    fn rewind_entry_reads_old_files() {
        let old = r#"{"id":"1-0001","at":1,"path":"a.yml","kind":"changed","before":null,"after":"x","size":1}"#;
        let entry: RewindEntry = serde_json::from_str(old).unwrap();
        assert_eq!(entry.by, None);
        let named = RewindEntry { by: Some("@amy".into()), ..entry };
        assert!(serde_json::to_string(&named).unwrap().contains(r#""by":"@amy""#));
    }

    #[test]
    fn a_remote_listing_follows_the_same_rules() {
        let text = [
            "1700000000.1230000000\t8\tserver.properties",
            "1700000001.0\t5\tplugins/Essentials/config.yml",
            "1700000001.0\t2\tworld/level.dat",
            "1700000001.0\t9\tworld/notes.txt",
            "1700000001.0\t9\teula.txt",
            "1700000001.0\t9\tplugins/Monolab/live.json",
            "1700000001.0\t9\t../outside.yml",
            "//listed",
        ]
        .join("\n");
        let rows = far_listing(&text).unwrap();
        assert_eq!(
            rows,
            vec![
                ("plugins/Essentials/config.yml".to_string(), 1_700_000_001_000, 5),
                ("server.properties".to_string(), 1_700_000_000_123, 8)
            ]
        );
        assert!(far_listing("1700000000.0\t8\tserver.properties").is_none(), "a cut-off listing is not trusted");
        assert!(far_command("/srv/it's").contains(r"cd '/srv/it'\''s' &&"));
    }

    #[test]
    fn a_remote_server_is_recorded_from_its_listing() {
        let (_, store) = sandbox("far");
        let put = |store: &Store, text: &'static str, at: u64| {
            let listing = vec![("server.properties".to_string(), at, text.len() as u64)];
            let unread = store.unread(&listing);
            let read = |_: &str| store.look(text.as_bytes());
            (unread.len(), store.record(listing, &read, &|_, _| None).unwrap())
        };
        assert_eq!(put(&store, "motd=hi\n", 1).0, 1);
        assert_eq!(put(&store, "motd=hi\n", 1).0, 0);
        let seen = put(&store, "motd=bye\n", 2).1;
        assert_eq!(seen[0].kind, "changed");
        let (entry, hash, text) = store.side(&seen[0].id, "before").unwrap();
        assert_eq!(text.as_deref(), Some("motd=hi\n"));
        store.note_restored(&entry, hash, 0, 0).unwrap();
        assert!(put(&store, "motd=hi\n", 3).1.is_empty());
        let failing = |_: &str| Err("The SSH connection closed.".to_string());
        assert!(store.record(vec![("new.yml".into(), 1, 1)], &failing, &|_, _| None).is_err());
        assert_eq!(store.list(None, 10).len(), 2, "a failed look records nothing");
    }
}
