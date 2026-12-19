use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;
use sha2::{Digest, Sha256};

const FILE_MOST: u64 = 300 * 1024 * 1024;
const SIG_MOST: usize = 16 * 1024;

#[derive(Debug, PartialEq)]
pub struct Wanted {
    pub folder: String,
    pub base: String,
    pub files: Vec<(String, String, u64)>,
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
}

fn sha_text(value: &Value) -> Option<String> {
    let text = value.as_str()?.to_ascii_lowercase();
    (text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(text)
}

fn section(value: &Value, kind: &str, number_key: &str) -> Option<Wanted> {
    let part = value.get(kind)?;
    let number = part.get(number_key)?.as_u64()?;
    let base = part.get("base")?.as_str()?;
    if !base.starts_with("https://") || !base.ends_with('/') {
        return None;
    }
    let mut files = Vec::new();
    for (key, file) in part.get("files")?.as_object()? {
        let name = if kind == "fork" { file.get("name")?.as_str()? } else { key.as_str() };
        let sha = sha_text(file.get("sha256")?)?;
        let size = file.get("size")?.as_u64()?;
        if !safe_name(name) || size == 0 || size > FILE_MOST {
            return None;
        }
        files.push((name.to_string(), sha, size));
    }
    files.sort();
    files.dedup();
    (!files.is_empty()).then(|| Wanted { folder: format!("{kind}-{number}"), base: base.to_string(), files })
}

pub fn wanted(list: &str) -> Vec<Wanted> {
    let Ok(value) = serde_json::from_str::<Value>(list) else { return Vec::new() };
    if value.get("schema").and_then(Value::as_u64) != Some(1) {
        return Vec::new();
    }
    [section(&value, "addon", "version"), section(&value, "fork", "build")].into_iter().flatten().collect()
}

fn sha_of(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Some(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn have(path: &Path, sha: &str, size: u64) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == size) && sha_of(path).as_deref() == Some(sha)
}

#[cfg(unix)]
fn readable(path: &Path, folder: bool) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(if folder { 0o755 } else { 0o644 }));
}

#[cfg(not(unix))]
fn readable(_: &Path, _: bool) {}

async fn download(http: &reqwest::Client, url: &str, dest: &Path, sha: &str, size: u64) -> Result<(), String> {
    let mut response = http
        .get(url)
        .header(reqwest::header::USER_AGENT, "monolab-relay")
        .timeout(std::time::Duration::from_secs(600))
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    if response.content_length().is_some_and(|length| length != size) {
        return Err(format!("{url}: size differs from the list"));
    }
    let mut part_name = dest.as_os_str().to_owned();
    part_name.push(".part");
    let part = PathBuf::from(part_name);
    let mut file = fs::File::create(&part).map_err(|error| error.to_string())?;
    let mut hasher = Sha256::new();
    let mut got: u64 = 0;
    let result = async {
        while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
            got += chunk.len() as u64;
            if got > size {
                return Err(format!("{url}: bigger than the list says"));
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|error| error.to_string())?;
        }
        if got != size {
            return Err(format!("{url}: size differs from the list"));
        }
        if hex(&hasher.finalize()) != sha {
            return Err(format!("{url}: sha256 differs from the list"));
        }
        file.sync_all().map_err(|error| error.to_string())
    }
    .await;
    drop(file);
    if let Err(error) = result {
        let _ = fs::remove_file(&part);
        return Err(error);
    }
    readable(&part, false);
    fs::rename(&part, dest).map_err(|error| error.to_string())
}

fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    let part = dir.join(format!("{name}.part"));
    fs::write(&part, bytes).map_err(|error| error.to_string())?;
    readable(&part, false);
    fs::rename(&part, dir.join(name)).map_err(|error| error.to_string())
}

fn is_release_folder(name: &str) -> bool {
    let rest = name.strip_prefix("addon-").or_else(|| name.strip_prefix("fork-"));
    rest.is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
}

pub fn prune(dir: &Path, keep: &[String]) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_release_folder(&name) && !keep.contains(&name) && entry.path().is_dir() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

pub async fn sync(http: &reqwest::Client, dir: &Path, list: &str, sig: &str) -> Result<usize, String> {
    if sig.is_empty() || sig.len() > SIG_MOST {
        return Err("the list signature is missing".into());
    }
    let wanted = wanted(list);
    if wanted.is_empty() {
        return Err("the list names no files".into());
    }
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    readable(dir, true);
    let mut fetched = 0;
    let mut folders: BTreeMap<String, PathBuf> = BTreeMap::new();
    for one in &wanted {
        let folder = dir.join(&one.folder);
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        readable(&folder, true);
        for (name, sha, size) in &one.files {
            let dest = folder.join(name);
            if have(&dest, sha, *size) {
                continue;
            }
            download(http, &format!("{}{name}", one.base), &dest, sha, *size).await?;
            fetched += 1;
        }
        folders.insert(one.folder.clone(), folder);
    }
    write_atomic(dir, "updates.json.sig", sig.as_bytes())?;
    write_atomic(dir, "updates.json", list.as_bytes())?;
    prune(dir, &folders.into_keys().collect::<Vec<_>>());
    Ok(fetched)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn lists_are_read() {
        let list = format!(
            r#"{{"schema":1,
            "addon":{{"version":43,"base":"https://github.com/x/releases/download/addon-43/","files":{{"Monolab-43.jar":{{"sha256":"{SHA}","size":10}}}}}},
            "fork":{{"build":2,"base":"https://github.com/y/releases/download/fork-2/","files":{{"windows-x86_64":{{"name":"pumpkin-windows-x86_64.exe","sha256":"{SHA}","size":20}}}}}}}}"#
        );
        let got = wanted(&list);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].folder, "addon-43");
        assert_eq!(got[0].files, vec![("Monolab-43.jar".to_string(), SHA.to_string(), 10)]);
        assert_eq!(got[1].folder, "fork-2");
        assert_eq!(got[1].files[0].0, "pumpkin-windows-x86_64.exe");
    }

    #[test]
    fn bad_lists_name_nothing() {
        assert!(wanted("<html>not found</html>").is_empty());
        assert!(wanted(r#"{"schema":2,"addon":{}}"#).is_empty());
        let escape = format!(r#"{{"schema":1,"addon":{{"version":1,"base":"https://a/","files":{{"../x.jar":{{"sha256":"{SHA}","size":1}}}}}}}}"#);
        assert!(wanted(&escape).is_empty());
        let plain = format!(r#"{{"schema":1,"addon":{{"version":1,"base":"http://a/","files":{{"a.jar":{{"sha256":"{SHA}","size":1}}}}}}}}"#);
        assert!(wanted(&plain).is_empty());
        let short = r#"{"schema":1,"addon":{"version":1,"base":"https://a/","files":{"a.jar":{"sha256":"abc","size":1}}}}"#;
        assert!(wanted(short).is_empty());
    }

    #[test]
    fn old_folders_are_pruned() {
        let dir = std::env::temp_dir().join(format!("mirror-prune-{}", std::process::id()));
        for name in ["addon-42", "addon-43", "fork-1", "fork-2", "keep-me"] {
            fs::create_dir_all(dir.join(name)).unwrap();
        }
        fs::write(dir.join("updates.json"), "{}").unwrap();
        prune(&dir, &["addon-43".to_string(), "fork-2".to_string()]);
        let mut left: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|one| one.file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(left, vec!["addon-43", "fork-2", "keep-me", "updates.json"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn files_are_checked_by_hash() {
        let dir = std::env::temp_dir().join(format!("mirror-have-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.jar");
        fs::write(&path, b"hello").unwrap();
        let sha = hex(&Sha256::digest(b"hello"));
        assert!(have(&path, &sha, 5));
        assert!(!have(&path, &sha, 6));
        assert!(!have(&path, SHA, 5));
        assert!(!have(&dir.join("missing.jar"), &sha, 5));
        fs::remove_dir_all(&dir).unwrap();
    }
}
