use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn search_modpacks(query: String, page: Option<u32>) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|error| error.to_string())?;
        let facets = serde_json::to_string(&vec![vec!["project_type:modpack"]]).map_err(|error| error.to_string())?;
        let offset = (page * per_page).to_string();
        let limit = per_page.to_string();
        let response: serde_json::Value = client
            .get("https://api.modrinth.com/v2/search")
            .query(&[
                ("query", query.trim()),
                ("limit", limit.as_str()),
                ("offset", offset.as_str()),
                ("facets", facets.as_str()),
                ("index", "downloads"),
            ])
            .send()
            .map_err(|error| format!("Modpack search failed: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let hits: Vec<addons::catalog::CatalogHit> = response
            .get("hits")
            .and_then(|value| value.as_array())
            .into_iter()
            .flatten()
            .filter_map(|hit| {
                let project_id: String = hit.get("project_id")?.as_str()?.into();
                Some(addons::catalog::CatalogHit {
                    page_url: format!("https://modrinth.com/modpack/{project_id}"),
                    source: "Modrinth".into(),
                    project_id,
                    title: hit.get("title")?.as_str()?.into(),
                    description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                    project_type: "modpack".into(),
                    installable: true,
                    icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_string),
                    author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                    downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                    follows: hit.get("follows").and_then(|value| value.as_u64()),
                    updated_at: None,
                    loaders: Vec::new(),
                    versions: Vec::new(),
                })
            })
            .collect();
        Ok(CatalogPage { has_more: hits.len() as u32 >= per_page, hits, page })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn datapack_folder(app: AppHandle, id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if addons::pumpkin::is_pumpkin(&instance.core) || matches!(instance.core.as_str(), "Velocity" | "BungeeCord") {
        return Err("This kind of server has no worlds, so it has no datapacks.".into());
    }
    Ok(format!("{}/datapacks", level_name_any(&app, &instance).await))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn search_datapacks(app: AppHandle, id: String, query: String, page: Option<u32>) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let instance = instance_by_id(&app, &id)?;
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|error| error.to_string())?;
        let mut facets = vec![vec!["project_type:datapack".to_string()]];
        if looks_like_version(&instance.version) {
            facets.push(vec![format!("versions:{}", instance.version.trim())]);
        }
        let facets = serde_json::to_string(&facets).map_err(|error| error.to_string())?;
        let offset = (page * per_page).to_string();
        let limit = per_page.to_string();
        let response: serde_json::Value = client
            .get("https://api.modrinth.com/v2/search")
            .query(&[
                ("query", query.trim()),
                ("limit", limit.as_str()),
                ("offset", offset.as_str()),
                ("facets", facets.as_str()),
                ("index", "downloads"),
            ])
            .send()
            .map_err(|error| format!("Datapack search failed: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let hits: Vec<addons::catalog::CatalogHit> = response
            .get("hits")
            .and_then(|value| value.as_array())
            .into_iter()
            .flatten()
            .filter_map(|hit| {
                let project_id: String = hit.get("project_id")?.as_str()?.into();
                Some(addons::catalog::CatalogHit {
                    page_url: format!("https://modrinth.com/datapack/{project_id}"),
                    source: "Modrinth".into(),
                    project_id,
                    title: hit.get("title")?.as_str()?.into(),
                    description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                    project_type: "datapack".into(),
                    installable: true,
                    icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_string),
                    author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                    downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                    follows: hit.get("follows").and_then(|value| value.as_u64()),
                    updated_at: None,
                    loaders: Vec::new(),
                    versions: Vec::new(),
                })
            })
            .collect();
        Ok(CatalogPage { has_more: hits.len() as u32 >= per_page, hits, page })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_datapack(app: AppHandle, id: String, project_id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let folder = datapack_folder(app.clone(), id.clone()).await?;
    let version = instance.version.trim().to_string();
    let downloaded = {
        let (app, project_id) = (app.clone(), project_id.clone());
        tauri::async_runtime::spawn_blocking(move || {
            off_runtime(|| -> Result<(String, Vec<u8>), String> {
                let client = crate::app::net::builder()
                    .user_agent("Monolab/0.1.0 (local Windows desktop app)")
                    .timeout(Duration::from_secs(90))
                    .build()
                    .map_err(|error| error.to_string())?;
                let games = serde_json::to_string(&[version.as_str()]).map_err(|error| error.to_string())?;
                let releases: serde_json::Value = client
                    .get(format!("https://api.modrinth.com/v2/project/{project_id}/version"))
                    .query(&[("game_versions", games.as_str()), ("loaders", "[\"datapack\"]")])
                    .send()
                    .map_err(|error| format!("Could not fetch Modrinth download info: {error}"))?
                    .error_for_status()
                    .map_err(|error| error.to_string())?
                    .json()
                    .map_err(|error| error.to_string())?;
                let release = releases
                    .as_array()
                    .and_then(|items| items.first())
                    .ok_or_else(|| format!("No datapack file is made for Minecraft {version}."))?;
                let file = release
                    .get("files")
                    .and_then(|value| value.as_array())
                    .and_then(|files| {
                        files
                            .iter()
                            .find(|file| file.get("primary").and_then(|one| one.as_bool()).unwrap_or(false))
                            .or_else(|| files.first())
                    })
                    .ok_or("No Modrinth release file was found.")?;
                let url = file.get("url").and_then(|value| value.as_str()).ok_or("The Modrinth file URL is malformed.")?;
                let name = file
                    .get("filename")
                    .and_then(|value| value.as_str())
                    .and_then(|value| Path::new(value).file_name())
                    .and_then(|value| value.to_str())
                    .ok_or("The Modrinth file name is malformed.")?
                    .to_string();
                if !name.to_ascii_lowercase().ends_with(".zip") {
                    return Err(format!("{name} is not a datapack zip."));
                }
                let checksum =
                    file.pointer("/hashes/sha512").and_then(|value| value.as_str()).ok_or("The Modrinth file has no SHA‑512.")?;
                let staging = std::env::temp_dir().join(format!("monolab-datapack-{}", unix_now()));
                download_file_watched(&client, url, &staging, &mut |received, total| {
                    tell_addon_download(&app, "", &project_id, &name, received, total);
                })?;
                if let Err(error) = verify_sha512(&staging, checksum) {
                    let _ = fs::remove_file(&staging);
                    return Err(error);
                }
                let bytes = fs::read(&staging).map_err(|error| error.to_string());
                let _ = fs::remove_file(&staging);
                Ok((name, bytes?))
            })
        })
        .await
        .map_err(|error| error.to_string())??
    };
    let (name, bytes) = downloaded;
    let relative = format!("{folder}/{name}");
    if is_far(&instance) {
        far_upload(&app, &instance, &relative, &bytes, &name).await?;
    } else {
        let dir = Path::new(&instance.path).join(&folder);
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let target = dir.join(&name);
        if target.exists() {
            return Err(format!("{name} is already installed."));
        }
        fs::write(&target, &bytes).map_err(|error| format!("Could not save the datapack: {error}"))?;
    }
    record_audit(&app, &id, "Datapack", "Datapack install", &format!("Installed {name}."));
    Ok(name)
}
