use crate::app::data_root::MonolabDirs;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const CHUNK: u64 = 10 * 1024 * 1024;
const SIGN_IN_WAIT: Duration = Duration::from_secs(5 * 60);
const FOLDER: &str = "Monolab";
const TRIES: u32 = 4;

static SIGN_IN: AtomicU64 = AtomicU64::new(0);
static TURN: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Google,
    Microsoft,
}

impl Kind {
    fn of(name: &str) -> Result<Self, String> {
        match name {
            "google" => Ok(Self::Google),
            "microsoft" => Ok(Self::Microsoft),
            _ => Err("Unknown cloud drive.".into()),
        }
    }

    fn client(self) -> Option<&'static str> {
        match self {
            Self::Google => option_env!("MONOLAB_GOOGLE_CLIENT_ID"),
            Self::Microsoft => option_env!("MONOLAB_MICROSOFT_CLIENT_ID"),
        }
        .filter(|one| !one.is_empty())
    }

    fn extra(self) -> Option<&'static str> {
        match self {
            Self::Google => option_env!("MONOLAB_GOOGLE_CLIENT_SECRET").filter(|one| !one.is_empty()),
            Self::Microsoft => None,
        }
    }

    fn places(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Google => (
                "https://accounts.google.com/o/oauth2/v2/auth",
                "https://oauth2.googleapis.com/token",
                "https://www.googleapis.com/auth/drive.file",
            ),
            Self::Microsoft => (
                "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
                "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
                "Files.ReadWrite.AppFolder offline_access",
            ),
        }
    }

    fn back(self, port: u16) -> String {
        match self {
            Self::Google => format!("http://127.0.0.1:{port}"),
            Self::Microsoft => format!("http://localhost:{port}"),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Saved {
    kind: Kind,
    refresh: String,
    keep: u32,
    #[serde(default)]
    last: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub google: bool,
    pub microsoft: bool,
    pub kind: String,
    pub keep: u32,
    pub last: String,
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join("cloud-drive.json"))
}

fn load(app: &AppHandle) -> Option<Saved> {
    crate::app::store::read_secret(&path(app).ok()?).ok().flatten()
}

fn save(app: &AppHandle, saved: Option<&Saved>) -> Result<(), String> {
    let text = serde_json::to_string(&saved).map_err(|error| error.to_string())?;
    crate::app::store::write_secret(&path(app)?, &text).map_err(|error| format!("Could not save the cloud settings: {error}"))
}

pub fn info(app: &AppHandle) -> DriveInfo {
    let saved = load(app);
    DriveInfo {
        google: Kind::Google.client().is_some(),
        microsoft: Kind::Microsoft.client().is_some(),
        kind: match saved.as_ref().map(|one| one.kind) {
            Some(Kind::Google) => "google".into(),
            Some(Kind::Microsoft) => "microsoft".into(),
            None => String::new(),
        },
        keep: saved.as_ref().map_or(10, |one| one.keep),
        last: saved.map(|one| one.last).unwrap_or_default(),
    }
}

pub fn set_keep(app: &AppHandle, keep: u32) -> Result<DriveInfo, String> {
    let _turn = TURN.lock().unwrap_or_else(|one| one.into_inner());
    if let Some(mut saved) = load(app) {
        saved.keep = keep.min(1000);
        save(app, Some(&saved))?;
    }
    Ok(info(app))
}

pub fn sign_out(app: &AppHandle) -> Result<DriveInfo, String> {
    SIGN_IN.fetch_add(1, Ordering::Relaxed);
    let _turn = TURN.lock().unwrap_or_else(|one| one.into_inner());
    if let Some(saved) = load(app) {
        if saved.kind == Kind::Google {
            let _ = client().and_then(|http| {
                http.post("https://oauth2.googleapis.com/revoke")
                    .query(&[("token", saved.refresh.as_str())])
                    .header("content-length", "0")
                    .send()
                    .map_err(|error| error.to_string())
            });
        }
    }
    save(app, None)?;
    Ok(info(app))
}

pub fn cancel() {
    SIGN_IN.fetch_add(1, Ordering::Relaxed);
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10 * 60))
        .connect_timeout(Duration::from_secs(20))
        .user_agent("Monolab")
        .build()
        .map_err(|error| error.to_string())
}

fn random() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn sign_in_page(kind: Kind, id: &str, back: &str, state: &str, verifier: &str) -> Result<String, String> {
    let (page, _, scope) = kind.places();
    let code = challenge(verifier);
    let mut fields = vec![
        ("client_id", id),
        ("redirect_uri", back),
        ("response_type", "code"),
        ("scope", scope),
        ("state", state),
        ("code_challenge", &code),
        ("code_challenge_method", "S256"),
    ];
    match kind {
        Kind::Google => fields.extend([("access_type", "offline"), ("prompt", "consent")]),
        Kind::Microsoft => fields.push(("prompt", "select_account")),
    }
    tauri::Url::parse_with_params(page, fields).map(String::from).map_err(|error| error.to_string())
}

fn code_in(request: &str, state: &str) -> Option<Result<String, String>> {
    let target = request.lines().next()?.strip_prefix("GET ")?.split(' ').next()?;
    let url = tauri::Url::parse(&format!("http://x{target}")).ok()?;
    let get = |key: &str| url.query_pairs().find(|(name, _)| name == key).map(|(_, value)| value.into_owned());
    if get("state")? != state {
        return None;
    }
    match (get("code"), get("error")) {
        (Some(code), _) if !code.is_empty() => Some(Ok(code)),
        (_, Some(_)) => Some(Err("The sign-in was refused in the browser.".into())),
        _ => None,
    }
}

fn wait_for_code(listener: &TcpListener, state: &str, mine: u64) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|error| error.to_string())?;
    let began = Instant::now();
    while began.elapsed() < SIGN_IN_WAIT {
        if SIGN_IN.load(Ordering::Relaxed) != mine {
            return Err("The sign-in was cancelled.".into());
        }
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buffer = vec![0_u8; 8192];
        let read = stream.read(&mut buffer).unwrap_or(0);
        let found = code_in(&String::from_utf8_lossy(&buffer[..read]), state);
        let (status, text) = match &found {
            Some(Ok(_)) => ("200 OK", "Monolab: you can close this tab now."),
            Some(Err(_)) => ("200 OK", "Monolab: the sign-in was refused."),
            None => ("404 Not Found", ""),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
            text.len()
        );
        if let Some(found) = found {
            return found;
        }
    }
    Err("The sign-in took too long. Try again.".into())
}

fn answer(sent: reqwest::Result<reqwest::blocking::Response>) -> Result<Value, String> {
    let response = sent.map_err(|error| format!("Could not reach the storage: {}", error.without_url()))?;
    let status = response.status();
    let body: Value = response.json().unwrap_or(Value::Null);
    if status.is_success() {
        return Ok(body);
    }
    if status.as_u16() == 401 || body["error"] == "invalid_grant" {
        return Err("The cloud sign-in has expired. Sign in again.".into());
    }
    let reason = body["error"]["errors"][0]["reason"].as_str().or(body["error"]["code"].as_str()).or(body["error"].as_str()).unwrap_or("");
    if matches!(reason, "storageQuotaExceeded" | "quotaLimitReached") || status.as_u16() == 507 {
        return Err("The cloud drive is full.".into());
    }
    Err(format!("The storage refused the upload ({status}{}).", if reason.is_empty() { String::new() } else { format!(", {reason}") }))
}

fn token(kind: Kind, mut fields: Vec<(&str, &str)>) -> Result<(String, Option<String>), String> {
    fields.push(("client_id", kind.client().ok_or("This build can't sign in to that drive.")?));
    fields.extend(kind.extra().map(|one| ("client_secret", one)));
    let form = tauri::Url::parse_with_params("http://x", fields).map_err(|error| error.to_string())?;
    let sent = client()?
        .post(kind.places().1)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form.query().unwrap_or_default().to_string())
        .send();
    let body = answer(sent)?;
    let access = body["access_token"].as_str().ok_or("The sign-in gave no access.")?.to_string();
    Ok((access, body["refresh_token"].as_str().map(str::to_string)))
}

pub fn sign_in(app: &AppHandle, name: &str) -> Result<DriveInfo, String> {
    use tauri_plugin_opener::OpenerExt;
    let kind = Kind::of(name)?;
    let id = kind.client().ok_or("This build can't sign in to that drive.")?;
    let mine = SIGN_IN.fetch_add(1, Ordering::Relaxed) + 1;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| format!("Couldn't get ready to sign in: {error}"))?;
    let back = kind.back(listener.local_addr().map_err(|error| error.to_string())?.port());
    let (state, verifier) = (random()?, random()?);
    let page = sign_in_page(kind, id, &back, &state, &verifier)?;
    app.opener().open_url(page, None::<&str>).map_err(|error| format!("Couldn't open the browser: {error}"))?;
    let code = wait_for_code(&listener, &state, mine)?;
    let fields = vec![("grant_type", "authorization_code"), ("code", &code), ("redirect_uri", &back), ("code_verifier", &verifier)];
    let refresh = token(kind, fields)?.1.ok_or("The sign-in gave no lasting access. Try again.")?;
    let _turn = TURN.lock().unwrap_or_else(|one| one.into_inner());
    let keep = load(app).map_or(10, |one| one.keep);
    save(app, Some(&Saved { kind, refresh, keep, last: String::new() }))?;
    Ok(info(app))
}

struct Drive {
    kind: Kind,
    access: String,
    http: reqwest::blocking::Client,
    google: String,
    graph: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Kept {
    id: String,
    name: String,
}

fn quoted(text: &str) -> String {
    text.replace('\\', "\\\\").replace('\'', "\\'")
}

fn too_many(mut found: Vec<Kept>, keep: u32) -> Vec<Kept> {
    let stamp = |one: &Kept| super::stem(&one.name)?.split_once('-')?.0.parse::<u64>().ok();
    found.retain(|one| stamp(one).is_some());
    found.sort_by_key(|one| std::cmp::Reverse(stamp(one)));
    if keep == 0 {
        return Vec::new();
    }
    found.split_off((keep as usize).min(found.len()))
}

pub fn short_id(id: &str) -> String {
    id.strip_prefix("instance-").unwrap_or(id).chars().map(|one| if one.is_ascii_alphanumeric() { one } else { '-' }).collect()
}

fn server_folder(server: &str, id: &str) -> String {
    format!("{} ({})", folder_name(server), short_id(id))
}

fn folder_name(server: &str) -> String {
    let bad = |one: char| one.is_control() || "\\/:*?\"<>|#%".contains(one);
    let name: String = server.chars().map(|one| if bad(one) { '-' } else { one }).take(80).collect();
    let name = name.trim().trim_matches('.').trim();
    if name.is_empty() {
        "server".into()
    } else {
        name.into()
    }
}

impl Drive {
    fn new(kind: Kind, access: String) -> Result<Self, String> {
        Ok(Self {
            kind,
            access,
            http: client()?,
            google: "https://www.googleapis.com".into(),
            graph: "https://graph.microsoft.com/v1.0/me/drive".into(),
        })
    }

    fn get(&self, url: &str, query: &[(&str, &str)]) -> Result<Value, String> {
        answer(self.http.get(url).query(query).bearer_auth(&self.access).send())
    }

    fn google_folder(&self, name: &str, parent: &str) -> Result<String, String> {
        let kind = "application/vnd.google-apps.folder";
        let query = format!("name = '{}' and '{parent}' in parents and mimeType = '{kind}' and trashed = false", quoted(name));
        let url = format!("{}/drive/v3/files", self.google);
        let found = self.get(&url, &[("q", &query), ("fields", "files(id)")])?;
        if let Some(id) = found["files"][0]["id"].as_str() {
            return Ok(id.into());
        }
        let body = json!({ "name": name, "mimeType": kind, "parents": [parent] });
        let made = answer(self.http.post(url).query(&[("fields", "id")]).bearer_auth(&self.access).json(&body).send())?;
        made["id"].as_str().map(str::to_string).ok_or("The storage gave no folder.".into())
    }

    fn folder(&self, server: &str) -> Result<String, String> {
        match self.kind {
            Kind::Google => self.google_folder(server, &self.google_folder(FOLDER, "root")?),
            Kind::Microsoft => {
                let mut url = tauri::Url::parse(&format!("{}/special/approot:", self.graph)).map_err(|error| error.to_string())?;
                url.path_segments_mut().map_err(|()| "bad address".to_string())?.push(server);
                Ok(url.into())
            }
        }
    }

    fn begin(&self, folder: &str, name: &str, size: u64) -> Result<String, String> {
        match self.kind {
            Kind::Google => {
                let sent = self
                    .http
                    .post(format!("{}/upload/drive/v3/files", self.google))
                    .query(&[("uploadType", "resumable"), ("fields", "id")])
                    .bearer_auth(&self.access)
                    .header("x-upload-content-length", size)
                    .json(&json!({ "name": name, "parents": [folder] }))
                    .send()
                    .map_err(|error| format!("Could not reach the storage: {}", error.without_url()))?;
                let place = sent.headers().get("location").and_then(|one| one.to_str().ok()).map(str::to_string);
                answer(Ok(sent))?;
                place.ok_or("The storage gave no place to upload to.".into())
            }
            Kind::Microsoft => {
                let body = json!({ "item": { "@microsoft.graph.conflictBehavior": "replace" } });
                let url = format!("{folder}/{name}:/createUploadSession");
                let made = answer(self.http.post(url).bearer_auth(&self.access).json(&body).send())?;
                made["uploadUrl"].as_str().map(str::to_string).ok_or("The storage gave no place to upload to.".into())
            }
        }
    }

    fn send(&self, place: &str, file: &Path, size: u64) -> Result<(), String> {
        let mut source = fs::File::open(file).map_err(|error| error.to_string())?;
        let mut at = 0;
        let mut tries = 0;
        while at < size {
            let length = CHUNK.min(size - at);
            let mut bytes = vec![0_u8; length as usize];
            source.seek(SeekFrom::Start(at)).and_then(|_| source.read_exact(&mut bytes)).map_err(|error| error.to_string())?;
            let range = format!("bytes {at}-{}/{size}", at + length - 1);
            let sent = self.http.put(place).header("content-range", range).body(bytes).send();
            let problem = match sent {
                Ok(done) if done.status().is_success() || done.status().as_u16() == 308 => {
                    let whole = matches!(done.status().as_u16(), 200 | 201);
                    let next = if whole { Some(size) } else { taken(done) };
                    match next {
                        Some(next) if next > at => {
                            (at, tries) = (next.min(size), 0);
                            continue;
                        }
                        _ => "The upload stopped moving.".to_string(),
                    }
                }
                Ok(done) if done.status().is_server_error() || matches!(done.status().as_u16(), 416 | 429) => {
                    format!("The storage refused the upload ({}).", done.status())
                }
                other => match answer(other) {
                    Ok(_) => continue,
                    Err(error) if error.starts_with("Could not reach") => error,
                    Err(error) => return Err(error),
                },
            };
            tries += 1;
            if tries >= TRIES {
                return Err(problem);
            }
            std::thread::sleep(Duration::from_secs(1 << tries));
            if let Some(next) = self.where_at(place, size) {
                at = next;
            }
        }
        Ok(())
    }

    fn where_at(&self, place: &str, size: u64) -> Option<u64> {
        let asked = match self.kind {
            Kind::Google => self.http.put(place).header("content-range", format!("bytes */{size}")).header("content-length", "0").send(),
            Kind::Microsoft => self.http.get(place).send(),
        }
        .ok()?;
        match (self.kind, asked.status().as_u16()) {
            (Kind::Google, 200 | 201) => Some(size),
            (Kind::Google, 308) => Some(taken(asked).unwrap_or(0)),
            (Kind::Microsoft, 200) => taken(asked),
            _ => None,
        }
    }

    fn kept(&self, folder: &str) -> Result<Vec<Kept>, String> {
        let mut out = Vec::new();
        let list = |rows: &Value| -> Vec<Kept> {
            let row = |one: &Value| Some(Kept { id: one["id"].as_str()?.into(), name: one["name"].as_str()?.into() });
            rows.as_array().into_iter().flatten().filter_map(row).collect()
        };
        match self.kind {
            Kind::Google => {
                let query = format!("'{folder}' in parents and trashed = false");
                let mut page = String::new();
                loop {
                    let mut ask = vec![("q", query.as_str()), ("fields", "nextPageToken,files(id,name)"), ("pageSize", "1000")];
                    if !page.is_empty() {
                        ask.push(("pageToken", &page));
                    }
                    let found = self.get(&format!("{}/drive/v3/files", self.google), &ask)?;
                    out.extend(list(&found["files"]));
                    match found["nextPageToken"].as_str() {
                        Some(next) => page = next.into(),
                        None => return Ok(out),
                    }
                }
            }
            Kind::Microsoft => {
                let mut next = Some(format!("{folder}:/children"));
                while let Some(url) = next {
                    let found = self.get(&url, &[])?;
                    out.extend(list(&found["value"]));
                    next = found["@odata.nextLink"].as_str().filter(|one| one.starts_with(&self.graph)).map(str::to_string);
                }
                Ok(out)
            }
        }
    }

    fn remove(&self, one: &Kept) -> Result<(), String> {
        let url = match self.kind {
            Kind::Google => format!("{}/drive/v3/files/{}", self.google, one.id),
            Kind::Microsoft => format!("{}/items/{}", self.graph, one.id),
        };
        answer(self.http.delete(url).bearer_auth(&self.access).send()).map(drop)
    }

    fn put(&self, file: &Path, server: &str, id: &str, keep: u32) -> Result<String, String> {
        let name = file.file_name().and_then(|one| one.to_str()).ok_or("The backup has no file name.")?;
        let size = fs::metadata(file).map_err(|error| error.to_string())?.len();
        let shown = server_folder(server, id);
        let folder = self.folder(&shown)?;
        let place = self.begin(&folder, name, size)?;
        self.send(&place, file, size)?;
        for old in too_many(self.kept(&folder)?, keep) {
            self.remove(&old)?;
        }
        Ok(format!("{FOLDER}/{shown}/{name}"))
    }
}

fn taken(done: reqwest::blocking::Response) -> Option<u64> {
    if let Some(range) = done.headers().get("range") {
        return Some(range.to_str().ok()?.rsplit_once('-')?.1.parse::<u64>().ok()? + 1);
    }
    let body: Value = done.json().ok()?;
    body["nextExpectedRanges"][0].as_str()?.split('-').next()?.parse().ok()
}

pub fn is_on(app: &AppHandle) -> bool {
    load(app).is_some()
}

pub fn copy(app: &AppHandle, file: &Path, server: &str, id: &str) {
    let _turn = TURN.lock().unwrap_or_else(|one| one.into_inner());
    let Some(mut saved) = load(app) else { return };
    let done =
        token(saved.kind, vec![("grant_type", "refresh_token"), ("refresh_token", &saved.refresh.clone())]).and_then(|(access, next)| {
            if let Some(next) = next {
                saved.refresh = next;
                save(app, Some(&saved))?;
            }
            Drive::new(saved.kind, access)?.put(file, server, id, saved.keep)
        });
    saved.last = match done {
        Ok(key) => format!("Copied {key}"),
        Err(error) => error,
    };
    let _ = save(app, Some(&saved));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn reads_the_code_only_from_our_own_sign_in() {
        assert_eq!(code_in("GET /?state=a&code=4%2Fx HTTP/1.1\r\n", "a"), Some(Ok("4/x".into())));
        assert_eq!(code_in("GET /?state=b&code=4 HTTP/1.1\r\n", "a"), None);
        assert_eq!(code_in("GET /favicon.ico HTTP/1.1\r\n", "a"), None);
        assert!(code_in("GET /?state=a&error=access_denied HTTP/1.1", "a").unwrap().is_err());
    }

    #[test]
    fn asks_only_for_files_it_made_and_proves_itself() {
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let page = sign_in_page(Kind::Google, "me", "http://127.0.0.1:9", "s", "v").unwrap();
        assert!(page.contains("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file&"));
        assert!(page.contains("access_type=offline") && page.contains("code_challenge_method=S256"));
        assert!(sign_in_page(Kind::Microsoft, "me", "http://localhost:9", "s", "v").unwrap().contains("Files.ReadWrite.AppFolder"));
    }

    #[test]
    fn drops_only_old_backups_of_ours() {
        let one = |name: &str| Kept { id: name.into(), name: name.into() };
        let all = vec![one("100-Auto.zip"), one("my notes.txt"), one("300-Auto.zip"), one("200-Manual.zip")];
        assert_eq!(too_many(all.clone(), 2), vec![one("100-Auto.zip")]);
        assert!(too_many(all.clone(), 0).is_empty() && too_many(all, 9).is_empty());
        assert_eq!(folder_name("  내 서버: 1/2 "), "내 서버- 1-2");
        assert_eq!(folder_name(".."), "server");
    }

    #[test]
    fn servers_with_one_name_keep_their_own_folders() {
        assert_eq!(server_folder("Survival", "instance-17"), "Survival (17)");
        assert_ne!(server_folder("Survival", "instance-17"), server_folder("Survival", "instance-18"));
        let long = "a".repeat(200);
        assert_ne!(server_folder(&long, "instance-17"), server_folder(&long, "instance-18"));
        assert_eq!(server_folder("..", "x/y"), "server (x-y)");
    }

    struct Fake {
        got: Vec<u8>,
        failed: bool,
        gone: Vec<String>,
    }

    fn serve(listener: TcpListener, base: String, fake: Arc<Mutex<Fake>>) {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut head = Vec::new();
            let mut byte = [0_u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                if stream.read(&mut byte).unwrap_or(0) == 0 {
                    break;
                }
                head.push(byte[0]);
            }
            let head = String::from_utf8_lossy(&head).to_string();
            let field =
                |name: &str| head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix(&format!("{name}: ")).map(str::to_string));
            let mut body = vec![0_u8; field("content-length").and_then(|one| one.parse().ok()).unwrap_or(0)];
            stream.read_exact(&mut body).unwrap();
            let mut fake = fake.lock().unwrap();
            let line = head.lines().next().unwrap_or_default().to_string();
            let (status, more, text) = if line.starts_with("POST /upload/") {
                ("200 OK", format!("Location: {base}/session\r\n"), "{}".to_string())
            } else if line.starts_with("POST /graph/") {
                assert!(line.contains("/special/approot:/%EC%84%9C%EB%B2%84%201%20(17)/300-Auto.zip:/createUploadSession"), "{line}");
                ("200 OK", String::new(), format!("{{\"uploadUrl\":\"{base}/session\"}}"))
            } else if line.starts_with("PUT /session") || line.starts_with("GET /session") {
                let google = !base.contains("graph");
                if body.is_empty() || (!fake.failed && !fake.got.is_empty()) {
                    fake.failed |= !body.is_empty();
                    if body.is_empty() {
                        ("308 Resume Incomplete", format!("Range: bytes=0-{}\r\n", fake.got.len() - 1), String::new())
                    } else {
                        ("503 Service Unavailable", String::new(), String::new())
                    }
                } else {
                    let range = field("content-range").unwrap();
                    let from: usize = range[6..].split('-').next().unwrap().parse().unwrap();
                    let total: usize = range.rsplit('/').next().unwrap().parse().unwrap();
                    assert_eq!(from, fake.got.len());
                    fake.got.extend(&body);
                    if fake.got.len() == total {
                        ("201 Created", String::new(), "{\"id\":\"new\"}".into())
                    } else if google {
                        ("308 Resume Incomplete", format!("Range: bytes=0-{}\r\n", fake.got.len() - 1), String::new())
                    } else {
                        ("202 Accepted", String::new(), format!("{{\"nextExpectedRanges\":[\"{}-\"]}}", fake.got.len()))
                    }
                }
            } else if line.starts_with("DELETE ") {
                fake.gone.push(line.split(' ').nth(1).unwrap().rsplit('/').next().unwrap().into());
                ("204 No Content", String::new(), String::new())
            } else if line.contains("nextPageToken") || line.contains(":/children") {
                let rows = r#"[{"id":"new","name":"300-Auto.zip"},{"id":"mid","name":"200-Auto.zip"},{"id":"old","name":"100-Auto.zip"},{"id":"own","name":"photo.png"}]"#;
                ("200 OK", String::new(), format!("{{\"files\":{rows},\"value\":{rows}}}"))
            } else {
                ("200 OK", String::new(), r#"{"files":[{"id":"folder"}]}"#.into())
            };
            let _ = write!(stream, "HTTP/1.1 {status}\r\n{more}Content-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
        }
    }

    fn uploads(kind: Kind) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let fake = Arc::new(Mutex::new(Fake { got: Vec::new(), failed: false, gone: Vec::new() }));
        let (seen, address) = (fake.clone(), base.clone());
        std::thread::spawn(move || serve(listener, address, seen));
        let dir = std::env::temp_dir().join(format!("monolab-drive-{kind:?}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bytes: Vec<u8> = (0..CHUNK as usize * 2 + 77).map(|at| at as u8).collect();
        let file = dir.join("300-Auto.zip");
        fs::write(&file, &bytes).unwrap();
        let http = reqwest::blocking::Client::builder().no_proxy().build().unwrap();
        let drive = Drive { kind, access: "a".into(), http, google: base.clone(), graph: format!("{base}/graph") };
        assert_eq!(drive.put(&file, "서버 1", "instance-17", 2).unwrap(), "Monolab/서버 1 (17)/300-Auto.zip");
        let fake = fake.lock().unwrap();
        assert!(fake.failed && fake.got == bytes);
        assert_eq!(fake.gone, ["old"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn uploads_to_google_and_goes_on_after_a_broken_piece() {
        uploads(Kind::Google);
    }

    #[test]
    fn uploads_to_onedrive_and_goes_on_after_a_broken_piece() {
        uploads(Kind::Microsoft);
    }
}
