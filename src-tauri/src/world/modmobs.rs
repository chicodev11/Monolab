use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Mutex;

use base64::Engine;

use super::classfile::{args_of, step, Class, Member};
use super::mobcode::{snake, Classes, Machine, Val};
use super::modjars::{names_of, open_zip, AnyZip, Assets, ModJars};
use crate::app::locks::LockExt;

const MOST_KEPT: usize = 600;
const MOST_NODES: usize = 4000;
const MOST_PICTURE: usize = 4 * 1024 * 1024;
const EXTRA: [&str; 16] = [
    "glow", "eyes", "layer", "overlay", "baby", "angry", "saddle", "snow", "shiny", "sleeping", "tame", "collar", "outside", "retro",
    "emissive", "shadow",
];

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ModMob {
    pub shape: String,
    pub like: String,
    pub skin: String,
}

static KEPT: Mutex<Vec<(String, Option<ModMob>)>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, PartialEq)]
enum Maker {
    Class(String),
    Code(Member),
}

struct Library {
    zip: AnyZip,
    names: Vec<String>,
    read: HashMap<String, Option<Rc<Class>>>,
    layers: HashMap<String, Member>,
    makers: HashMap<String, Maker>,
}

fn plain(name: &str) -> String {
    name.bytes().filter(u8::is_ascii_alphanumeric).map(|one| one.to_ascii_lowercase() as char).collect()
}

fn short(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

fn is_id(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || one == b'_')
}

fn fields_by_id(class: &Class) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for method in class.methods.iter().filter(|one| one.name == "<clinit>") {
        let mut at = 0;
        let mut first: Option<String> = None;
        while let Some(size) = step(&method.code, at) {
            let wide = || Some(u16::from_be_bytes(method.code.get(at + 1..at + 3)?.try_into().ok()?));
            match method.code[at] {
                0x12 | 0x13 if first.is_none() => {
                    let which = if method.code[at] == 0x12 { method.code.get(at + 1).copied().map(u16::from) } else { wide() };
                    first = which.and_then(|one| class.text(one)).filter(|one| is_id(one)).map(str::to_string);
                }
                0xb3 => {
                    if let (Some(field), Some(id)) = (wide().and_then(|one| class.member(one)), first.take()) {
                        out.push((format!("{}.{}", field.owner, field.name), id));
                    }
                }
                _ => {}
            }
            at += size;
        }
    }
    out
}

impl Classes for Library {
    fn class(&mut self, name: &str) -> Option<Rc<Class>> {
        if let Some(found) = self.read.get(name) {
            return found.clone();
        }
        let found = self.zip.bytes(&format!("{name}.class")).and_then(|bytes| Class::read(&bytes)).map(Rc::new);
        self.read.insert(name.to_string(), found.clone());
        found
    }

    fn layer(&mut self, field: &str) -> Option<Member> {
        if let Some(found) = self.layers.get(field) {
            return Some(found.clone());
        }
        let owner = field.rsplit_once('.')?.0.to_string();
        self.layer_of(&owner)
    }
}

impl Library {
    fn open(path: &std::path::Path, inner: Option<&str>) -> Option<Library> {
        let zip = open_zip(path, inner)?;
        let names = names_of(&zip);
        Some(Library { zip, names, read: HashMap::new(), layers: HashMap::new(), makers: HashMap::new() })
    }

    fn holds(&self, space: &str) -> bool {
        let folder = format!("assets/{space}/");
        self.names.iter().any(|one| one.starts_with(&folder)) && self.names.iter().any(|one| one.ends_with(".class"))
    }

    fn layer_of(&mut self, owner: &str) -> Option<Member> {
        let class = self.class(owner)?;
        let made = class.methods.iter().find(|one| {
            let (args, back) = args_of(&one.desc);
            one.fixed && args.is_empty() && (back.ends_with("LayerDefinition;") || back.ends_with("class_5607;"))
        })?;
        Some(Member { owner: owner.into(), name: made.name.clone(), desc: made.desc.clone() })
    }

    fn learn(&mut self) {
        let classes: Vec<String> = self.names.iter().filter(|one| one.ends_with(".class")).cloned().collect();
        let mut pairs = Vec::new();
        for name in &classes {
            let Some(bytes) = self.zip.bytes(name) else { continue };
            let has = |word: &[u8]| bytes.windows(word.len()).any(|one| one == word);
            let mobs = has(b"EntityRendererProvider") || has(b"class_5617");
            let layers = has(b"LayerDefinition") || has(b"class_5607");
            if !mobs && !layers {
                continue;
            }
            let Some(class) = Class::read(&bytes) else { continue };
            let context = |desc: &str| desc.contains("EntityRendererProvider$Context") || desc.contains("class_5617$class_5618");
            for method in &class.methods {
                let mut at = 0;
                let mut last: Option<Member> = None;
                while let Some(size) = step(&method.code, at) {
                    let which = || Some(u16::from_be_bytes(method.code.get(at + 1..at + 3)?.try_into().ok()?));
                    match method.code[at] {
                        0xb2 => last = which().and_then(|one| class.member(one)),
                        0xba => {
                            let handle = which().and_then(|one| class.handle(one));
                            if let (Some((kind, target)), Some(field)) = (handle, last.take()) {
                                let key = format!("{}.{}", field.owner, field.name);
                                let back = args_of(&target.desc).1;
                                if back.ends_with("LayerDefinition;") || back.ends_with("class_5607;") {
                                    self.layers.insert(key, target);
                                } else if context(&target.desc) && kind == 8 {
                                    pairs.push((field, Maker::Class(target.owner)));
                                } else if context(&target.desc) && kind == 6 {
                                    pairs.push((field, Maker::Code(target)));
                                }
                            }
                        }
                        _ => {}
                    }
                    at += size;
                }
            }
            let named = class.methods.iter().any(|one| one.name == "<init>" && context(&one.desc));
            if named {
                let mut id = plain(short(&class.name));
                for word in ["renderer", "render", "entity"] {
                    id = id.replace(word, "");
                }
                self.makers.entry(id).or_insert(Maker::Class(class.name.clone()));
            }
        }
        let mut ids: HashMap<String, String> = HashMap::new();
        let mut owners = HashSet::new();
        for (field, _) in &pairs {
            if owners.insert(field.owner.clone()) {
                if let Some(class) = self.class(&field.owner) {
                    ids.extend(fields_by_id(&class));
                }
            }
        }
        for (field, maker) in pairs {
            self.makers.insert(plain(&field.name), maker.clone());
            if let Some(id) = ids.get(&format!("{}.{}", field.owner, field.name)) {
                self.makers.insert(plain(id), maker);
            }
        }
    }

    fn picture(&mut self, space: &str, id: &str, renderer: &str) -> Option<String> {
        let mut found = Vec::new();
        let mut now = renderer.to_string();
        for _ in 0..4 {
            let Some(class) = self.class(&now) else { break };
            for text in class.strings().filter(|one| one.contains("textures/") && one.ends_with(".png")) {
                let (own, path) = text.split_once(':').unwrap_or((space, text));
                let path = format!("assets/{own}/{path}");
                if self.names.contains(&path) && !found.contains(&path) {
                    found.push(path);
                }
            }
            if !found.is_empty() {
                break;
            }
            now = class.parent.clone();
        }
        if found.is_empty() {
            let folder = format!("assets/{space}/textures/entity/");
            let inside = format!("/{id}/");
            found = self
                .names
                .iter()
                .filter(|one| one.starts_with(&folder) && one.ends_with(".png"))
                .filter(|one| {
                    one.contains(&inside)
                        || short(one).starts_with(id)
                        || (id.len() > 3 && id.starts_with(short(one).trim_end_matches(".png")))
                })
                .cloned()
                .collect();
            found.sort();
        }
        let stem = |path: &str| short(path).trim_end_matches(".png").to_string();
        let score = |path: &String| {
            let name = stem(path);
            let extra = EXTRA.iter().any(|word| name.split('_').any(|one| one == *word) && !id.contains(word));
            (name != id, extra)
        };
        found.into_iter().min_by_key(score)
    }

    fn mob(&mut self, space: &str, id: &str) -> Option<ModMob> {
        let maker = self.makers.get(&plain(id))?.clone();
        let mut machine = Machine::new(self);
        machine.choice = usize::from(id.ends_with("_part")) * 2;
        let renderer = match maker {
            Maker::Class(class) => machine.build(&class).map(|_| class),
            Maker::Code(code) => {
                let args = args_of(&code.desc).0.iter().map(|_| Val::Unknown).collect();
                match machine.run(&code.owner, &code.name, &code.desc, args, 0) {
                    Val::Thing(at) => {
                        let class = machine.things[at].class.clone();
                        machine.build(&class).map(|_| class)
                    }
                    _ => None,
                }
            }
        }?;
        let (shape, like) = drawn(&machine);
        let picture = self.picture(space, id, &renderer)?;
        if shape.is_empty() && like.is_empty() {
            return None;
        }
        let bytes = self.zip.bytes(&picture).filter(|one| one.len() <= MOST_PICTURE)?;
        let skin = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
        Some(ModMob { shape, like, skin })
    }
}

fn drawn<C: Classes>(machine: &Machine<C>) -> (String, String) {
    let things = &machine.things;
    let own = |owner: usize| -> Vec<usize> {
        let mine = |at: &usize| things[*at].part.as_ref().is_some_and(|one| one.owner == Some(owner) && !one.kept);
        (0..things.len()).filter(mine).collect()
    };
    let full = |at: &usize| things[*at].part.as_ref().is_some_and(|one| !one.cubes.is_empty() || !one.kids.is_empty());
    let models = machine.main.into_iter().chain(0..things.len());
    for model in models {
        let mut roots: Vec<usize> = own(model).into_iter().filter(full).collect();
        let mut wide = things[model].fields.get("texWidth").or_else(|| things[model].fields.get("textureWidth")).cloned();
        if let (true, Some(Val::Thing(layer))) = (roots.is_empty(), things[model].fields.get("#layer")) {
            if let Some(Val::Text(like)) = things[*layer].fields.get("like") {
                return (String::new(), like.to_string());
            }
            roots = Some(*layer).filter(full).into_iter().collect();
            wide = things[*layer].fields.get("texWidth").cloned();
        }
        if roots.is_empty() {
            continue;
        }
        let wide = match wide {
            Some(Val::Int(one)) if one > 0 => one,
            _ => 64,
        };
        let mut left = MOST_NODES;
        let kids: Vec<serde_json::Value> = roots.iter().filter_map(|one| node(machine, *one, false, 0, &mut left)).collect();
        if !kids.is_empty() {
            return (serde_json::json!({ "wide": wide, "root": { "kids": kids } }).to_string(), String::new());
        }
    }
    (String::new(), String::new())
}

fn swing_of(name: &str, x: f32) -> i32 {
    let name = snake(name);
    let words: Vec<&str> = name.split(['_', ' ']).collect();
    let has = |list: &[&str]| list.iter().any(|one| words.contains(one));
    let leg = words.iter().any(|one| one.trim_end_matches(|one: char| one.is_ascii_digit()) == "leg");
    if !leg && !has(&["arm"]) || x == 0.0 {
        return 0;
    }
    let left = if has(&["left"]) {
        true
    } else if has(&["right"]) {
        false
    } else {
        x > 0.0
    };
    if left == has(&["front", "fore", "arm"]) {
        1
    } else {
        -1
    }
}

fn node<C: Classes>(machine: &Machine<C>, at: usize, moving: bool, depth: u32, left: &mut usize) -> Option<serde_json::Value> {
    if depth > 40 || *left == 0 {
        return None;
    }
    *left -= 1;
    let part = machine.things[at].part.as_ref()?;
    let swing = if moving { 0 } else { swing_of(&part.name, part.at[0]) };
    let kids: Vec<serde_json::Value> =
        part.kids.iter().filter_map(|one| node(machine, *one, moving || swing != 0, depth + 1, left)).collect();
    if kids.is_empty() && part.cubes.is_empty() {
        return None;
    }
    let mut out = serde_json::json!({ "at": part.at, "turn": part.turn, "cubes": part.cubes, "kids": kids });
    if swing != 0 {
        out["swing"] = swing.into();
    }
    Some(out)
}

fn libraries(mods: &[PathBuf], spaces: &HashSet<&str>) -> Vec<(HashSet<String>, Library)> {
    let mut out = Vec::new();
    for path in mods {
        let Some(outer) = Library::open(path, None) else { continue };
        let inner: Vec<String> =
            outer.names.iter().filter(|name| name.starts_with("META-INF/") && name.ends_with(".jar")).cloned().collect();
        let nested = inner.iter().filter_map(|name| Library::open(path, Some(name)));
        for one in std::iter::once(outer).chain(nested) {
            let mine: HashSet<String> = spaces.iter().filter(|space| one.holds(space)).map(|space| (*space).to_string()).collect();
            if !mine.is_empty() {
                out.push((mine, one));
            }
        }
    }
    out
}

pub fn mod_mobs(mods: &ModJars, kinds: &[String]) -> HashMap<String, ModMob> {
    let mut out = HashMap::new();
    let mut wanted: Vec<(&String, &str, &str)> = Vec::new();
    {
        let kept = KEPT.locked();
        for kind in kinds {
            let Some((space, id)) = kind.split_once(':').filter(|(space, id)| *space != "minecraft" && is_id(id)) else { continue };
            match kept.iter().find(|(key, _)| *key == format!("{}|{kind}", mods.stamp)) {
                Some((_, found)) => out.extend(found.clone().map(|one| (kind.clone(), one))),
                None => wanted.push((kind, space, id)),
            }
        }
    }
    if wanted.is_empty() {
        return out;
    }
    let spaces: HashSet<&str> = wanted.iter().map(|one| one.1).collect();
    let mut shelves = libraries(&mods.jars, &spaces);
    for (_, one) in &mut shelves {
        one.learn();
    }
    let mut kept = KEPT.locked();
    for (kind, space, id) in wanted {
        let found = shelves.iter_mut().filter(|(mine, _)| mine.contains(space)).find_map(|(_, one)| one.mob(space, id));
        kept.push((format!("{}|{kind}", mods.stamp), found.clone()));
        out.extend(found.map(|one| (kind.clone(), one)));
    }
    let extra = kept.len().saturating_sub(MOST_KEPT);
    kept.drain(..extra);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swings_legs_in_step() {
        assert_eq!((swing_of("leftLeg", 2.0), swing_of("rightLeg", -2.0)), (-1, 1));
        assert_eq!((swing_of("left_front_leg", 2.0), swing_of("leftArm", 2.0)), (1, 1));
        assert_eq!((swing_of("body", 2.0), swing_of("leg1", -2.0), swing_of("elegant", 1.0)), (0, 1, 0));
    }

    #[test]
    #[ignore]
    fn reads_mobs_from_real_mods() {
        let Ok(folder) = std::env::var("SE_MODS") else { return };
        let jars: Vec<PathBuf> = std::fs::read_dir(folder)
            .unwrap()
            .flatten()
            .map(|one| one.path())
            .filter(|one| one.extension().is_some_and(|end| end == "jar"))
            .collect();
        let kinds: Vec<String> = std::env::var("SE_KINDS").unwrap_or_default().split(',').map(str::to_string).collect();
        let started = std::time::Instant::now();
        let found = mod_mobs(&ModJars { jars, stamp: "x".into(), waiting: false }, &kinds);
        println!("{} of {} in {:?}", found.len(), kinds.len(), started.elapsed());
        for kind in &kinds {
            match found.get(kind) {
                Some(one) => println!("{kind} shape {} like {:?} skin {}", one.shape.len(), one.like, one.skin.len()),
                None => println!("{kind} MISSING"),
            }
        }
        if let Ok(path) = std::env::var("SE_OUT") {
            std::fs::write(path, serde_json::to_string(&found).unwrap()).unwrap();
        }
    }
}
