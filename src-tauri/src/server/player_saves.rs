use crate::*;

const NO_FILE: &str = "No saved data. The server creates the file after a player joins and leaves once.";
const LARGEST_PLAYER: u64 = 8 * 1024 * 1024;
const MOST_KEPT: usize = 50;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSave {
    pub source: String,
    pub file_name: String,
    pub at: u64,
    pub note: String,
    pub empty: bool,
}

fn checked_uuid(uuid: &str) -> Result<String, String> {
    let uuid = uuid.trim().to_ascii_lowercase();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    Ok(uuid)
}

fn places(level: &str, uuid: &str) -> [String; 2] {
    [format!("{level}/players/data/{uuid}.dat"), format!("{level}/playerdata/{uuid}.dat")]
}

fn kept_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(restore_dir(app, id)?.join("players"))
}

fn kept_at(name: &str, uuid: &str) -> Option<u64> {
    let (at, rest) = name.split_once('-')?;
    (rest.strip_suffix(".dat")? == uuid).then_some(())?;
    at.parse().ok()
}

fn looks_empty(raw: Vec<u8>, uuid: &str) -> bool {
    world::nbt::read_player_bytes(raw, uuid).is_ok_and(|one| one.inventory.is_empty() && one.ender_items.is_empty())
}

fn kept_saves(dir: &Path, uuid: &str) -> Vec<PlayerSave> {
    let mut found: Vec<PlayerSave> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            Some(PlayerSave { source: "kept".into(), at: kept_at(&name, uuid)?, file_name: name, note: String::new(), empty: false })
        })
        .collect();
    found.sort_by_key(|one| std::cmp::Reverse(one.at));
    found.truncate(MOST_KEPT);
    for one in &mut found {
        one.empty = fs::read(dir.join(&one.file_name)).is_ok_and(|raw| looks_empty(raw, uuid));
    }
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_player_saves(app: AppHandle, id: String, uuid: String) -> Result<Vec<PlayerSave>, String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = checked_uuid(&uuid)?;
    let mut saves = kept_saves(&kept_dir(&app, &id)?, &uuid);
    if !instance.panel_host.is_empty() {
        return Ok(saves);
    }
    if is_far(&instance) {
        saves.extend(remote::backups(&app, &instance.remote_host, &instance.path).await.into_iter().map(|one| PlayerSave {
            source: "backup".into(),
            at: one.modified_at,
            file_name: one.name,
            note: "SSH".into(),
            empty: false,
        }));
    } else {
        let vault = backup_folder(&app, &instance)?;
        let inside = places(&level_name_of(&instance), &uuid);
        saves.extend(off_runtime(|| {
            backups::list(&vault)
                .into_iter()
                .filter_map(|one| {
                    let raw = backups::entry_bytes(&vault, &one.file_name, &inside, LARGEST_PLAYER).ok()??;
                    Some(PlayerSave {
                        source: "backup".into(),
                        at: one.created_at,
                        file_name: one.file_name,
                        note: one.note,
                        empty: looks_empty(raw, &uuid),
                    })
                })
                .collect::<Vec<_>>()
        }));
    }
    saves.sort_by_key(|one| std::cmp::Reverse(one.at));
    Ok(saves)
}

async fn save_bytes(app: &AppHandle, instance: &ServerInstance, uuid: &str, source: &str, file_name: &str) -> Result<Vec<u8>, String> {
    if source == "kept" {
        if kept_at(file_name, uuid).is_none() {
            return Err("That saved copy was not found.".into());
        }
        return fs::read(kept_dir(app, &instance.id)?.join(file_name)).map_err(|_| "That saved copy was not found.".into());
    }
    if !instance.panel_host.is_empty() {
        return Err("Panel backups can only be restored whole.".into());
    }
    if is_far(instance) {
        let inside = places(&far_level_name(app, instance).await, uuid);
        return remote::backup_entry_bytes(app, &instance.remote_host, &instance.path, file_name, &inside)
            .await?
            .ok_or_else(|| "This player isn't in that backup.".into());
    }
    let vault = backup_folder(app, instance)?;
    let inside = places(&level_name_of(instance), uuid);
    off_runtime(|| backups::entry_bytes(&vault, file_name, &inside, LARGEST_PLAYER))?
        .ok_or_else(|| "This player isn't in that backup.".into())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_player_save(
    app: AppHandle,
    id: String,
    uuid: String,
    source: String,
    file_name: String,
) -> Result<world::nbt::PlayerSnapshot, String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = checked_uuid(&uuid)?;
    world::nbt::read_player_bytes(save_bytes(&app, &instance, &uuid, &source, &file_name).await?, &uuid)
}

pub(crate) async fn change_player_file(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    uuid: &str,
    change: impl FnOnce(Vec<u8>) -> Result<Vec<u8>, String> + Send,
) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        return Err("Editing items isn't available for panel servers yet.".into());
    }
    let dir = kept_dir(app, &instance.id)?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let mut at = unix_now();
    while dir.join(format!("{at}-{uuid}.dat")).exists() {
        at += 1;
    }
    let kept = dir.join(format!("{at}-{uuid}.dat"));
    if is_far(instance) {
        ensure_remote_stopped(app, state, instance).await?;
        let mut found = None;
        for relative in places(&far_level_name(app, instance).await, uuid) {
            if let Ok(raw) = far_read_bytes(app, instance, &relative, LARGEST_PLAYER).await {
                found = Some((relative, raw));
                break;
            }
        }
        let (relative, raw) = found.ok_or(NO_FILE)?;
        let changed = change(raw.clone())?;
        fs::write(&kept, &raw).map_err(|error| error.to_string())?;
        return far_upload(app, instance, &relative, &changed, &format!("{uuid}.dat")).await;
    }
    ensure_stopped(state, &instance.id)?;
    let path = player_file(Path::new(&instance.path), &level_name_of(instance), "data", &format!("{uuid}.dat")).ok_or(NO_FILE)?;
    let raw = fs::read(&path).map_err(|error| format!("Could not read the file: {error}"))?;
    let changed = change(raw.clone())?;
    fs::write(&kept, &raw).map_err(|error| error.to_string())?;
    let temp = path.with_extension("dat.monolab");
    fs::write(&temp, &changed).map_err(|error| format!("Could not save the file: {error}"))?;
    fs::rename(&temp, &path).map_err(|error| format!("Could not save the file: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restore_player_save(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    uuid: String,
    source: String,
    file_name: String,
    parts: world::nbt::PlayerParts,
) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = checked_uuid(&uuid)?;
    let then = save_bytes(&app, &instance, &uuid, &source, &file_name).await?;
    change_player_file(&app, &state, &instance, &uuid, |now| world::nbt::copy_player_parts(now, then, parts)).await?;
    record_audit(&app, &id, "Player", "Restore saved items", &format!("{uuid} from {file_name}"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID: &str = "069a79f4-44e9-4726-a5be-fca90e38aaf5";

    #[test]
    fn reads_the_time_only_from_this_players_copies() {
        assert_eq!(kept_at(&format!("1700000000-{UUID}.dat"), UUID), Some(1_700_000_000));
        assert_eq!(kept_at(&format!("1700000000-{UUID}.dat"), "853c80ef-3c37-49fd-aa49-938b674adae6"), None);
        assert_eq!(kept_at(&format!("../1-{UUID}.dat"), UUID), None);
        assert_eq!(kept_at(&format!("x-{UUID}.dat"), UUID), None);
    }

    #[test]
    fn refuses_ids_that_are_not_uuids() {
        assert!(checked_uuid(UUID).is_ok());
        assert!(checked_uuid("../../../../server.properties/aaaaaaaaaa").is_err());
    }
}
