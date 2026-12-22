use crate::app::db;
use serde::de::DeserializeOwned;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

fn beside(path: &Path, tail: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(tail);
    path.with_file_name(name)
}

fn backup_of(path: &Path) -> PathBuf {
    match (db::root(), path.parent()) {
        (Some(root), Some(parent)) if parent == root => {
            let mut name = path.file_name().unwrap_or_default().to_os_string();
            name.push(".bak");
            root.join("backups").join(name)
        }
        _ => beside(path, ".bak"),
    }
}

fn backup_to_read(path: &Path) -> PathBuf {
    let now = backup_of(path);
    if now.exists() {
        now
    } else {
        beside(path, ".bak")
    }
}

pub(crate) fn is_json(text: &str) -> bool {
    serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok()
}

pub fn read_text(path: &Path) -> Result<Option<String>, String> {
    if let Some(name) = db::doc_name(path) {
        if let Some(text) = db::with(|db| db.doc(name))? {
            return Ok(Some(text));
        }
    }
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {}: {error}", path.file_name().unwrap_or_default().to_string_lossy())),
    }
}

pub fn read_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    read_text(path).ok().flatten().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

pub fn remove(path: &Path) -> Result<(), String> {
    if let Some(name) = db::doc_name(path) {
        db::with(|db| db.remove_doc(name))?;
    }
    for one in [path.to_path_buf(), backup_of(path)] {
        if one.exists() {
            fs::remove_file(&one).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

pub fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(name) = db::doc_name(path) {
        return db::with(|db| db.set_doc(name, text)).map_err(std::io::Error::other);
    }
    let temp = beside(path, ".tmp");
    {
        let mut file = fs::File::create(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
    }
    if fs::read_to_string(path).is_ok_and(|old| is_json(&old)) {
        let backup = backup_of(path);
        if let Some(folder) = backup.parent() {
            let _ = fs::create_dir_all(folder);
        }
        let _ = fs::copy(path, backup);
    }
    fs::rename(&temp, path)
}

pub fn write_bytes(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temp = beside(path, ".tmp");
    fs::write(&temp, bytes)?;
    fs::rename(&temp, path)
}

pub fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    if let Some(doc) = db::doc_name(path) {
        if let Some(text) = db::with(|db| db.doc(doc))? {
            return serde_json::from_str(&text).map(Some).map_err(|error| format!("{name} is damaged ({error}). It was left as it is."));
        }
        if !path.exists() {
            return Ok(None);
        }
    }
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return restore_backup(path, &name),
        Err(error) => return Err(format!("Could not read {name}: {error}")),
    };
    match serde_json::from_str(&text) {
        Ok(value) => Ok(Some(value)),
        Err(error) => {
            let backup = backup_to_read(path);
            let saved = fs::read_to_string(&backup).ok().and_then(|old| serde_json::from_str::<T>(&old).ok());
            match saved {
                Some(value) => {
                    set_aside_file(path);
                    let _ = fs::copy(&backup, path);
                    Ok(Some(value))
                }
                None => Err(format!("{name} is damaged ({error}). It was left as it is.")),
            }
        }
    }
}

pub(crate) const SEALED: &str = "monolab-sealed-1:";

pub fn read_secret<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    use base64::Engine;
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let Some(text) = read_text(path)? else { return Ok(None) };
    if let Some(rest) = text.trim().strip_prefix(SEALED) {
        let sealed = base64::engine::general_purpose::STANDARD.decode(rest).map_err(|_| format!("{name} is damaged."))?;
        let plain =
            crate::app::device::unseal(&sealed).ok_or(format!("{name} was saved by another Windows user and can't be opened here."))?;
        return serde_json::from_slice(&plain).map(Some).map_err(|error| format!("{name} is damaged ({error})."));
    }
    let value = serde_json::from_str(&text).map_err(|error| format!("{name} is damaged ({error}). It was left as it is."))?;
    let _ = write_secret(path, &text);
    Ok(Some(value))
}

pub(crate) fn seal(json: &str) -> Option<String> {
    use base64::Engine;
    let sealed = crate::app::device::seal(json.as_bytes())?;
    Some(format!("{SEALED}{}", base64::engine::general_purpose::STANDARD.encode(sealed)))
}

pub fn write_secret(path: &Path, json: &str) -> std::io::Result<()> {
    let text = seal(json).ok_or_else(|| std::io::Error::other("Windows could not seal the passwords."))?;
    if let Some(name) = db::doc_name(path) {
        db::with(|db| db.set_doc(name, &text)).map_err(std::io::Error::other)?;
        for old in [path.to_path_buf(), backup_of(path), beside(path, ".bak")] {
            let _ = fs::remove_file(old);
        }
        return Ok(());
    }
    let temp = beside(path, ".tmp");
    {
        let mut file = fs::File::create(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&temp, path)?;
    for plain in [backup_of(path), beside(path, ".bak")] {
        let _ = fs::remove_file(plain);
    }
    Ok(())
}

fn restore_backup<T: DeserializeOwned>(path: &Path, name: &str) -> Result<Option<T>, String> {
    let backup = backup_to_read(path);
    let Ok(text) = fs::read_to_string(&backup) else {
        return Ok(None);
    };
    let value = serde_json::from_str(&text).map_err(|error| format!("{name} is missing and its backup is damaged ({error})."))?;
    let _ = fs::copy(&backup, path);
    Ok(Some(value))
}

pub fn set_aside(path: &Path) {
    if let Some(name) = db::doc_name(path) {
        let _ = db::with(|db| db.set_doc_aside(name));
    }
    set_aside_file(path);
}

pub(crate) fn set_aside_file(path: &Path) -> Option<PathBuf> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or_default();
    let target = beside(path, &format!(".broken-{stamp}"));
    fs::rename(path, &target).ok().map(|_| target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("monolab-store-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keeps_the_last_good_copy_and_falls_back_to_it() {
        let dir = folder("fallback");
        let file = dir.join("instances.json");
        assert_eq!(read::<Vec<u32>>(&file).unwrap(), None);
        write(&file, "[1,2]").unwrap();
        write(&file, "[1,2,3]").unwrap();
        assert_eq!(fs::read_to_string(dir.join("instances.json.bak")).unwrap(), "[1,2]");

        fs::write(&file, "[1,2,3").unwrap();
        assert_eq!(read::<Vec<u32>>(&file).unwrap(), Some(vec![1, 2]));
        assert_eq!(read::<Vec<u32>>(&file).unwrap(), Some(vec![1, 2]));
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|one| one.file_name().to_string_lossy().contains(".broken-")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn secrets_are_sealed_and_old_plain_files_too() {
        let dir = folder("secrets");
        let file = dir.join("ssh-secrets.json");
        fs::write(&file, r#"{"host":"hunter2"}"#).unwrap();
        fs::write(dir.join("ssh-secrets.json.bak"), r#"{"host":"old"}"#).unwrap();
        let read: std::collections::HashMap<String, String> = read_secret(&file).unwrap().unwrap();
        assert_eq!(read["host"], "hunter2");
        let disk = fs::read_to_string(&file).unwrap();
        assert!(disk.starts_with(SEALED) && !disk.contains("hunter2"), "sealed on read: {disk}");
        assert!(!dir.join("ssh-secrets.json.bak").exists(), "the plain backup is gone");
        write_secret(&file, r#"{"host":"new"}"#).unwrap();
        let again: std::collections::HashMap<String, String> = read_secret(&file).unwrap().unwrap();
        assert_eq!(again["host"], "new");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn never_reads_damage_as_empty() {
        let dir = folder("damaged");
        let file = dir.join("settings.json");
        fs::write(&file, "{\"a\":").unwrap();
        assert!(read::<serde_json::Value>(&file).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"a\":");

        write(&file, "{}").unwrap();
        assert!(!dir.join("settings.json.bak").exists(), "a damaged file must not become the backup");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovers_when_only_the_backup_survived() {
        let dir = folder("only-backup");
        let file = dir.join("tasks.json");
        fs::write(dir.join("tasks.json.bak"), "[7]").unwrap();
        assert_eq!(read::<Vec<u32>>(&file).unwrap(), Some(vec![7]));
        assert!(file.is_file());
        let _ = fs::remove_dir_all(&dir);
    }
}
