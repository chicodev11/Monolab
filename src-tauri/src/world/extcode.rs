use std::cell::Cell;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use monolab_nbt::binary::read_root;
use monolab_nbt::{Compound, Tag};
use rquickjs::{CatchResultExt, Context, Ctx, Exception, Function, Runtime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

use crate::app::paths::{check_relative, resolve_in_server};
use crate::remote::far::{far_list, far_read_bytes};
use crate::{instance_by_id, is_far, level_name_any, ServerInstance};

pub const BUILT_IN: &str = "builtin/";
pub const MOST_CODE: usize = 2 * 1024 * 1024;
const WORLD: &str = "{world}";
const FILES: &str = "files:";
const MOST_ASKS: usize = 32;
const MOST_PARTS: usize = 12;
const MOST_FILES: usize = 4_000;
const MOST_FOLDERS: usize = 256;
const MOST_FILE: u64 = 16 * 1024 * 1024;
const MOST_PLAIN: u64 = 64 * 1024 * 1024;
const MOST_READ: u64 = 128 * 1024 * 1024;
const MEMORY: usize = 384 * 1024 * 1024;
const STACK: usize = 512 * 1024;
const THINKING: Duration = Duration::from_secs(5);
const WHOLE: Duration = Duration::from_secs(90);
const MOST_LAYERS: usize = 8;
const MOST_SHAPES: usize = 20_000;
const MOST_POINTS: usize = 200_000;
const MOST_ROWS: usize = 12;
const FARTHEST: f64 = 30_000_000.0;
const LEAST_WAIT: u32 = 5;
const MOST_WAIT: u32 = 3_600;
const START: &str = include_str!("../../extensions/start.js");

pub struct BuiltIn {
    pub id: &'static str,
    pub about: &'static str,
    pub code: &'static str,
    pub seen: &'static [&'static str],
}

pub const BUILT_INS: [BuiltIn; 2] = [
    BuiltIn {
        id: "builtin/create-trains",
        about: include_str!("../../extensions/create-trains/monolab.json"),
        code: include_str!("../../extensions/create-trains/main.js"),
        seen: &["{world}/data/create/tracks.dat", "{world}/data/create_tracks.dat"],
    },
    BuiltIn {
        id: "builtin/land-claims",
        about: include_str!("../../extensions/land-claims/monolab.json"),
        code: include_str!("../../extensions/land-claims/main.js"),
        seen: &["{world}/data/openpartiesandclaims", "plugins/WorldGuard"],
    },
];

#[derive(Clone, Debug, Deserialize, specta::Type)]
pub struct ExtPlayer {
    name: String,
    world: String,
    x: f64,
    y: Option<f64>,
    z: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ExtKind {
    Point,
    Line,
    Area,
    Chunks,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct ExtShape {
    pub kind: ExtKind,
    pub world: String,
    pub at: Vec<f64>,
    pub high: Vec<f64>,
    pub color: String,
    pub width: u8,
    pub label: String,
    pub info: Vec<(String, String)>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct ExtLayer {
    pub id: String,
    pub name: String,
    pub note: String,
    pub shapes: Vec<ExtShape>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct ExtDrawing {
    pub layers: Vec<ExtLayer>,
    pub again: u32,
}

fn parts_of(pattern: &str) -> Option<Vec<String>> {
    let parts: Vec<&str> = pattern.split('/').collect();
    if parts.is_empty() || parts.len() > MOST_PARTS || parts[0].contains('*') {
        return None;
    }
    let plain =
        parts.iter().enumerate().map(|(at, part)| if at == 0 && *part == WORLD { "world" } else { part }).collect::<Vec<_>>().join("/");
    let checked = check_relative(&plain.replace('*', "x")).ok()?;
    let odd = plain.contains(['\\', '{', '}', '?']) || checked.components().count() != parts.len();
    (!odd).then(|| parts.into_iter().map(str::to_string).collect())
}

fn known(ask: &str) -> bool {
    match ask.strip_prefix(FILES) {
        Some(pattern) => parts_of(pattern).is_some() && !secret(pattern),
        None => matches!(ask, "players" | "blocklog"),
    }
}

pub fn bad_ask(asks: &[String]) -> Option<String> {
    if asks.len() > MOST_ASKS {
        return Some(format!("{} permissions", asks.len()));
    }
    asks.iter().find(|ask| !known(ask)).cloned()
}

fn secret(path: &str) -> bool {
    let lower = path.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or_default();
    let exact = [
        "server.properties",
        "config.yml",
        "config.yaml",
        "database.yml",
        "paper-global.yml",
        "paper.yml",
        "velocity.toml",
        ".env",
        "whitelist.json",
        "banned-ips.json",
    ];
    let ends = [".key", ".pem", ".p12", ".pfx", ".jks", ".keystore", ".secret", ".log", ".gz", ".jar", ".env"];
    exact.contains(&name)
        || ends.iter().any(|end| name.ends_with(end))
        || ["password", "secret", "token", "credential"].iter().any(|word| lower.contains(word))
}

fn fits(pattern: &str, name: &str) -> bool {
    let mut pieces = pattern.split('*');
    let first = pieces.next().unwrap_or_default();
    let Some(mut rest) = name.strip_prefix(first) else { return false };
    let mut pieces: Vec<&str> = pieces.collect();
    let Some(last) = pieces.pop() else { return rest.is_empty() };
    for piece in pieces {
        let Some(at) = rest.find(piece) else { return false };
        rest = &rest[at + piece.len()..];
    }
    rest.ends_with(last)
}

fn matches(pattern: &str, path: &str) -> bool {
    let (wanted, given): (Vec<&str>, Vec<&str>) = (pattern.split('/').collect(), path.split('/').collect());
    wanted.len() == given.len() && wanted.iter().zip(&given).all(|(one, other)| fits(one, other))
}

trait House {
    fn list(&self, folder: &str) -> Vec<(String, bool)>;
    fn read(&self, path: &str) -> Result<Vec<u8>, String>;
    fn block_log(&self, day: &str, player: &str, world: &str) -> Result<Value, String>;
}

struct Here {
    root: PathBuf,
}

impl House for Here {
    fn list(&self, folder: &str) -> Vec<(String, bool)> {
        let folder = if folder.is_empty() { Some(self.root.clone()) } else { resolve_in_server(&self.root, folder).ok() };
        folder
            .and_then(|folder| fs::read_dir(folder).ok())
            .into_iter()
            .flatten()
            .flatten()
            .map(|one| (one.file_name().to_string_lossy().into_owned(), one.path().is_dir()))
            .collect()
    }

    fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        let real = resolve_in_server(&self.root, path).map_err(|_| format!("Could not find {path}."))?;
        let top = resolve_in_server(&self.root, path.split('/').next().unwrap_or_default()).ok();
        let inside = top.as_deref().and_then(Path::parent).and_then(|top| real.strip_prefix(top).ok());
        if inside.is_none_or(|inside| secret(&inside.to_string_lossy())) {
            return Err(format!("The extension isn't allowed to read {path}."));
        }
        let meta = fs::metadata(&real).map_err(|error| format!("Could not read the file: {error}"))?;
        if !meta.is_file() || meta.len() > MOST_FILE {
            return Err(format!("{path} is too big for an extension."));
        }
        fs::read(&real).map_err(|error| format!("Could not read the file: {error}"))
    }

    fn block_log(&self, _: &str, _: &str, _: &str) -> Result<Value, String> {
        Ok(json!([]))
    }
}

struct Served {
    app: AppHandle,
    instance: ServerInstance,
}

impl House for Served {
    fn list(&self, folder: &str) -> Vec<(String, bool)> {
        if !is_far(&self.instance) {
            return Here { root: PathBuf::from(&self.instance.path) }.list(folder);
        }
        let rows = tauri::async_runtime::block_on(far_list(&self.app, &self.instance, folder));
        rows.unwrap_or_default().into_iter().map(|one| (one.name, one.directory)).collect()
    }

    fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        if !is_far(&self.instance) {
            return Here { root: PathBuf::from(&self.instance.path) }.read(path);
        }
        tauri::async_runtime::block_on(far_read_bytes(&self.app, &self.instance, path, MOST_FILE))
    }

    fn block_log(&self, day: &str, player: &str, world: &str) -> Result<Value, String> {
        let page = tauri::async_runtime::block_on(crate::block_log(
            self.app.clone(),
            self.instance.id.clone(),
            day.into(),
            player.into(),
            world.into(),
        ))?;
        serde_json::to_value(page.changes).map_err(|error| error.to_string())
    }
}

fn find(house: &dyn House, pattern: &str) -> Vec<String> {
    let parts: Vec<&str> = pattern.split('/').collect();
    let mut bases = vec![String::new()];
    for (at, part) in parts.iter().enumerate() {
        let last = at + 1 == parts.len();
        let join = |base: &str, name: &str| if base.is_empty() { name.to_string() } else { format!("{base}/{name}") };
        if !last && !part.contains('*') {
            bases = bases.iter().map(|base| join(base, part)).collect();
            continue;
        }
        let mut next = Vec::new();
        for base in bases.iter().take(MOST_FOLDERS) {
            let mut names: Vec<String> =
                house.list(base).into_iter().filter(|(name, folder)| *folder != last && fits(part, name)).map(|(name, _)| name).collect();
            names.sort();
            next.extend(names.iter().map(|name| join(base, name)).filter(|path| !last || !secret(path)));
        }
        next.truncate(MOST_FILES);
        bases = next;
    }
    bases
}

fn number(value: f64) -> Value {
    serde_json::Number::from_f64(value).map_or(Value::Null, Value::Number)
}

fn long(value: i64) -> Value {
    if value.unsigned_abs() > (1 << 53) {
        return Value::String(value.to_string());
    }
    value.into()
}

fn tag_json(tag: &Tag) -> Value {
    match tag {
        Tag::Byte(one) => (*one).into(),
        Tag::Short(one) => (*one).into(),
        Tag::Int(one) => (*one).into(),
        Tag::Long(one) => long(*one),
        Tag::Float(one) => number(f64::from(*one)),
        Tag::Double(one) => number(*one),
        Tag::ByteArray(list) => list.iter().map(|one| Value::from(*one)).collect(),
        Tag::String(text) => text.clone().into(),
        Tag::List(list) => list.items.iter().map(tag_json).collect(),
        Tag::Compound(map) => compound_json(map),
        Tag::IntArray(list) => list.iter().map(|one| Value::from(*one)).collect(),
        Tag::LongArray(list) => list.iter().map(|one| long(*one)).collect(),
    }
}

fn compound_json(map: &Compound) -> Value {
    Value::Object(map.iter().map(|(key, tag)| (key.to_string(), tag_json(tag))).collect::<Map<String, Value>>())
}

fn nbt_json(bytes: &[u8]) -> Result<Value, String> {
    let mut raw = Vec::new();
    let took = match bytes {
        [0x1f, 0x8b, ..] => flate2::read::GzDecoder::new(bytes).take(MOST_PLAIN + 1).read_to_end(&mut raw),
        [0x78, ..] => flate2::read::ZlibDecoder::new(bytes).take(MOST_PLAIN + 1).read_to_end(&mut raw),
        _ => bytes.take(MOST_PLAIN + 1).read_to_end(&mut raw),
    };
    took.map_err(|error| format!("Could not read the file: {error}"))?;
    if raw.len() as u64 > MOST_PLAIN {
        return Err("The file is too big for an extension.".into());
    }
    Ok(compound_json(&read_root(&raw)?.1))
}

#[derive(Clone, Default)]
struct Asked {
    code: String,
    granted: Vec<String>,
    level: String,
    language: String,
    kind: String,
    running: bool,
    players: Vec<ExtPlayer>,
}

struct Desk {
    house: Box<dyn House>,
    asked: Asked,
    read: Cell<u64>,
    found: Cell<usize>,
}

impl Desk {
    fn real(&self, path: &str) -> String {
        match path.strip_prefix(WORLD) {
            Some(rest) => format!("{}{rest}", self.asked.level),
            None => path.to_string(),
        }
    }

    fn patterns(&self) -> impl Iterator<Item = &str> {
        self.asked.granted.iter().filter_map(|one| one.strip_prefix(FILES))
    }

    fn bytes(&self, path: &str) -> Result<Vec<u8>, String> {
        let real = self.real(path);
        let allowed = check_relative(&real).is_ok()
            && !real.contains('\\')
            && !secret(&real)
            && self.patterns().any(|pattern| matches(&self.real(pattern), &real));
        if !allowed {
            return Err(format!("The extension isn't allowed to read {path}."));
        }
        let bytes = self.house.read(&real)?;
        self.read.set(self.read.get() + bytes.len() as u64);
        if self.read.get() > MOST_READ {
            return Err("The extension read too many files.".into());
        }
        Ok(bytes)
    }

    fn may(&self, ask: &str) -> bool {
        self.asked.granted.iter().any(|one| one == ask)
    }

    fn answer(&self, what: &str, given: &str) -> Result<Value, String> {
        match what {
            "files" => {
                if !self.patterns().any(|pattern| pattern == given) {
                    return Err(format!("The extension isn't allowed to read {given}."));
                }
                self.found.set(self.found.get() + 1);
                if self.found.get() > MOST_FOLDERS {
                    return Err("The extension read too many files.".into());
                }
                Ok(find(self.house.as_ref(), &self.real(given)).into())
            }
            "text" => String::from_utf8(self.bytes(given)?).map(Value::String).map_err(|_| format!("{given} isn't text.")),
            "nbt" => nbt_json(&self.bytes(given)?),
            "players" if self.may("players") => Ok(self
                .asked
                .players
                .iter()
                .map(|one| json!({ "name": one.name, "world": one.world, "x": one.x, "y": one.y, "z": one.z }))
                .collect()),
            "blocklog" if self.may("blocklog") => {
                let wanted: Value = serde_json::from_str(given).unwrap_or(Value::Null);
                let text = |key: &str| wanted.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
                self.house.block_log(&text("day"), &text("player"), &text("world"))
            }
            "may" => Ok(self.may(given).into()),
            _ => Err("The extension isn't allowed to read that.".into()),
        }
    }
}

fn clip(value: Option<&Value>, most: usize) -> String {
    let text = match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(one)) => one.to_string(),
        _ => String::new(),
    };
    text.chars().filter(|one| !one.is_control()).take(most).collect()
}

fn place(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|one| one.is_finite() && one.abs() <= FARTHEST)
}

fn shape(raw: &Value, points: &mut usize) -> Option<ExtShape> {
    let kind = match raw.get("kind")?.as_str()? {
        "point" => ExtKind::Point,
        "line" => ExtKind::Line,
        "area" => ExtKind::Area,
        "chunks" => ExtKind::Chunks,
        _ => return None,
    };
    let (mut at, mut high) = (Vec::new(), Vec::new());
    if kind == ExtKind::Point {
        at.extend([place(raw.get("x"))?, place(raw.get("z"))?]);
        high.extend(place(raw.get("y")));
    } else {
        for spot in raw.get(if kind == ExtKind::Chunks { "chunks" } else { "points" })?.as_array()? {
            let (first, last) = (place(spot.get(0))?, place(spot.get(2)).or(place(spot.get(1)))?);
            at.extend([first, last]);
            if spot.get(2).is_some() {
                high.push(place(spot.get(1))?);
            }
        }
    }
    let count = at.len() / 2;
    let least = match kind {
        ExtKind::Point | ExtKind::Chunks => 1,
        ExtKind::Line => 2,
        ExtKind::Area => 3,
    };
    if count < least || (kind == ExtKind::Chunks && at.iter().any(|one| one.fract() != 0.0)) {
        return None;
    }
    if high.len() != count {
        high.clear();
    }
    *points += count;
    let color = clip(raw.get("color"), 7).to_lowercase();
    let real = color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|one| one.is_ascii_hexdigit());
    let info = raw.get("info").and_then(Value::as_array).into_iter().flatten().take(MOST_ROWS);
    Some(ExtShape {
        kind,
        world: clip(raw.get("world"), 200),
        at,
        high,
        color: if real { color } else { "#ffffff".into() },
        width: raw.get("width").and_then(Value::as_u64).map_or(3, |one| one.clamp(1, 8) as u8),
        label: clip(raw.get("label"), 80),
        info: info.map(|row| (clip(row.get(0), 60), clip(row.get(1), 300))).collect(),
    })
}

fn drawing(raw: &Value) -> Result<ExtDrawing, String> {
    let (mut shapes, mut points) = (0, 0);
    let mut layers = Vec::new();
    for one in raw.get("layers").and_then(Value::as_array).into_iter().flatten() {
        let list = one.get("shapes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        shapes += list.len();
        if layers.len() == MOST_LAYERS || shapes > MOST_SHAPES {
            return Err("The extension draws too much.".into());
        }
        let id = clip(one.get("id"), 60);
        let name = clip(one.get("name"), 60);
        let shapes: Vec<ExtShape> = list.iter().filter_map(|raw| shape(raw, &mut points)).collect();
        if points > MOST_POINTS {
            return Err("The extension draws too much.".into());
        }
        layers.push(ExtLayer { name: if name.is_empty() { id.clone() } else { name }, note: clip(one.get("note"), 120), id, shapes });
    }
    let again = raw.get("again").and_then(Value::as_u64).map_or(MOST_WAIT, |one| (one.min(u64::from(MOST_WAIT)) as u32).max(LEAST_WAIT));
    Ok(ExtDrawing { layers, again })
}

fn run(house: Box<dyn House>, asked: Asked) -> Result<ExtDrawing, String> {
    let broken = |error: String| format!("The extension stopped: {}", error.trim());
    let engine = Runtime::new().map_err(|error| broken(error.to_string()))?;
    engine.set_memory_limit(MEMORY);
    engine.set_max_stack_size(STACK);
    let started = Instant::now();
    let until = Rc::new(Cell::new(started + THINKING));
    let end = until.clone();
    engine.set_interrupt_handler(Some(Box::new(move || Instant::now() > end.get())));
    let context = Context::full(&engine).map_err(|error| broken(error.to_string()))?;
    let facts =
        json!({ "language": asked.language, "server": { "kind": asked.kind, "running": asked.running, "world": asked.level } }).to_string();
    let code = asked.code.clone();
    let desk = Desk { house, asked, read: Cell::new(0), found: Cell::new(0) };
    context.with(|ctx| {
        let clock = until.clone();
        let ask = Function::new(ctx.clone(), move |ctx: Ctx<'_>, what: String, given: String| {
            let began = Instant::now();
            let answer = match began.duration_since(started) > WHOLE {
                true => Err("The extension took too long.".to_string()),
                false => desk.answer(&what, &given),
            };
            clock.set(clock.get() + began.elapsed());
            answer.map(|one| one.to_string()).map_err(|message| Exception::throw_message(&ctx, &message))
        });
        let start = || -> rquickjs::Result<String> {
            let begin: Function = ctx.eval(START)?;
            let finish: Function = begin.call((ask?, facts))?;
            ctx.eval::<(), _>(code)?;
            finish.call(())
        };
        let text = start().catch(&ctx).map_err(|error| match Instant::now() > until.get() {
            true => "The extension took too long.".to_string(),
            false => broken(error.to_string()),
        })?;
        drawing(&serde_json::from_str(&text).map_err(|error| broken(error.to_string()))?)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn run_extension(
    app: AppHandle,
    id: String,
    pack: String,
    language: String,
    players: Vec<ExtPlayer>,
) -> Result<ExtDrawing, String> {
    let instance = instance_by_id(&app, &id)?;
    let level = level_name_any(&app, &instance).await;
    let running = crate::is_running(app.state::<crate::AppState>().inner(), &id);
    tauri::async_runtime::spawn_blocking(move || {
        let (code, granted) = super::mappacks::allowed_code(&app, &instance, &pack)?;
        let asked = Asked { code, granted, level, language, kind: instance.core.clone(), running, players };
        run(Box::new(Served { app, instance }), asked)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub fn seen_here(instance: &ServerInstance, one: &BuiltIn) -> bool {
    if is_far(instance) {
        return true;
    }
    let level = crate::level_name_of(instance);
    one.seen.iter().any(|path| Path::new(&instance.path).join(path.replace(WORLD, &level)).exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake(Vec<(String, Vec<u8>)>);

    impl House for Fake {
        fn list(&self, folder: &str) -> Vec<(String, bool)> {
            let base = if folder.is_empty() { String::new() } else { format!("{folder}/") };
            let mut found: Vec<(String, bool)> = self
                .0
                .iter()
                .filter_map(|(path, _)| path.strip_prefix(&base))
                .map(|rest| rest.split_once('/').map_or((rest.to_string(), false), |(name, _)| (name.to_string(), true)))
                .collect();
            found.dedup();
            found
        }

        fn read(&self, path: &str) -> Result<Vec<u8>, String> {
            self.0.iter().find(|(name, _)| name == path).map(|(_, bytes)| bytes.clone()).ok_or_else(|| format!("Could not find {path}."))
        }

        fn block_log(&self, _: &str, _: &str, _: &str) -> Result<Value, String> {
            Ok(json!([{ "x": 1 }]))
        }
    }

    fn draws(files: &[(&str, &[u8])], granted: &[&str], code: &str) -> Result<ExtDrawing, String> {
        let asked = Asked {
            code: code.into(),
            granted: granted.iter().map(|one| one.to_string()).collect(),
            level: "world".into(),
            ..Asked::default()
        };
        run(Box::new(Fake(files.iter().map(|(name, bytes)| (name.to_string(), bytes.to_vec())).collect())), asked)
    }

    fn says(granted: &[&str], code: &str) -> String {
        let files: &[(&str, &[u8])] = &[
            ("world/data/a.txt", b"hello"),
            ("server.properties", b"rcon.password=x"),
            ("plugins/One/config.yml", b"x"),
            ("plugins/One/list.yml", b"y"),
        ];
        let code = format!("let said; try {{ said = {code} }} catch (error) {{ said = error.message }} monolab.layer('a', {{ shapes: [{{ kind: 'point', x: 1, z: 2, label: String(said) }}] }})");
        draws(files, granted, &code).unwrap().layers[0].shapes[0].label.clone()
    }

    #[test]
    fn reads_only_what_was_allowed() {
        assert_eq!(says(&["files:{world}/data/*.txt"], "monolab.readText('{world}/data/a.txt')"), "hello");
        assert_eq!(says(&["files:{world}/data/*.txt"], "monolab.readText('world/data/a.txt')"), "hello");
        assert_eq!(says(&["files:{world}/data/*.txt"], "monolab.files('{world}/data/*.txt').join()"), "world/data/a.txt");
        assert_eq!(says(&["files:plugins/*/*.yml"], "monolab.files('plugins/*/*.yml').join()"), "plugins/One/list.yml");
        for path in [
            "server.properties",
            "world/../server.properties",
            "world/data/../../server.properties",
            "plugins/One/config.yml",
            "world\\\\data\\\\a.txt",
        ] {
            let code = format!("monolab.readText('{path}')");
            assert!(says(&["files:{world}/data/*.txt", "files:plugins/*/*.yml", "files:server.*"], &code).contains("allowed"), "{path}");
        }
        assert!(says(&[], "monolab.files('{world}/data/*.txt')").contains("allowed"));
        assert!(says(&[], "monolab.players()").contains("allowed"));
        assert!(says(&[], "monolab.blockLog()").contains("allowed"));
        assert_eq!(says(&["blocklog"], "monolab.blockLog()[0].x"), "1");
    }

    #[test]
    fn has_nothing_but_the_language_itself() {
        let gone = "['fetch','XMLHttpRequest','WebSocket','Worker','process','require','std','os','navigator','window','document','setTimeout'].filter((one) => one in globalThis).join()";
        assert_eq!(says(&[], gone), "");
    }

    #[test]
    fn stops_code_that_never_ends_or_eats_memory() {
        assert_eq!(draws(&[], &[], "for (;;) {}").unwrap_err(), "The extension took too long.");
        assert!(draws(&[], &[], "const a = []; for (;;) a.push(new Array(1e6).fill(1))").is_err());
        assert!(draws(&[], &[], "(function f() { f() })()").is_err());
        assert!(draws(&[], &[], "monolab.layer('a', { shapes: Array(20001).fill({ kind: 'point', x: 0, z: 0 }) })")
            .unwrap_err()
            .contains("too much"));
    }

    #[test]
    fn checks_every_shape() {
        let made = draws(&[], &[], "monolab.every(1); monolab.layer('a', { name: 'A', shapes: [{ kind: 'line', points: [[0, 64, 0], [5, 65, 5]], color: '#FF0000' }, { kind: 'line', points: [[0, 0]] }, { kind: 'point', x: NaN, z: 1 }, { kind: 'area', points: [[0, 0], [4, 0], [4, 4]], color: 'red;' }, { kind: 'chunks', chunks: [[1.5, 0]] }, { kind: 'html' }] })").unwrap();
        assert_eq!(made.again, LEAST_WAIT);
        let shapes = &made.layers[0].shapes;
        assert_eq!(shapes.len(), 2);
        assert_eq!(
            (shapes[0].at.as_slice(), shapes[0].high.as_slice(), shapes[0].color.as_str()),
            ([0.0, 0.0, 5.0, 5.0].as_slice(), [64.0, 65.0].as_slice(), "#ff0000")
        );
        assert_eq!((shapes[1].high.len(), shapes[1].color.as_str()), (0, "#ffffff"));
    }

    #[test]
    fn knows_which_permissions_are_real() {
        let list = |asks: &[&str]| bad_ask(&asks.iter().map(|one| one.to_string()).collect::<Vec<_>>());
        assert_eq!(
            list(&["players", "blocklog", "files:{world}/data/create/tracks.dat", "files:plugins/WorldGuard/worlds/*/regions.yml"]),
            None
        );
        for bad in [
            "files:",
            "files:*/x.yml",
            "files:../a",
            "files:C:/a",
            "files:/a",
            "files:server.properties",
            "files:plugins/A/config.yml",
            "files:a/{world}/b",
            "commands",
            "files:a//b",
        ] {
            assert_eq!(list(&[bad]).as_deref(), Some(bad), "{bad}");
        }
        for one in &BUILT_INS {
            let about: super::super::blockext::About = serde_json::from_str(one.about).unwrap();
            assert_eq!(bad_ask(&about.permissions), None);
        }
    }

    #[test]
    fn a_link_cannot_lead_to_a_secret_file() {
        let root = std::env::temp_dir().join(format!("monolab-extcode-{}", std::process::id()));
        fs::create_dir_all(root.join("world/data")).unwrap();
        fs::write(root.join("server.properties"), "x").unwrap();
        fs::write(root.join("world/data/a.txt"), "fine").unwrap();
        let house = Here { root: root.clone() };
        assert_eq!(house.read("world/data/a.txt").unwrap(), b"fine");
        assert!(house.read("server.properties").is_err());
        assert_eq!(find(&house, "world/data/*.txt"), ["world/data/a.txt"]);
        fs::remove_dir_all(&root).unwrap();
    }
}
