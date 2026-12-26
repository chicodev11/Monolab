use crate::*;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowseEntry {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) is_dir: bool,
    pub(crate) size_bytes: u64,
    pub(crate) editable: bool,
    pub(crate) modified_at: u64,
    pub(crate) item_count: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowsePage {
    pub(crate) entries: Vec<BrowseEntry>,
    pub(crate) total: u64,
    pub(crate) offset: u64,
}

pub(crate) const BROWSE_PAGE: usize = 500;

pub(crate) fn browse_dir(root: &Path, target: &Path, offset: Option<u32>, limit: Option<u32>) -> Result<BrowsePage, String> {
    if !target.is_dir() {
        return Err("Not a folder.".into());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(target).map_err(|error| error.to_string())? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with(".monolab-") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        entries.push(BrowseEntry {
            name: name.to_string(),
            path: relative,
            is_dir: meta.is_dir(),
            size_bytes: if meta.is_dir() { 0 } else { meta.len() },
            editable: !meta.is_dir() && editable_file(&path),
            modified_at: meta.modified().ok().and_then(|when| when.duration_since(UNIX_EPOCH).ok()).map(|gap| gap.as_secs()).unwrap_or(0),
            item_count: 0,
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let total = entries.len() as u64;
    let offset = (offset.unwrap_or(0) as usize).min(entries.len());
    let limit = (limit.unwrap_or(BROWSE_PAGE as u32) as usize).clamp(1, BROWSE_PAGE);
    let mut page: Vec<BrowseEntry> = entries.into_iter().skip(offset).take(limit).collect();
    for entry in page.iter_mut().filter(|entry| entry.is_dir) {
        entry.item_count = fs::read_dir(root.join(&entry.path)).map(|list| list.count() as u64).unwrap_or(0);
    }
    Ok(BrowsePage { entries: page, total, offset: offset as u64 })
}

#[cfg(test)]
mod browse_tests {
    #[test]
    fn pages_a_big_folder_and_counts_only_what_it_sends() {
        let dir = std::env::temp_dir().join(format!("se-browse-{}", super::unix_now()));
        std::fs::create_dir_all(dir.join("region")).unwrap();
        std::fs::write(dir.join("region/r.0.0.mca"), b"x").unwrap();
        std::fs::write(dir.join("region/r.0.1.mca"), b"x").unwrap();
        std::fs::create_dir_all(dir.join(".monolab-pending")).unwrap();
        for n in 0..1203 {
            std::fs::write(dir.join(format!("f{n:04}.txt")), b"x").unwrap();
        }
        let first = super::browse_dir(&dir, &dir, None, None).unwrap();
        assert_eq!(first.total, 1204, "one folder + 1203 files, without the hidden folder");
        assert_eq!(first.offset, 0);
        assert_eq!(first.entries.len(), super::BROWSE_PAGE);
        assert!(first.entries[0].is_dir && first.entries[0].name == "region");
        assert_eq!(first.entries[0].item_count, 2);
        assert_eq!(first.entries[1].name, "f0000.txt");
        let last = super::browse_dir(&dir, &dir, Some(1000), None).unwrap();
        assert_eq!(last.entries.len(), 204);
        assert_eq!(last.entries[0].name, "f0999.txt");
        let past = super::browse_dir(&dir, &dir, Some(9999), Some(10)).unwrap();
        assert!(past.entries.is_empty());
        assert_eq!(past.total, 1204);
        assert!(super::browse_dir(&dir, &dir.join("f0000.txt"), None, None).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
