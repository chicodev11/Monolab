//! Content sync: a folder on this PC kept copied into a folder of a server (a plugin's build output, a datapack, a
//! mod pack's `mods` and `config`). Only files that changed since the last push go over, and with
//! `mirror_deletes` only files this sync put there are taken away again, never anything else in the target.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// Folders never copied.
const SKIPPED: [&str; 4] = [".git", "node_modules", ".gradle", ".idea"];
pub const MOST_FILES: usize = 5_000;
pub const MOST_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncLink {
    pub id: String,
    /// A folder on this PC.
    pub source: String,
    /// A folder inside the server, with forward slashes.
    pub target: String,
    /// Push by itself a few seconds after files stop changing.
    pub auto: bool,
    /// Take away files this sync pushed once they are gone from `source`.
    pub mirror_deletes: bool,
    /// A console command to send after a push that changed something (empty: none).
    pub after_command: String,
    /// Unix seconds of the last push, and what it did or why it failed.
    pub last_at: u64,
    pub last_note: String,
}

/// A file's size and modified time (ms), by path inside the folder.
pub type Listing = BTreeMap<String, (u64, u64)>;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Saved {
    pub links: Vec<SyncLink>,
    /// What each link pushed last, by link id.
    pub pushed: BTreeMap<String, Listing>,
}

/// `target` as a clean path inside the server, or why it can't be used.
pub fn clean_target(target: &str) -> Result<String, String> {
    let parts: Vec<&str> = target.split(['/', '\\']).map(str::trim).filter(|one| !one.is_empty() && *one != ".").collect();
    if parts.is_empty() {
        return Err("Pick a folder inside the server, like plugins or mods.".into());
    }
    if parts.iter().any(|one| *one == ".." || one.contains(':')) || target.trim_start().starts_with(['/', '\\']) {
        return Err("The server folder must stay inside the server.".into());
    }
    Ok(parts.join("/"))
}

/// Every file under `source` (not following links), or why it can't be read.
pub fn scan(source: &Path) -> Result<Listing, String> {
    if !source.is_dir() {
        return Err("The folder on this PC is gone.".into());
    }
    let mut out = Listing::new();
    let mut stack = vec![(source.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        let entries = fs::read_dir(&dir).map_err(|error| format!("Could not read {}: {error}", dir.display()))?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(kind) = entry.file_type() else { continue };
            let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            if kind.is_dir() {
                if !SKIPPED.contains(&name.as_str()) {
                    stack.push((entry.path(), path));
                }
            } else if kind.is_file() {
                let Ok(meta) = entry.metadata() else { continue };
                if meta.len() > MOST_BYTES {
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |time| time.as_millis() as u64);
                out.insert(path, (meta.len(), modified));
                if out.len() > MOST_FILES {
                    return Err(format!("More than {MOST_FILES} files: pick a smaller folder."));
                }
            }
        }
    }
    Ok(out)
}

/// What to copy (new or changed) and what to take away (pushed before, gone now; only with `mirror`).
pub fn plan(now: &Listing, pushed: &Listing, mirror: bool) -> (Vec<String>, Vec<String>) {
    let changed = now.iter().filter(|(path, seen)| pushed.get(*path) != Some(seen)).map(|(path, _)| path.clone()).collect();
    let removed = if mirror { pushed.keys().filter(|path| !now.contains_key(*path)).cloned().collect() } else { Vec::new() };
    (changed, removed)
}

pub fn read(path: &Path) -> Saved {
    fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

pub fn write(path: &Path, saved: &Saved) -> Result<(), String> {
    let text = serde_json::to_string_pretty(saved).map_err(|error| error.to_string())?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, text).map_err(|error| format!("Could not save the sync settings: {error}"))?;
    fs::rename(&temp, path).map_err(|error| format!("Could not save the sync settings: {error}"))
}

/// The links to keep from what the app sent: ids made for new ones, targets cleaned, sources that are folders.
pub fn checked(links: Vec<SyncLink>, kept: &[SyncLink]) -> Result<Vec<SyncLink>, String> {
    let mut out = Vec::new();
    for (at, mut one) in links.into_iter().enumerate() {
        one.target = clean_target(&one.target)?;
        if !Path::new(one.source.trim()).is_dir() {
            return Err(format!("{} is not a folder on this PC.", one.source.trim()));
        }
        one.source = one.source.trim().to_string();
        one.after_command = one.after_command.trim().trim_start_matches('/').to_string();
        if one.id.is_empty() || out.iter().any(|other: &SyncLink| other.id == one.id) {
            one.id = format!(
                "link-{}-{at}",
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_millis())
            );
        }
        if let Some(was) = kept.iter().find(|was| was.id == one.id) {
            one.last_at = was.last_at;
            one.last_note = was.last_note.clone();
        }
        out.push(one);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_stay_inside() {
        assert_eq!(clean_target(" plugins\\ ").unwrap(), "plugins");
        assert_eq!(clean_target("world/datapacks/./mine").unwrap(), "world/datapacks/mine");
        assert!(clean_target("../x").is_err());
        assert!(clean_target("/etc").is_err());
        assert!(clean_target("C:/x").is_err());
        assert!(clean_target("  ").is_err());
    }

    #[test]
    fn plans_only_what_changed() {
        let now: Listing = [("a.jar".into(), (10, 5)), ("cfg/b.yml".into(), (3, 9))].into();
        let pushed: Listing = [("a.jar".into(), (10, 5)), ("cfg/b.yml".into(), (3, 1)), ("old.jar".into(), (1, 1))].into();
        assert_eq!(plan(&now, &pushed, false), (vec!["cfg/b.yml".to_string()], vec![]));
        assert_eq!(plan(&now, &pushed, true).1, vec!["old.jar".to_string()]);
    }

    #[test]
    fn scans_and_skips_git() {
        let base = std::env::temp_dir().join(format!("monolab-sync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::create_dir_all(base.join(".git")).unwrap();
        fs::write(base.join("a.txt"), "a").unwrap();
        fs::write(base.join("sub").join("b.txt"), "bb").unwrap();
        fs::write(base.join(".git").join("HEAD"), "x").unwrap();
        let found = scan(&base).unwrap();
        assert_eq!(found.keys().cloned().collect::<Vec<_>>(), ["a.txt", "sub/b.txt"]);
        assert_eq!(found["sub/b.txt"].0, 2);
        let _ = fs::remove_dir_all(&base);
    }
}
