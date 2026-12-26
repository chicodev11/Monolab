use crate::*;

pub(crate) fn market_record_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("market");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join(format!("{id}.json")))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn market_installed(app: AppHandle, id: String) -> Result<Vec<MarketInstall>, String> {
    let mut all: Vec<MarketInstall> = addons::market::read_installed(&market_record_path(&app, &id)?)
        .into_iter()
        .map(|(file_name, one)| MarketInstall { file_name, project_id: addons::market::project_id(one.plugin), version: one.version })
        .collect();
    all.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(all)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_market_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    project: String,
) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("Pumpkin Market plugins only run on Pumpkin servers.".into());
    }
    if instance.version == addons::forks::PUMPKIN_FORK {
        return Err("Servers on the PumpkinMC fork don't use Pumpkin Market.".into());
    }
    let plugin = addons::market::plugin_of(&project).ok_or("This isn't a Pumpkin Market plugin.")?;
    if is_far(&instance) && is_running(&state, &id) {
        return Err("Can't add files over SSH while the server is running. Please stop it first.".into());
    }
    let (about, version, bytes) = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(60)).build().map_err(|error| error.to_string())?;
        let about = addons::market::detail(&client, plugin)?;
        if !addons::market::is_free(&about) {
            return Err("This plugin isn't free, so it can only be bought on its page.".to_string());
        }
        let version = addons::market::latest_version(&client, plugin)?;
        let bytes = client
            .get(addons::market::download_url(plugin))
            .send()
            .and_then(reqwest::blocking::Response::error_for_status)
            .and_then(reqwest::blocking::Response::bytes)
            .map_err(|error| format!("Could not download the plugin: {error}"))?;
        Ok((about, version, bytes.to_vec()))
    })
    .await
    .map_err(|error| error.to_string())??;
    let title = addons::market::text(&about, "name");
    let name = addons::market::file_name(&title);
    let staged = app.path().app_cache_dir().map_err(|error| error.to_string())?.join(format!("market-{plugin}.wasm"));
    if let Some(dir) = staged.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    fs::write(&staged, &bytes).map_err(|error| format!("Could not save the download: {error}"))?;
    let wasm = addons::market::is_wasm(&staged);
    let _ = fs::remove_file(&staged);
    if !wasm {
        return Err("The download isn't a Pumpkin plugin (.wasm) file.".into());
    }
    if is_far(&instance) {
        far_upload(&app, &instance, &format!("plugins/{name}"), &bytes, &name).await?;
    } else {
        let dir = Path::new(&instance.path).join("plugins");
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        fs::write(dir.join(&name), &bytes).map_err(|error| format!("Could not save {name}: {error}"))?;
    }
    let record = market_record_path(&app, &id)?;
    let mut all = addons::market::read_installed(&record);
    all.retain(|_, one| one.plugin != plugin);
    all.insert(
        name.clone(),
        addons::market::Installed { plugin, version: version.clone(), title: title.clone(), icon: addons::market::icon_of(&about) },
    );
    addons::market::write_installed(&record, &all)?;
    record_audit(&app, &id, "Mods & plugins", "Install from Pumpkin Market", &format!("{title} {version}"));
    Ok(name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn market_project_detail(project: String) -> Result<ProjectDetail, String> {
    let plugin = addons::market::plugin_of(&project).ok_or("This isn't a Pumpkin Market plugin.")?;
    let about = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(30)).build().map_err(|error| error.to_string())?;
        addons::market::detail(&client, plugin)
    })
    .await
    .map_err(|error| error.to_string())??;
    let gallery = about
        .get("screenshots")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|one| one.as_str().or_else(|| ["url", "path"].iter().find_map(|key| one.get(*key).and_then(serde_json::Value::as_str))))
        .filter(|url| url.starts_with("https://"))
        .map(|url| GalleryItem { url: url.to_string(), title: None, description: None, featured: false })
        .collect();
    Ok(ProjectDetail {
        project_id: project,
        title: addons::market::title_of(&about),
        description: addons::market::short_of(&about),
        body_html: app::markdown::render(&addons::market::body_of(&about)),
        icon_url: addons::market::icon_of(&about),
        gallery,
        categories: Some(addons::market::text(&about, "category")).filter(|one| !one.is_empty()).into_iter().collect(),
        loaders: vec!["pumpkin".into()],
        game_versions: Vec::new(),
        downloads: about.get("downloads").and_then(serde_json::Value::as_u64).unwrap_or(0),
        followers: 0,
        published: addons::market::text(&about, "created_at"),
        updated: addons::market::text(&about, "updated_at"),
        license: None,
        source_url: addons::market::source_of(&about),
        issues_url: None,
        wiki_url: None,
        discord_url: None,
        page_url: addons::market::page_url(plugin),
        team: Some(addons::market::text(&about, "dev_name")).filter(|one| !one.is_empty()).into_iter().collect(),
        client_side: String::new(),
        server_side: String::new(),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn market_updates(app: AppHandle, id: String) -> Result<Vec<MarketUpdate>, String> {
    if instance_by_id(&app, &id)?.version == addons::forks::PUMPKIN_FORK {
        return Ok(Vec::new());
    }
    let installed = addons::market::read_installed(&market_record_path(&app, &id)?);
    if installed.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
        let mut found: Vec<MarketUpdate> = installed
            .into_iter()
            .filter_map(|(file_name, one)| {
                let latest = addons::market::latest_version(&client, one.plugin).ok()?;
                addons::market::needs_update(&one.version, &latest).then(|| MarketUpdate {
                    file_name,
                    project_id: addons::market::project_id(one.plugin),
                    title: one.title,
                    version: one.version,
                    latest,
                })
            })
            .collect();
        found.sort_by_key(|one| one.title.to_lowercase());
        Ok(found)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn addon_compatibility(file_name: &str, kind: &str, client_only: bool) -> String {
    if kind == "plugin" {
        return String::new();
    }
    let lowered = file_name.to_lowercase();
    let known_client_only = ["optifine", "sodium", "iris", "xaero", "journeymap", "minimap", "litematica", "replaymod", "entityculling"];
    if known_client_only.iter().any(|needle| lowered.contains(needle)) {
        return "May be client only".into();
    }
    if client_only {
        return "Client only".into();
    }
    String::new()
}

pub(crate) fn modrinth_loader(instance: &ServerInstance, _project_type: &str) -> Result<(&'static str, &'static str), String> {
    match instance.core.as_str() {
        "Quilt" => Ok(("mods", "quilt")),
        _ => instance_loader(instance),
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn modrinth_project_detail(project_id: String) -> Result<ProjectDetail, String> {
    off_runtime(move || {
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.to_string())?;
        let project: serde_json::Value = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}"))
            .send()
            .map_err(|error| format!("Could not fetch the project details: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let text = |key: &str| project.get(key).and_then(|value| value.as_str()).map(str::to_owned);
        let list = |key: &str| -> Vec<String> {
            project
                .get(key)
                .and_then(|value| value.as_array())
                .into_iter()
                .flatten()
                .filter_map(|one| one.as_str().map(str::to_owned))
                .collect()
        };
        let count = |key: &str| project.get(key).and_then(serde_json::Value::as_u64).unwrap_or(0);
        let slug = text("slug").unwrap_or_else(|| project_id.clone());
        let kind = text("project_type").unwrap_or_else(|| "mod".into());
        let team = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}/members"))
            .send()
            .ok()
            .and_then(|response| response.error_for_status().ok())
            .and_then(|response| response.json::<serde_json::Value>().ok())
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|member| member.pointer("/user/username").and_then(|value| value.as_str()).map(str::to_owned))
            .collect();
        Ok(ProjectDetail {
            title: text("title").unwrap_or_else(|| "Unnamed".into()),
            description: text("description").unwrap_or_default(),
            body_html: app::markdown::render(&text("body").unwrap_or_default()),
            icon_url: text("icon_url").filter(|value| !value.is_empty()),
            gallery: project
                .get("gallery")
                .and_then(|value| value.as_array())
                .into_iter()
                .flatten()
                .filter_map(|item| {
                    Some(GalleryItem {
                        url: item.get("url")?.as_str()?.to_string(),
                        title: item.get("title").and_then(|value| value.as_str()).map(str::to_owned),
                        description: item.get("description").and_then(|value| value.as_str()).map(str::to_owned),
                        featured: item.get("featured").and_then(|value| value.as_bool()).unwrap_or(false),
                    })
                })
                .collect(),
            categories: list("categories"),
            loaders: list("loaders"),
            game_versions: list("game_versions"),
            downloads: count("downloads"),
            followers: count("followers"),
            published: text("published").unwrap_or_default(),
            updated: text("updated").unwrap_or_default(),
            license: project.pointer("/license/id").and_then(|value| value.as_str()).map(str::to_owned),
            source_url: text("source_url"),
            issues_url: text("issues_url"),
            client_side: text("client_side").unwrap_or_default(),
            server_side: text("server_side").unwrap_or_default(),
            wiki_url: text("wiki_url"),
            discord_url: text("discord_url"),
            page_url: format!("https://modrinth.com/{kind}/{slug}"),
            team,
            project_id,
        })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_addon_versions(
    app: AppHandle,
    id: String,
    project_id: String,
    project_type: String,
) -> Result<Vec<AddonVersion>, String> {
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = modrinth_loader(&instance, &project_type)?;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.to_string())?;
        let releases: serde_json::Value = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}/version"))
            .send()
            .map_err(|error| format!("Could not fetch the version list: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let list = |item: &serde_json::Value, key: &str| -> Vec<String> {
            item.get(key)
                .and_then(|value| value.as_array())
                .map(|items| items.iter().filter_map(|one| one.as_str()).map(str::to_owned).collect())
                .unwrap_or_default()
        };
        Ok(releases
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let game_versions = list(item, "game_versions");
                let loaders = list(item, "loaders");
                Some(AddonVersion {
                    id: item.get("id")?.as_str()?.to_string(),
                    name: item.get("version_number").and_then(|value| value.as_str()).unwrap_or("Unnamed").to_string(),
                    channel: item.get("version_type").and_then(|value| value.as_str()).unwrap_or("release").to_string(),
                    fits: game_versions.iter().any(|one| one == &instance.version) && loaders.iter().any(|one| one == loader),
                    changelog: item
                        .get("changelog")
                        .and_then(|value| value.as_str())
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_owned),
                    changelog_html: item
                        .get("changelog")
                        .and_then(|value| value.as_str())
                        .map(app::markdown::render)
                        .filter(|value| !value.is_empty()),
                    published: item.get("date_published").and_then(|value| value.as_str()).unwrap_or_default().to_string(),
                    downloads: item.get("downloads").and_then(serde_json::Value::as_u64).unwrap_or(0),
                    game_versions,
                    loaders,
                })
            })
            .collect())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn install_modrinth(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    project_id: String,
    project_type: String,
    version_id: Option<String>,
) -> Result<(), String> {
    off_runtime(|| {
        let running = is_running(&state, &id);
        let instance = instance_by_id(&app, &id)?;
        let (folder_name, loader) = modrinth_loader(&instance, &project_type)?;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| error.to_string())?;
        let url = format!("https://api.modrinth.com/v2/project/{project_id}/version");
        let releases: serde_json::Value = client
            .get(url)
            .send()
            .map_err(|error| format!("Could not fetch Modrinth download info: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let picked = version_id.as_deref().unwrap_or_default();
        let release = releases
            .as_array()
            .and_then(|items| {
                if !picked.is_empty() {
                    return items.iter().find(|item| item.get("id").and_then(|v| v.as_str()) == Some(picked));
                }
                items.iter().find(|item| {
                    item.get("game_versions")
                        .and_then(|value| value.as_array())
                        .is_some_and(|versions| versions.iter().any(|version| version.as_str() == Some(&instance.version)))
                        && item
                            .get("loaders")
                            .and_then(|value| value.as_array())
                            .is_some_and(|loaders| loaders.iter().any(|item| item.as_str() == Some(loader)))
                })
            })
            .ok_or(if picked.is_empty() {
                "No Modrinth file matches this server's version and core."
            } else {
                "The chosen version was not found."
            })?;
        let file = release
            .get("files")
            .and_then(|value| value.as_array())
            .and_then(|files| {
                files.iter().find(|file| file.get("primary").and_then(|value| value.as_bool()).unwrap_or(false)).or_else(|| files.first())
            })
            .ok_or("No Modrinth release file was found.")?;
        let file_url = file.get("url").and_then(|value| value.as_str()).ok_or("The Modrinth file URL is malformed.")?;
        let file_name = file
            .get("filename")
            .and_then(|value| value.as_str())
            .and_then(|value| Path::new(value).file_name())
            .and_then(|value| value.to_str())
            .ok_or("The Modrinth file name is malformed.")?;
        let checksum = file.pointer("/hashes/sha512").and_then(|value| value.as_str()).ok_or("The Modrinth file has no SHA‑512.")?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            if tauri::async_runtime::block_on(api.exists(&target, &format!("{folder_name}/{file_name}")))?.is_some() {
                return Err(format!("{file_name} already exists. Delete it first or use Change version."));
            }
            let staging = std::env::temp_dir().join(format!("monolab-{file_name}"));
            download_file_watched(&client, file_url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, &project_id, file_name, received, total);
            })?;
            if let Err(error) = verify_sha512(&staging, checksum) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            let bytes = fs::read(&staging).map_err(|error| error.to_string())?;
            let _ = fs::remove_file(&staging);
            tell_upload(&app, file_name, "uploading", 0, bytes.len() as u64);
            let sent = tauri::async_runtime::block_on(api.upload(&target, folder_name, file_name, bytes));
            tell_upload(&app, file_name, "done", 0, 0);
            sent?;
            let title = client
                .get(format!("https://api.modrinth.com/v2/project/{project_id}"))
                .send()
                .ok()
                .and_then(|answer| answer.json::<serde_json::Value>().ok())
                .and_then(|one| one.get("title").and_then(|title| title.as_str()).map(str::to_string))
                .unwrap_or_else(|| file_name.trim_end_matches(".jar").to_string());
            let record = remote::panel::MarketInstall {
                kind: if folder_name == "plugins" { "plugin".into() } else { "mod".into() },
                source: "modrinth".into(),
                project_id: project_id.clone(),
                project_title: Some(title),
                version_id: release.get("id").and_then(|one| one.as_str()).map(str::to_string),
                version_name: release.get("version_number").and_then(|one| one.as_str()).map(str::to_string),
                filename: Some(file_name.to_string()),
            };
            if let Err(error) = tauri::async_runtime::block_on(api.market_record(&target.ident, &record)) {
                eprintln!("[panel] Could not record the marketplace entry: {error}");
            }
            record_audit(&app, &id, "Mod", "Modrinth install (panel)", &format!("Installed {file_name}."));
            return Ok(());
        }
        if !instance.remote_host.is_empty() {
            if running {
                return Err("Can't install over SSH while the server is running. Please stop it first.".into());
            }
            let staging = std::env::temp_dir().join(format!("monolab-{file_name}"));
            download_file_watched(&client, file_url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, &project_id, file_name, received, total);
            })?;
            if let Err(error) = verify_sha512(&staging, checksum) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            let bytes = fs::read(&staging).map_err(|error| error.to_string())?;
            let _ = fs::remove_file(&staging);
            tauri::async_runtime::block_on(watched_upload(
                &app,
                &instance.remote_host,
                &instance.path,
                &format!("{folder_name}/{file_name}"),
                &bytes,
                file_name,
            ))?;
            record_audit(&app, &id, "Mod", "Modrinth install (SSH)", &format!("Installed {file_name}."));
            return Ok(());
        }
        let folder = Path::new(&instance.path).join(folder_name);
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let destination = folder.join(file_name);
        if running && destination.exists() {
            return Err(format!("{file_name} already exists. A running server may be using it — stop the server before replacing it."));
        }
        let staging = folder.join(format!(".{file_name}.download"));
        download_file_watched(&client, file_url, &staging, &mut |received, total| {
            tell_addon_download(&app, &id, &project_id, file_name, received, total);
        })?;
        if let Err(error) = verify_sha512(&staging, checksum) {
            let _ = fs::remove_file(&staging);
            return Err(error);
        }
        fs::rename(&staging, &destination).map_err(|error| format!("Could not install the Modrinth file: {error}"))?;
        record_audit(&app, &id, "Mod", "Modrinth install", &format!("Installed {file_name}."));
        Ok(())
    })
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_addon_catalog(
    app: AppHandle,
    id: String,
    query: String,
    page: Option<u32>,
    categories: Option<Vec<String>>,
    environment: Option<String>,
    versions: Option<Vec<String>>,
    loader: Option<String>,
    excluded: Option<Vec<String>>,
) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let query = query.trim();
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let categories = categories.unwrap_or_default();
        let environment = environment.unwrap_or_default();
        let instance = instance_by_id(&app, &id)?;
        if addons::pumpkin::is_pumpkin(&instance.core) && instance.version == addons::forks::PUMPKIN_FORK {
            return Ok(CatalogPage { hits: Vec::new(), has_more: false, page });
        }
        if addons::pumpkin::is_pumpkin(&instance.core) {
            let client = crate::app::net::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
            let hits = addons::market::search(&client, query, page, categories.first().map_or("", String::as_str))?;
            let has_more = hits.len() as u32 >= addons::market::PAGE;
            return Ok(CatalogPage { hits, has_more, page });
        }
        let versions = versions.unwrap_or_else(|| vec![instance.version.clone()]);
        let hits = search_modrinth_page(
            query,
            page,
            per_page,
            &categories,
            &environment,
            &instance,
            &versions,
            loader.as_deref().unwrap_or_default(),
            &excluded.unwrap_or_default(),
        )?;
        let has_more = hits.len() as u32 >= per_page;
        Ok(CatalogPage { hits, has_more, page })
    })
}

pub(crate) fn is_hybrid(core: &str) -> bool {
    matches!(core, "Mohist" | "Arclight" | "Magma" | "Banner" | "Ketting" | "CatServer" | "Cardboard")
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn search_modrinth_page(
    query: &str,
    page: u32,
    per_page: u32,
    categories: &[String],
    environment: &str,
    instance: &ServerInstance,
    versions: &[String],
    loader: &str,
    excluded: &[String],
) -> Result<Vec<addons::catalog::CatalogHit>, String> {
    let client = crate::app::net::builder()
        .user_agent("Monolab/0.1.0 (local Windows desktop app)")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error.to_string())?;
    let mut facets: Vec<Vec<String>> = Vec::new();
    let kind = if matches!(instance.core.as_str(), "Paper" | "Purpur" | "Folia" | "Leaf" | "Spigot" | "Bukkit") { "plugin" } else { "mod" };
    if is_hybrid(&instance.core) {
        facets.push(vec!["project_type:mod".to_string(), "project_type:plugin".to_string()]);
    } else {
        facets.push(vec![format!("project_type:{kind}")]);
    }
    let picked = loader.trim();
    if picked == "all" {
    } else if !picked.is_empty() {
        facets.push(vec![format!("categories:{picked}")]);
    } else if let Ok((_, found)) = modrinth_loader(instance, kind) {
        facets.push(vec![format!("categories:{found}")]);
    }
    let versions: Vec<&String> = versions.iter().filter(|one| looks_like_version(one)).collect();
    if !versions.is_empty() {
        facets.push(versions.iter().map(|one| format!("versions:{one}")).collect());
    }
    if !environment.is_empty() {
        facets.push(vec![format!("{environment}_side:required"), format!("{environment}_side:optional")]);
    }
    if !categories.is_empty() {
        facets.push(categories.iter().map(|item| format!("categories:{item}")).collect());
    }
    facets.extend(excluded.iter().map(|item| vec![format!("categories!={item}")]));
    let facets = serde_json::to_string(&facets).map_err(|error| error.to_string())?;
    let offset = (page * per_page).to_string();
    let limit = per_page.to_string();
    let response: serde_json::Value = client
        .get("https://api.modrinth.com/v2/search")
        .query(&[
            ("query", query),
            ("limit", limit.as_str()),
            ("offset", offset.as_str()),
            ("facets", facets.as_str()),
            ("index", "downloads"),
        ])
        .send()
        .map_err(|error| format!("Modrinth search failed: {error}"))?
        .error_for_status()
        .map_err(|error| error.to_string())?
        .json()
        .map_err(|error| error.to_string())?;
    Ok(response
        .get("hits")
        .and_then(|value| value.as_array())
        .into_iter()
        .flatten()
        .filter_map(|hit| {
            let project_id: String = hit.get("project_id")?.as_str()?.into();
            Some(addons::catalog::CatalogHit {
                page_url: format!("https://modrinth.com/project/{project_id}"),
                source: "Modrinth".into(),
                project_id,
                title: hit.get("title")?.as_str()?.into(),
                description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                project_type: hit.get("project_type").and_then(|value| value.as_str()).unwrap_or("mod").into(),
                installable: true,
                icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_owned),
                author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                follows: hit.get("follows").and_then(|value| value.as_u64()),
                updated_at: hit
                    .get("date_modified")
                    .and_then(|value| value.as_str())
                    .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                    .map(|value| value.timestamp()),
                loaders: hit
                    .get("categories")
                    .and_then(|value| value.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|value| value.as_str())
                    .filter(|name| addons::catalog::is_loader(name))
                    .map(str::to_owned)
                    .collect(),
                versions: hit
                    .get("versions")
                    .and_then(|value| value.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|value| value.as_str().map(str::to_owned))
                    .collect(),
            })
        })
        .collect())
}
