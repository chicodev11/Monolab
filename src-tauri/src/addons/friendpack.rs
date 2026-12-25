use crate::*;
use base64::Engine;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FriendInvite {
    pub link: String,
    pub mods: usize,
    pub by_hand: Vec<String>,
    pub digest: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Known {
    pub version: String,
    pub project: String,
    pub client_side: String,
}

pub fn pack_loader(core: &str) -> Option<&'static str> {
    match core {
        "Fabric" => Some("fabric-loader"),
        "Quilt" => Some("quilt-loader"),
        "NeoForge" => Some("neoforge"),
        "Forge" => Some("forge"),
        _ => None,
    }
}

fn newest_folder(at: &Path) -> Option<String> {
    let mut names: Vec<String> = fs::read_dir(at)
        .ok()?
        .flatten()
        .filter(|one| one.path().is_dir())
        .map(|one| one.file_name().to_string_lossy().to_string())
        .collect();
    names.sort_by_key(|one| version_key(one));
    names.pop()
}

pub fn bare_version(core: &str, game: &str, text: &str) -> String {
    let text = text.trim();
    if core == "Forge" {
        return text.strip_prefix(&format!("{game}-")).unwrap_or(text).to_string();
    }
    text.to_string()
}

pub fn loader_version(instance: &ServerInstance) -> Option<String> {
    pack_loader(&instance.core)?;
    let libraries = Path::new(&instance.path).join("libraries/net");
    let clean = |text: &str| Some(bare_version(&instance.core, &instance.version, text)).filter(|one| !one.is_empty());
    if instance.remote_host.is_empty() && instance.panel_host.is_empty() {
        let args = installed_args_file(Path::new(&instance.path))
            .and_then(|path| Path::new(&path).parent().and_then(|one| one.file_name()).map(|one| one.to_string_lossy().to_string()));
        let found = match instance.core.as_str() {
            "Fabric" => newest_folder(&libraries.join("fabricmc/fabric-loader")),
            _ => args,
        };
        if let Some(found) = found.as_deref().and_then(clean) {
            return Some(found);
        }
    }
    clean(&instance.core_build).or_else(|| {
        let builds = server::cores::list_core_builds(&instance.core, &instance.version).ok()?;
        builds.iter().find(|one| one.stable).or_else(|| builds.first()).and_then(|one| clean(&one.id))
    })
}

pub fn known_files(client: &reqwest::blocking::Client, hashes: &[String]) -> Result<HashMap<String, Known>, String> {
    if hashes.is_empty() {
        return Ok(HashMap::new());
    }
    let found: serde_json::Value = client
        .post("https://api.modrinth.com/v2/version_files")
        .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha512" }))
        .send()
        .and_then(|answer| answer.error_for_status())
        .and_then(|answer| answer.json())
        .map_err(|error| format!("Modrinth lookup failed: {error}"))?;
    let text = |value: &serde_json::Value, key: &str| value.get(key).and_then(|one| one.as_str()).unwrap_or_default().to_string();
    let mut out: HashMap<String, Known> = found
        .as_object()
        .into_iter()
        .flatten()
        .map(|(hash, one)| {
            (hash.clone(), Known { version: text(one, "id"), project: text(one, "project_id"), client_side: "unknown".into() })
        })
        .collect();
    let ids: HashSet<String> = out.values().map(|one| one.project.clone()).collect();
    let ids: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let cards = addons::fetch_project_cards(client, &ids).map_err(|error| format!("Modrinth lookup failed: {error}"))?;
    for one in out.values_mut() {
        if let Some(card) = cards.get(&one.project) {
            one.client_side = card.client_side.clone();
        }
    }
    Ok(out)
}

pub struct ModFile {
    pub name: String,
    pub sha512: String,
}

pub fn split_mods(files: &[ModFile], known: &HashMap<String, Known>) -> (Vec<String>, Vec<String>) {
    let mut versions = Vec::new();
    let mut by_hand = Vec::new();
    for file in files.iter().filter(|one| !server::events::is_our_addon(&one.name)) {
        match known.get(&file.sha512) {
            Some(one) if one.client_side == "unsupported" => {}
            Some(one) if !one.version.is_empty() => versions.push(one.version.clone()),
            _ => by_hand.push(file.name.clone()),
        }
    }
    versions.sort();
    versions.dedup();
    by_hand.sort();
    (versions, by_hand)
}

pub fn invite_link(instance: &ServerInstance, address: &str, loader: &str, versions: &[String], by_hand: &[String]) -> String {
    let mut data = serde_json::json!({ "a": address, "n": instance.name, "v": instance.version });
    if pack_loader(&instance.core).is_some() {
        data["l"] = instance.core.to_lowercase().into();
        data["lv"] = loader.into();
        data["p"] = versions.join(".").into();
        data["m"] = by_hand.iter().map(|one| serde_json::json!([one, ""])).collect::<Vec<_>>().into();
    }
    format!("https://mnlab.cc/join#{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(data.to_string()))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn friend_invite(app: AppHandle, id: String, address: String) -> Result<FriendInvite, String> {
    let instance = instance_by_id(&app, &id)?;
    let address = address.trim().to_string();
    if address.is_empty() || address.len() > 120 || address.chars().any(|one| one.is_whitespace() || one.is_control()) {
        return Err("There is no address to share yet.".into());
    }
    let modded = pack_loader(&instance.core).is_some();
    let files: Vec<ModFile> = if !modded {
        Vec::new()
    } else if !instance.remote_host.is_empty() {
        remote::addon_files(&app, &instance.remote_host, &instance.path, "mods")
            .await?
            .into_iter()
            .filter(|one| one.name.ends_with(".jar"))
            .map(|one| ModFile { name: one.name, sha512: one.hash })
            .collect()
    } else {
        only_local(&app, &id, "Friend invite")?;
        let path = instance.path.clone();
        off_runtime(move || {
            addons::scan(Path::new(&path))
                .into_iter()
                .filter(|one| one.enabled)
                .map(|one| ModFile { name: one.file_name, sha512: one.sha512 })
                .collect()
        })
    };
    off_runtime(move || {
        let hashes: Vec<String> = files.iter().map(|one| one.sha512.clone()).collect();
        let known = known_files(&addons::client()?, &hashes)?;
        let (versions, by_hand) = split_mods(&files, &known);
        let loader = if modded { loader_version(&instance).unwrap_or_default() } else { String::new() };
        let digest = studio::hash(&format!("{} {} {loader} {versions:?} {by_hand:?}", instance.core, instance.version));
        let link = invite_link(&instance, &address, &loader, &versions, &by_hand);
        Ok(FriendInvite { link, mods: versions.len(), by_hand, digest })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str) -> ModFile {
        ModFile { name: format!("{name}.jar"), sha512: name.into() }
    }

    fn known(version: &str, side: &str) -> Known {
        Known { version: version.into(), project: "p".into(), client_side: side.into() }
    }

    #[test]
    fn leaves_out_mods_only_the_server_needs() {
        let files = [file("sodium"), file("lithium"), file("mystery"), file("ledger")];
        let map = HashMap::from([
            ("sodium".to_string(), known("bbb", "required")),
            ("lithium".to_string(), known("aaa", "optional")),
            ("ledger".to_string(), known("ccc", "unsupported")),
        ]);
        let (versions, by_hand) = split_mods(&files, &map);
        assert_eq!(versions, ["aaa", "bbb"]);
        assert_eq!(by_hand, ["mystery.jar"]);
    }

    #[test]
    fn forge_builds_lose_the_game_version() {
        assert_eq!(bare_version("Forge", "1.20.1", "1.20.1-47.2.0"), "47.2.0");
        assert_eq!(bare_version("NeoForge", "1.21.1", "21.1.77"), "21.1.77");
        assert_eq!(pack_loader("Paper"), None);
    }
}
