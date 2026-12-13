use crate::*;

pub(crate) fn proposals_store(app: &AppHandle) -> Result<files::proposals::Proposals, String> {
    files::proposals::Proposals::open(&app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("proposals"))
}

pub(crate) fn proposals_of(app: &AppHandle, server: &str) -> Result<Vec<files::proposals::Proposal>, String> {
    Ok(proposals_store(app)?.list(server))
}

pub(crate) async fn file_hash_now(app: &AppHandle, instance: &ServerInstance, path: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let bytes = server_bytes(app, instance, path, 64 * 1024 * 1024).await.ok()?;
    Some(Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) async fn hashes_now(
    app: &AppHandle,
    instance: &ServerInstance,
    command: &str,
    body: &serde_json::Value,
) -> Vec<files::proposals::FileBefore> {
    let root = studio_root(instance);
    let mut out = Vec::new();
    for path in files::authorship::paths_of(command, body) {
        let path = files::authorship::with_studio_root(&path, root);
        out.push(files::proposals::FileBefore { hash: file_hash_now(app, instance, &path).await, path });
    }
    out
}

pub(crate) async fn propose(
    app: &AppHandle,
    server: &str,
    by: &str,
    command: &str,
    body: &serde_json::Value,
) -> Result<files::proposals::Proposal, String> {
    let instance = instance_by_id(app, server)?;
    let before = hashes_now(app, &instance, command, body).await;
    let upload = if command == "studio_asset_add_upload" {
        Some(PathBuf::from(remote_upload_path(app, body.get("upload").and_then(serde_json::Value::as_str).unwrap_or_default())?))
    } else {
        None
    };
    let mut kept = body.clone();
    if let Some(map) = kept.as_object_mut() {
        map.remove("expectHash");
    }
    let proposal = files::proposals::Proposal {
        id: format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0)),
        server: server.to_string(),
        by: by.to_string(),
        at: unix_now(),
        command: command.to_string(),
        body: kept,
        before,
        ..Default::default()
    };
    let done = proposals_store(app)?.add(proposal, upload.as_deref())?;
    let paths: Vec<String> = done.before.iter().map(|one| one.path.clone()).collect();
    monolink::team_notice::send(app, server, monolink::team_notice::NoticeKind::ProposalNew, None, &paths.join(", "));
    Ok(done)
}

pub(crate) async fn merge_proposal(app: &AppHandle, server: &str, id: &str, by: &str) -> Result<(), String> {
    use base64::Engine;
    let store = proposals_store(app)?;
    let proposal = store.get(server, id)?;
    if proposal.state != "open" {
        return Err("This proposal was already answered.".into());
    }
    let instance = instance_by_id(app, server)?;
    let mut now = Vec::new();
    for one in &proposal.before {
        now.push((one.path.clone(), file_hash_now(app, &instance, &one.path).await));
    }
    if files::proposals::moved_on(&proposal.before, &|path| now.iter().find(|(one, _)| one == path).and_then(|(_, hash)| hash.clone())) {
        return Err("Conflicts with a newer change. Reject it, or ask for it again.".into());
    }
    let (command, mut body) = (proposal.command.clone(), proposal.body.clone());
    let command = if command == "studio_asset_add_upload" {
        let file = proposal.file.clone().ok_or("The proposal's file is gone.")?;
        let bytes = fs::read(&file).map_err(|error| format!("Could not read the proposal's file: {error}"))?;
        if let Some(map) = body.as_object_mut() {
            map.remove("upload");
            map.insert("data".into(), serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(bytes)));
        }
        "studio_asset_add".to_string()
    } else {
        command
    };
    let run = {
        let app = app.clone();
        let command = command.clone();
        let body = body.clone();
        tauri::async_runtime::spawn_blocking(move || web_invoke(&app, &command, &body)).await.map_err(|error| error.to_string())?
    };
    run?;
    for one in &proposal.before {
        files::authorship::note(server, &one.path, &proposal.by);
    }
    store.close(server, id, "merged", "")?;
    monolink::team_notice::send(
        app,
        server,
        monolink::team_notice::NoticeKind::ProposalDone,
        Some(proposal.by.trim_end_matches("'s AI")),
        &format!("{by} merged your change to {}.", proposal.before.iter().map(|one| one.path.as_str()).collect::<Vec<_>>().join(", ")),
    );
    Ok(())
}

pub(crate) fn reject_proposal(app: &AppHandle, server: &str, id: &str, reason: &str) -> Result<(), String> {
    let done = proposals_store(app)?.close(server, id, "rejected", reason)?;
    let paths = done.before.iter().map(|one| one.path.as_str()).collect::<Vec<_>>().join(", ");
    let said = if reason.trim().is_empty() {
        format!("Your change to {paths} was not taken.")
    } else {
        format!("Your change to {paths} was not taken: {}", reason.trim())
    };
    monolink::team_notice::send(
        app,
        server,
        monolink::team_notice::NoticeKind::ProposalDone,
        Some(done.by.trim_end_matches("'s AI")),
        &said,
    );
    Ok(())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProposalTexts {
    pub path: String,
    pub now: Option<String>,
    pub proposed: Option<String>,
}

pub(crate) async fn proposal_texts_of(app: &AppHandle, server: &str, id: &str) -> Result<ProposalTexts, String> {
    let proposal = proposals_store(app)?.get(server, id)?;
    let instance = instance_by_id(app, server)?;
    let path = proposal.before.first().map(|one| one.path.clone()).unwrap_or_default();
    let now = if path.is_empty() { None } else { server_text(app, &instance, &path).await.ok().flatten() };
    let text = |key: &str| proposal.body.get(key).and_then(serde_json::Value::as_str).map(str::to_string);
    let command = proposal.command.as_str();
    let proposed = if command == "save_editable_file" {
        text("content")
    } else if command == "studio_save" {
        text("text")
    } else if command == "create_server_file" {
        Some(String::new())
    } else {
        None
    };
    Ok(ProposalTexts { path, now, proposed })
}
