use crate::*;

pub(crate) struct MonolinkUpload {
    pub(crate) peer: relay_proto::DeviceId,
    pub(crate) slot: PathBuf,
    pub(crate) size: u64,
    pub(crate) written: u64,
    pub(crate) touched: std::time::Instant,
}

pub(crate) const MONOLINK_UPLOAD_MAX: u64 = 4 * 1024 * 1024 * 1024;

pub(crate) const MONOLINK_UPLOAD_PART: usize = 4 * 1024 * 1024;

pub(crate) fn monolink_uploads() -> &'static Mutex<HashMap<String, MonolinkUpload>> {
    static UPLOADS: std::sync::OnceLock<Mutex<HashMap<String, MonolinkUpload>>> = std::sync::OnceLock::new();
    UPLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn monolink_upload(
    app: &AppHandle,
    peer: &relay_proto::DeviceId,
    command: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    use base64::Engine;
    use std::io::Write;
    let text = |name: &str| body.get(name).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
    let mut uploads = monolink_uploads().locked();
    uploads.retain(|_, one| {
        let keep = one.touched.elapsed() < Duration::from_secs(3600);
        if !keep {
            let _ = fs::remove_file(&one.slot);
        }
        keep
    });
    match command {
        "__upload_begin" => {
            let size = body.get("size").and_then(serde_json::Value::as_u64).ok_or("Say how big the file is.")?;
            if size > MONOLINK_UPLOAD_MAX {
                return Err("Files larger than 4 GB can't be uploaded.".into());
            }
            if uploads.values().filter(|one| one.peer == *peer).count() >= 4 {
                return Err("Too many uploads at once. Wait for the others to finish.".into());
            }
            let slot = stash_slot(app, &text("name"))?;
            fs::File::create(&slot).map_err(|error| error.to_string())?;
            let mut random = [0u8; 16];
            getrandom::fill(&mut random).map_err(|error| error.to_string())?;
            let id = relay_proto::hex(&random);
            uploads.insert(id.clone(), MonolinkUpload { peer: *peer, slot, size, written: 0, touched: std::time::Instant::now() });
            Ok(serde_json::json!({ "upload": id }))
        }
        "__upload_part" => {
            let id = text("upload");
            let upload = uploads.get_mut(&id).filter(|one| one.peer == *peer).ok_or("That upload isn't open any more.")?;
            let at = body.get("at").and_then(serde_json::Value::as_u64).ok_or("Say where this piece goes.")?;
            if at != upload.written {
                return Err("A piece of the file went missing. Try again.".into());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(text("data"))
                .map_err(|_| "A piece of the file was damaged.".to_string())?;
            if bytes.len() > MONOLINK_UPLOAD_PART || upload.written + bytes.len() as u64 > upload.size {
                return Err("The file is bigger than it said.".into());
            }
            let mut file = fs::OpenOptions::new().append(true).open(&upload.slot).map_err(|error| error.to_string())?;
            file.write_all(&bytes).map_err(|error| error.to_string())?;
            upload.written += bytes.len() as u64;
            upload.touched = std::time::Instant::now();
            Ok(serde_json::json!(upload.written))
        }
        _ => {
            let id = text("upload");
            let upload = uploads.remove(&id).filter(|one| one.peer == *peer).ok_or("That upload isn't open any more.")?;
            if upload.written != upload.size {
                let _ = fs::remove_file(&upload.slot);
                return Err("The file didn't arrive whole. Try again.".into());
            }
            Ok(serde_json::Value::String(upload_token(&upload.slot)))
        }
    }
}

pub(crate) fn monolink_label(device: &relay_proto::DeviceId, team: &str) -> String {
    let mut label = format!("monolink-{}-", device.text().to_ascii_lowercase());
    label.extend(team.bytes().map(|byte| format!("{byte:02x}")));
    label
}

pub(crate) const MONOLINK_WINDOW_COMMANDS: &[&str] = &["monolink_call", "monolink_team_route", "monolink_close"];

pub(crate) const MAIN_WINDOW_MONOLINK: &[&str] = &["__team_log"];

pub(crate) fn monolink_guard(label: &str, command: &str, args: Option<&serde_json::Value>) -> Option<&'static str> {
    let text = |key: &str| args.and_then(|one| one.get(key)).and_then(|one| one.as_str()).unwrap_or_default().to_string();
    if !label.starts_with("monolink-") {
        if command == "monolink_call" && !MAIN_WINDOW_MONOLINK.contains(&text("command").as_str()) {
            return Some("Open their servers in a Monolink window.");
        }
        return None;
    }
    if !MONOLINK_WINDOW_COMMANDS.contains(&command) {
        return Some("A Monolink window can't use this.");
    }
    let peer = if command == "monolink_team_route" { text("host") } else { text("peer") };
    let team = text("team");
    let Some(device) = relay_proto::DeviceId::parse(&peer) else {
        return Some("Unknown device.");
    };
    if team.is_empty() || monolink_label(&device, &team) != label {
        return Some("This window is for another device.");
    }
    None
}
