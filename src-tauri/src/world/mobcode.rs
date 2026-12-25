use std::collections::HashMap;
use std::rc::Rc;

use super::classfile::{args_of, step, Class, Const, Member};

const MOST_STEPS: u32 = 3_000_000;
const MOST_THINGS: usize = 60_000;
const MOST_DEPTH: u32 = 24;

pub trait Classes {
    fn class(&mut self, name: &str) -> Option<Rc<Class>>;
    fn layer(&mut self, field: &str) -> Option<Member>;
}

#[derive(Clone, Debug)]
pub enum Val {
    Int(i32),
    Float(f32),
    Long(i64),
    Double(f64),
    Text(Rc<str>),
    Thing(usize),
    Field(Rc<str>),
    Null,
    Unknown,
    Wide,
}

#[derive(Clone, Debug, Default)]
pub struct Part {
    pub name: String,
    pub at: [f32; 3],
    pub turn: [f32; 3],
    pub cubes: Vec<[f32; 10]>,
    pub kids: Vec<usize>,
    pub kept: bool,
    pub owner: Option<usize>,
    uv: [f32; 2],
    mirror: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Thing {
    pub class: String,
    pub fields: HashMap<String, Val>,
    pub part: Option<Part>,
    list: Option<Vec<Val>>,
    grow: f32,
}

pub struct Machine<'a, C: Classes> {
    pub classes: &'a mut C,
    pub things: Vec<Thing>,
    pub baked: Vec<usize>,
    pub main: Option<usize>,
    pub watched: Option<(usize, String)>,
    pub choice: usize,
    statics: HashMap<String, Val>,
    begun: Vec<String>,
    steps: u32,
}

fn short(name: &str) -> &str {
    name.rsplit(['/', '$']).next().unwrap_or(name)
}

pub fn snake(name: &str) -> String {
    let mut out = String::new();
    for one in name.chars() {
        if one.is_ascii_uppercase() && !out.is_empty() {
            out.push('_');
        }
        out.push(one.to_ascii_lowercase());
    }
    out
}

fn is_box(name: &str) -> bool {
    let plain = short(name);
    ["ModelBox", "ModelRenderer", "ModelPart"].iter().any(|one| plain.ends_with(one)) || plain == "class_630"
}

fn is_kind(name: &str, plain: &str, code: &str) -> bool {
    let found = short(name);
    found == plain || found == code
}

fn float(value: &Val) -> f32 {
    match value {
        Val::Int(one) => *one as f32,
        Val::Float(one) => *one,
        Val::Long(one) => *one as f32,
        Val::Double(one) => *one as f32,
        _ => 0.0,
    }
}

fn double(value: &Val) -> Option<f64> {
    match value {
        Val::Int(one) => Some(f64::from(*one)),
        Val::Float(one) => Some(f64::from(*one)),
        Val::Long(one) => Some(*one as f64),
        Val::Double(one) => Some(*one),
        _ => None,
    }
}

fn blank(kind: &str) -> Val {
    match kind {
        "J" | "D" => Val::Wide,
        _ => Val::Unknown,
    }
}

fn is_wide(value: &Val) -> bool {
    matches!(value, Val::Long(_) | Val::Double(_) | Val::Wide)
}

fn spot(name: &str) -> Option<(bool, usize)> {
    Some(match name {
        "x" | "rotationPointX" => (false, 0),
        "y" | "rotationPointY" => (false, 1),
        "z" | "rotationPointZ" => (false, 2),
        "xRot" | "rotateAngleX" => (true, 0),
        "yRot" | "rotateAngleY" => (true, 1),
        "zRot" | "rotateAngleZ" => (true, 2),
        _ => return None,
    })
}

impl<'a, C: Classes> Machine<'a, C> {
    pub fn new(classes: &'a mut C) -> Self {
        Machine {
            classes,
            things: Vec::new(),
            baked: Vec::new(),
            main: None,
            watched: None,
            choice: 0,
            statics: HashMap::new(),
            begun: Vec::new(),
            steps: 0,
        }
    }

    pub fn make(&mut self, class: &str) -> usize {
        let part = is_box(class).then(Part::default);
        self.things.push(Thing { class: class.into(), part, ..Thing::default() });
        self.things.len() - 1
    }

    fn part(&mut self, value: &Val) -> Option<&mut Part> {
        match value {
            Val::Thing(at) => self.things.get_mut(*at)?.part.as_mut(),
            _ => None,
        }
    }

    pub fn build(&mut self, class: &str) -> Option<usize> {
        let found = self.classes.class(class)?;
        let maker = found.methods.iter().filter(|one| one.name == "<init>").max_by_key(|one| {
            let context = one.desc.contains("EntityRendererProvider")
                || one.desc.contains("class_5617")
                || one.desc.contains("class_5614")
                || one.desc.contains("EntityRenderDispatcher");
            (context, std::cmp::Reverse(one.desc.len()))
        })?;
        self.begin(class);
        let at = self.make(class);
        self.watched = Some((at, class.to_string()));
        let mut args = vec![Val::Thing(at)];
        args.extend(args_of(&maker.desc).0.into_iter().map(blank));
        let desc = maker.desc.clone();
        self.run(class, "<init>", &desc, args, 0);
        Some(at)
    }

    fn begin(&mut self, class: &str) {
        if self.begun.iter().any(|one| one == class) {
            return;
        }
        self.begun.push(class.to_string());
        self.run(class, "<clinit>", "()V", Vec::new(), 1);
    }

    fn find(&mut self, class: &str, name: &str, desc: &str) -> Option<(Rc<Class>, usize)> {
        let mut now = class.to_string();
        for _ in 0..12 {
            let found = self.classes.class(&now)?;
            if let Some(at) = found.methods.iter().position(|one| one.name == name && one.desc == desc && !one.code.is_empty()) {
                return Some((found, at));
            }
            now = found.parent.clone();
        }
        None
    }

    pub fn run(&mut self, class: &str, name: &str, desc: &str, args: Vec<Val>, depth: u32) -> Val {
        let back = blank(args_of(desc).1);
        if depth > MOST_DEPTH {
            return back;
        }
        let Some((found, at)) = self.find(class, name, desc) else { return back };
        self.walk(&found, at, args, depth).unwrap_or(back)
    }

    fn bake(&mut self, field: &Val) -> Val {
        let Val::Field(field) = field else { return Val::Unknown };
        let maker = self.classes.layer(field);
        let made = maker.as_ref().map(|one| self.run(&one.owner, &one.name, &one.desc, Vec::new(), 2));
        let root = match made {
            Some(Val::Thing(at)) => match self.things[at].fields.get("root") {
                Some(Val::Thing(root)) => Some(*root),
                _ => None,
            },
            _ => None,
        };
        let root = root.or_else(|| {
            let (owner, name) = field.rsplit_once('.')?;
            let like = match maker.filter(|one| one.owner.starts_with("net/minecraft/")) {
                Some(maker) => snake(short(&maker.owner).trim_end_matches("Model")),
                None if short(owner) == "ModelLayers" => name.to_ascii_lowercase(),
                None => return None,
            };
            let at = self.make("ModelPart");
            self.things[at].fields.insert("like".into(), Val::Text(like.into()));
            Some(at)
        });
        match root {
            Some(root) => {
                self.baked.push(root);
                Val::Thing(root)
            }
            None => Val::Unknown,
        }
    }

    fn on_box(&mut self, call: &Member, me: &Val, args: &[Val]) -> Option<Val> {
        let Val::Thing(at) = me else { return None };
        let (kinds, back) = args_of(&call.desc);
        let same = || if back == "V" { Val::Null } else { me.clone() };
        let floats: Vec<f32> =
            args.iter().zip(&kinds).filter(|(_, kind)| **kind == "F" || **kind == "D").map(|(one, _)| float(one)).collect();
        let ints: Vec<f32> = args.iter().zip(&kinds).filter(|(_, kind)| **kind == "I").map(|(one, _)| float(one)).collect();
        let grown = args.iter().find_map(|one| match one {
            Val::Thing(at) if is_kind(&self.things[*at].class, "CubeDeformation", "class_5605") => Some(self.things[*at].grow),
            _ => None,
        });
        let flag = args.iter().zip(&kinds).find(|(_, kind)| **kind == "Z").map(|(one, _)| float(one) != 0.0);
        if call.name == "<init>" {
            let part = self.things[*at].part.as_mut()?;
            part.owner = args.iter().find_map(|one| if let Val::Thing(owner) = one { Some(*owner) } else { None });
            if let Some(Val::Text(name)) = args.iter().find(|one| matches!(one, Val::Text(_))) {
                part.name = name.to_string();
            }
            if ints.len() >= 2 {
                part.uv = [ints[ints.len() - 2], ints[ints.len() - 1]];
            }
            return Some(Val::Null);
        }
        let part = self.things[*at].part.as_mut()?;
        let named = |list: &[&str]| list.contains(&call.name.as_str());
        if call.name == "addBox" || (floats.len() >= 6 && back == format!("L{};", call.owner)) {
            let mut uv = part.uv;
            let mut size = [0.0; 6];
            let mut grow = grown.unwrap_or(0.0);
            if floats.len() >= 6 {
                size.copy_from_slice(&floats[..6]);
                grow += floats.get(6).copied().filter(|_| grown.is_none()).unwrap_or(0.0);
                if ints.len() >= 2 {
                    uv = [ints[0], ints[1]];
                }
            } else if floats.len() >= 3 && ints.len() >= 3 {
                size[..3].copy_from_slice(&floats[..3]);
                size[3..].copy_from_slice(&ints[..3]);
                grow += floats.get(3).copied().unwrap_or(0.0);
                if ints.len() >= 5 {
                    uv = [ints[3], ints[4]];
                    part.uv = uv;
                }
            } else {
                return Some(same());
            }
            let mirror = flag.unwrap_or(part.mirror);
            let [x, y, z, w, h, d] = size;
            part.cubes.push([uv[0], uv[1], x, y, z, w, h, d, grow, f32::from(u8::from(mirror))]);
            return Some(same());
        }
        if named(&["setTextureOffset", "texOffs"])
            || (kinds == ["I", "I"] && back == format!("L{};", call.owner) && !call.name.contains("Size"))
        {
            part.uv = [ints[0], ints[1]];
        } else if named(&["setRotationPoint", "setPos"]) && floats.len() == 3 {
            part.at.copy_from_slice(&floats);
        } else if named(&["setRotateAngle", "setRotation", "setRotationAngle"]) && floats.len() == 3 {
            part.turn.copy_from_slice(&floats);
        } else if call.name == "mirror" || (kinds == ["Z"] && short(&call.owner) == "CubeListBuilder") {
            part.mirror = flag.unwrap_or(true);
        } else if call.name == "addChild" {
            if let Some(Val::Thing(kid)) = args.first().filter(|one| matches!(one, Val::Thing(kid) if kid != at)) {
                if !part.kids.contains(kid) {
                    part.kids.push(*kid);
                }
                if let Some(kid) = self.things[*kid].part.as_mut() {
                    kid.kept = true;
                }
            }
        } else if back == "V" || back == format!("L{};", call.owner) {
            return Some(same());
        } else {
            return Some(blank(back));
        }
        Some(same())
    }

    fn on_builder(&mut self, call: &Member, me: Option<&Val>, args: &[Val]) -> Option<Val> {
        let (kinds, back) = args_of(&call.desc);
        let floats: Vec<f32> = args.iter().map(float).collect();
        if is_kind(&call.owner, "CubeListBuilder", "class_5606") {
            let Some(me) = me else {
                let at = self.make(&call.owner);
                self.things[at].part = Some(Part::default());
                return Some(Val::Thing(at));
            };
            if kinds.is_empty() && back.ends_with("CubeListBuilder;") || kinds.is_empty() && back.ends_with("class_5606;") {
                self.part(me)?.mirror = true;
                return Some(me.clone());
            }
            if kinds == ["Z"] {
                self.part(me)?.mirror = floats[0] != 0.0;
                return Some(me.clone());
            }
            return self.on_box(call, me, args);
        }
        if is_kind(&call.owner, "PartPose", "class_5603") {
            if me.is_some() {
                return Some(me?.clone());
            }
            let at = self.make(&call.owner);
            let mut pose = Part::default();
            let turning = ["rotation", "method_32092", "m_171430_"].contains(&call.name.as_str());
            if floats.len() == 6 {
                pose.at.copy_from_slice(&floats[..3]);
                pose.turn.copy_from_slice(&floats[3..]);
            } else if floats.len() == 3 {
                if turning {
                    pose.turn.copy_from_slice(&floats)
                } else {
                    pose.at.copy_from_slice(&floats)
                }
            }
            self.things[at].part = Some(pose);
            return Some(Val::Thing(at));
        }
        if is_kind(&call.owner, "CubeDeformation", "class_5605") {
            if call.name == "<init>" {
                if let Some(Val::Thing(at)) = me {
                    self.things[*at].grow = floats.first().copied().unwrap_or(0.0);
                }
                return Some(Val::Null);
            }
            let was = match me {
                Some(Val::Thing(at)) => self.things[*at].grow,
                _ => 0.0,
            };
            let at = self.make(&call.owner);
            self.things[at].grow = was + floats.first().copied().unwrap_or(0.0);
            return Some(Val::Thing(at));
        }
        if is_kind(&call.owner, "PartDefinition", "class_5610") {
            let me = me?;
            if kinds.len() == 3 {
                let (Val::Text(name), Some(cubes)) = (&args[0], self.part(&args[1]).cloned()) else { return Some(Val::Unknown) };
                let pose = self.part(&args[2]).cloned().unwrap_or_default();
                let at = self.make(&call.owner);
                self.things[at].part =
                    Some(Part { name: name.to_string(), at: pose.at, turn: pose.turn, cubes: cubes.cubes, kept: true, ..Part::default() });
                self.link(me, name, at);
                return Some(Val::Thing(at));
            }
            if let (1, Some(Val::Text(name)), Val::Thing(at)) = (kinds.len(), args.first(), me) {
                if let Some(found) = self.things[*at].fields.get(&**name) {
                    return Some(found.clone());
                }
            }
            return Some(blank(back));
        }
        if is_kind(&call.owner, "MeshDefinition", "class_5609") {
            let Some(Val::Thing(at)) = me else { return Some(Val::Unknown) };
            if let Some(root) = self.things[*at].fields.get("root") {
                return Some(root.clone());
            }
            let root = self.make("PartDefinition");
            self.things[root].part = Some(Part::default());
            self.things[*at].fields.insert("root".into(), Val::Thing(root));
            return Some(if call.name == "<init>" { Val::Null } else { Val::Thing(root) });
        }
        if is_kind(&call.owner, "LayerDefinition", "class_5607") && kinds.len() == 3 {
            let at = self.make(&call.owner);
            if let Val::Thing(mesh) = args[0] {
                if let Some(root) = self.things[mesh].fields.get("root").cloned() {
                    if let Val::Thing(root) = root {
                        self.things[root].fields.insert("texWidth".into(), args[1].clone());
                    }
                    self.things[at].fields.insert("root".into(), root);
                }
            }
            return Some(Val::Thing(at));
        }
        None
    }

    fn link(&mut self, me: &Val, name: &str, at: usize) {
        let Val::Thing(me) = me else { return };
        let was = self.things[*me].fields.insert(name.into(), Val::Thing(at));
        if let Some(part) = self.things[*me].part.as_mut() {
            if let Some(Val::Thing(was)) = was {
                part.kids.retain(|one| *one != was);
            }
            part.kids.push(at);
        }
    }

    fn call(&mut self, call: &Member, me: Option<Val>, args: Vec<Val>, exact: bool, depth: u32) -> Val {
        let (kinds, back) = args_of(&call.desc);
        if let Some((watched, _)) = self.watched.as_ref().filter(|_| exact && call.name == "<init>" && self.main.is_none()) {
            if matches!(&me, Some(Val::Thing(at)) if at == watched) && !args.is_empty() {
                self.main = args.iter().find_map(|one| match one {
                    Val::Thing(at) if self.things[*at].part.is_none() => Some(*at),
                    _ => None,
                });
            }
        }
        if back.ends_with("ModelPart;") || back.ends_with("class_630;") {
            if let Some(field) = args.iter().find(|one| matches!(one, Val::Field(_))) {
                return self.bake(field);
            }
        }
        if let Some(me) = me.as_ref().filter(|_| is_box(&call.owner)) {
            if let Some(found) = self.on_box(call, me, &args) {
                return found;
            }
        }
        if let Some(found) = self.on_builder(call, me.as_ref(), &args) {
            return found;
        }
        if let (None, "D" | "F") = (&me, back) {
            let first = args.first().and_then(double);
            let found = first.and_then(|one| {
                Some(match call.name.as_str() {
                    "toRadians" => one.to_radians(),
                    "toDegrees" => one.to_degrees(),
                    "sin" => one.sin(),
                    "cos" => one.cos(),
                    "sqrt" => one.sqrt(),
                    "abs" => one.abs(),
                    _ => return None,
                })
            });
            if let Some(found) = found {
                return if back == "D" { Val::Double(found) } else { Val::Float(found as f32) };
            }
        }
        let class = match &me {
            Some(Val::Thing(at)) if !exact => self.things[*at].class.clone(),
            _ => call.owner.clone(),
        };
        if let (Some(Val::Thing(at)), "<init>") = (&me, call.name.as_str()) {
            let layer = args.iter().find(|one| matches!(one, Val::Thing(part) if self.baked.contains(part))).cloned();
            if let Some(layer) = layer {
                self.things[*at].fields.entry("#layer".into()).or_insert(layer);
            }
        }
        let mut all = Vec::with_capacity(args.len() + 1);
        all.extend(me);
        all.extend(args);
        debug_assert!(all.len() >= kinds.len());
        self.run(&class, &call.name, &call.desc, all, depth + 1)
    }

    fn read_field(&mut self, class: &Class, at: u16) -> Option<Val> {
        let field = class.member(at)?;
        let key = format!("{}.{}", field.owner, field.name);
        if self.watched.as_ref().is_some_and(|(_, one)| *one == field.owner) || self.begun.contains(&field.owner) {
            self.begin(&field.owner.clone());
        }
        if let Some(found) = self.statics.get(&key) {
            return Some(found.clone());
        }
        if is_kind(&field.owner, "PartPose", "class_5603") {
            let at = self.make(&field.owner);
            self.things[at].part = Some(Part::default());
            return Some(Val::Thing(at));
        }
        if is_kind(&field.owner, "CubeDeformation", "class_5605") {
            return Some(Val::Thing(self.make(&field.owner)));
        }
        Some(match field.desc.as_str() {
            "F" | "D" if field.name == "PI" => Val::Float(std::f32::consts::PI),
            "J" | "D" => Val::Wide,
            one if one.starts_with('L') => Val::Field(key.into()),
            _ => Val::Unknown,
        })
    }

    fn get(&mut self, field: &Member, me: &Val) -> Val {
        if let (Some((turn, axis)), Some(part)) = (spot(&field.name), self.part(me)) {
            return Val::Float(if turn { part.turn[axis] } else { part.at[axis] });
        }
        let Val::Thing(at) = me else { return blank(&field.desc) };
        match self.things[*at].fields.get(&field.name) {
            Some(found) => found.clone(),
            None => match field.desc.as_str() {
                "J" | "D" => Val::Wide,
                "I" | "Z" => Val::Int(0),
                "F" => Val::Float(0.0),
                _ => Val::Unknown,
            },
        }
    }

    fn put(&mut self, field: &Member, me: &Val, value: Val) {
        if let Some(part) = self.part(me) {
            if let Some((turn, axis)) = spot(&field.name) {
                if turn {
                    part.turn[axis] = float(&value);
                } else {
                    part.at[axis] = float(&value);
                }
                return;
            }
            if field.name == "mirror" {
                part.mirror = float(&value) != 0.0;
                return;
            }
        }
        if let Some(part) = self.part(&value) {
            part.name.clone_from(&field.name);
        }
        if let Val::Thing(at) = me {
            self.things[*at].fields.insert(field.name.clone(), value);
        }
    }

    fn walk(&mut self, class: &Class, method: usize, args: Vec<Val>, depth: u32) -> Option<Val> {
        let method = &class.methods[method];
        let code = &method.code[..];
        let mut locals = vec![Val::Unknown; 256];
        let mut slot = 0;
        for one in args {
            let wide = is_wide(&one);
            *locals.get_mut(slot)? = one;
            slot += if wide { 2 } else { 1 };
        }
        let mut stack: Vec<Val> = Vec::new();
        let mut doubts: HashMap<usize, u32> = HashMap::new();
        let mut at = 0usize;
        let byte = |at: usize| code.get(at).copied();
        let short = |at: usize| Some(u16::from_be_bytes([byte(at)?, byte(at + 1)?]));
        let int = |at: usize| Some(i32::from_be_bytes(code.get(at..at + 4)?.try_into().ok()?));
        loop {
            self.steps += 1;
            if self.steps > MOST_STEPS || self.things.len() > MOST_THINGS || stack.len() > 512 {
                return None;
            }
            let op = byte(at)?;
            let mut next = at + step(code, at)?;
            let jump = |by: i32| usize::try_from(at as i64 + i64::from(by)).ok();
            match op {
                0x00 => {}
                0x01 => stack.push(Val::Null),
                0x02..=0x08 => stack.push(Val::Int(i32::from(op) - 3)),
                0x09 | 0x0a => stack.push(Val::Long(i64::from(op - 9))),
                0x0b..=0x0d => stack.push(Val::Float(f32::from(op - 11))),
                0x0e | 0x0f => stack.push(Val::Double(f64::from(op - 14))),
                0x10 => stack.push(Val::Int(i32::from(byte(at + 1)? as i8))),
                0x11 => stack.push(Val::Int(i32::from(short(at + 1)? as i16))),
                0x12..=0x14 => {
                    let which = if op == 0x12 { u16::from(byte(at + 1)?) } else { short(at + 1)? };
                    stack.push(match class.pool.get(which as usize)? {
                        Const::Int(one) => Val::Int(*one),
                        Const::Float(one) => Val::Float(*one),
                        Const::Long(one) => Val::Long(*one),
                        Const::Double(one) => Val::Double(*one),
                        Const::Str(_) => Val::Text(class.text(which)?.into()),
                        _ => Val::Unknown,
                    });
                }
                0x15..=0x19 => stack.push(locals.get(byte(at + 1)? as usize)?.clone()),
                0x1a..=0x2d => stack.push(locals[((op - 0x1a) % 4) as usize].clone()),
                0x2e..=0x35 => {
                    let (index, list) = (stack.pop()?, stack.pop()?);
                    let found = match (&index, &list) {
                        (Val::Int(index), Val::Thing(list)) => {
                            self.things[*list].list.as_ref().and_then(|list| list.get(usize::try_from(*index).ok()?).cloned())
                        }
                        _ => None,
                    };
                    stack.push(found.unwrap_or(if matches!(op, 0x2f | 0x31) { Val::Wide } else { Val::Unknown }));
                }
                0x36..=0x3a => *locals.get_mut(byte(at + 1)? as usize)? = stack.pop()?,
                0x3b..=0x4e => locals[((op - 0x3b) % 4) as usize] = stack.pop()?,
                0x4f..=0x56 => {
                    let (value, index, list) = (stack.pop()?, stack.pop()?, stack.pop()?);
                    if let (Val::Int(index), Val::Thing(list)) = (index, list) {
                        let slot = self.things[list].list.as_mut().and_then(|list| list.get_mut(usize::try_from(index).ok()?));
                        if let Some(slot) = slot {
                            *slot = value;
                        }
                    }
                }
                0x57 => drop(stack.pop()?),
                0x58 => {
                    if !is_wide(&stack.pop()?) {
                        stack.pop()?;
                    }
                }
                0x59..=0x5e => {
                    let pair = op >= 0x5c && !is_wide(stack.last()?);
                    let count = if pair { 2 } else { 1 };
                    let top = stack.split_off(stack.len().checked_sub(count)?);
                    let under = match (op - 0x59) % 3 {
                        0 => 0,
                        1 => 1,
                        _ if is_wide(stack.last()?) => 1,
                        _ => 2,
                    };
                    let place = stack.len().checked_sub(under)?;
                    stack.splice(place..place, top.clone());
                    stack.extend(top);
                }
                0x5f => {
                    let last = stack.len().checked_sub(2)?;
                    stack.swap(last, last + 1);
                }
                0x60..=0x73 => {
                    let (b, a) = (stack.pop()?, stack.pop()?);
                    stack.push(sum((op - 0x60) / 4, &a, &b).unwrap_or(if op % 4 % 2 == 1 { Val::Wide } else { Val::Unknown }));
                }
                0x74..=0x77 => {
                    let one = stack.pop()?;
                    stack.push(match one {
                        Val::Int(one) => Val::Int(one.wrapping_neg()),
                        Val::Float(one) => Val::Float(-one),
                        Val::Long(one) => Val::Long(one.wrapping_neg()),
                        Val::Double(one) => Val::Double(-one),
                        other => other,
                    });
                }
                0x78..=0x83 => {
                    let (b, a) = (stack.pop()?, stack.pop()?);
                    stack.push(match (&a, &b) {
                        (Val::Int(a), Val::Int(b)) => Val::Int(match op {
                            0x78 => a.wrapping_shl(*b as u32),
                            0x7a => a.wrapping_shr(*b as u32),
                            0x7c => (*a as u32).wrapping_shr(*b as u32) as i32,
                            0x7e => a & b,
                            0x80 => a | b,
                            _ => a ^ b,
                        }),
                        _ => {
                            if op % 2 == 1 {
                                Val::Wide
                            } else {
                                Val::Unknown
                            }
                        }
                    });
                }
                0x84 => {
                    let slot = locals.get_mut(byte(at + 1)? as usize)?;
                    if let Val::Int(one) = slot {
                        *one = one.wrapping_add(i32::from(byte(at + 2)? as i8));
                    }
                }
                0x85..=0x93 => {
                    let one = stack.pop()?;
                    let to = match op {
                        0x85 | 0x8c | 0x8f => 'J',
                        0x87 | 0x8a | 0x8d => 'D',
                        0x86 | 0x89 | 0x90 => 'F',
                        _ => 'I',
                    };
                    stack.push(match (double(&one), to) {
                        (Some(one), 'J') => Val::Long(one as i64),
                        (Some(one), 'D') => Val::Double(one),
                        (Some(one), 'F') => Val::Float(one as f32),
                        (Some(one), _) => Val::Int(match op {
                            0x91 => i32::from(one as i32 as i8),
                            0x92 => i32::from(one as i32 as u16),
                            0x93 => i32::from(one as i32 as i16),
                            _ => one as i32,
                        }),
                        (None, 'J' | 'D') => Val::Wide,
                        _ => Val::Unknown,
                    });
                }
                0x94..=0x98 => {
                    let (b, a) = (double(&stack.pop()?), double(&stack.pop()?));
                    stack.push(match (a, b) {
                        (Some(a), Some(b)) => Val::Int(a.partial_cmp(&b).map_or(0, |one| one as i32)),
                        _ => Val::Unknown,
                    });
                }
                0x99..=0xa6 | 0xc6 | 0xc7 => {
                    let known = match op {
                        0x99..=0x9e => match stack.pop()? {
                            Val::Int(one) => Some(compare(op - 0x99, one, 0)),
                            _ => None,
                        },
                        0x9f..=0xa4 => match (stack.pop()?, stack.pop()?) {
                            (Val::Int(b), Val::Int(a)) => Some(compare(op - 0x9f, a, b)),
                            _ => None,
                        },
                        0xa5 | 0xa6 => match (stack.pop()?, stack.pop()?) {
                            (Val::Thing(b), Val::Thing(a)) => Some((a == b) == (op == 0xa5)),
                            _ => None,
                        },
                        _ => match stack.pop()? {
                            Val::Null => Some(op == 0xc6),
                            Val::Thing(_) | Val::Text(_) | Val::Field(_) => Some(op == 0xc7),
                            _ => None,
                        },
                    };
                    let go = known.unwrap_or_else(|| {
                        let seen = doubts.entry(at).or_default();
                        *seen += 1;
                        *seen > 1
                    });
                    if go {
                        next = jump(i32::from(short(at + 1)? as i16))?;
                    }
                }
                0xa7 => next = jump(i32::from(short(at + 1)? as i16))?,
                0xc8 => next = jump(int(at + 1)?)?,
                0xaa | 0xab => {
                    let start = (at + 4) & !3;
                    let key = stack.pop()?;
                    let mut by = int(start)?;
                    if let Val::Int(key) = key {
                        if op == 0xaa {
                            let (low, high) = (int(start + 4)?, int(start + 8)?);
                            if (low..=high).contains(&key) {
                                by = int(start + 12 + (key - low) as usize * 4)?;
                            }
                        } else {
                            let rows = usize::try_from(int(start + 4)?).ok()?;
                            for row in 0..rows {
                                if int(start + 8 + row * 8)? == key {
                                    by = int(start + 12 + row * 8)?;
                                }
                            }
                        }
                    }
                    if matches!(key, Val::Unknown) {
                        let (first, row, rows) = match op {
                            0xaa => (start + 12, 4, int(start + 8)?.checked_sub(int(start + 4)?)?.checked_add(1)?),
                            _ => (start + 12, 8, int(start + 4)?),
                        };
                        let last = usize::try_from(rows).ok()?.checked_sub(1)?;
                        by = int(first + self.choice.min(last) * row)?;
                    }
                    next = jump(by)?;
                }
                0xac..=0xb0 => return stack.pop(),
                0xb1 => return Some(Val::Null),
                0xb2 => {
                    let layer = class
                        .member(short(at + 1)?)
                        .filter(|one| one.desc.ends_with("/ModelLayerLocation;") || one.desc.ends_with("/class_5601;"));
                    let found = match layer {
                        Some(one) => Val::Field(format!("{}.{}", one.owner, one.name).into()),
                        None => self.read_field(class, short(at + 1)?)?,
                    };
                    stack.push(found);
                }
                0xb3 => {
                    let field = class.member(short(at + 1)?)?;
                    let value = stack.pop()?;
                    self.statics.insert(format!("{}.{}", field.owner, field.name), value);
                }
                0xb4 => {
                    let field = class.member(short(at + 1)?)?;
                    let me = stack.pop()?;
                    stack.push(self.get(&field, &me));
                }
                0xb5 => {
                    let field = class.member(short(at + 1)?)?;
                    let (value, me) = (stack.pop()?, stack.pop()?);
                    self.put(&field, &me, value);
                }
                0xb6..=0xb9 => {
                    let call = class.member(short(at + 1)?)?;
                    let (kinds, back) = args_of(&call.desc);
                    let args = stack.split_off(stack.len().checked_sub(kinds.len())?);
                    let me = if op == 0xb8 { None } else { Some(stack.pop()?) };
                    let found = self.call(&call, me, args, op == 0xb7 || op == 0xb8, depth);
                    if back != "V" {
                        stack.push(found);
                    }
                }
                0xba => {
                    let (kinds, back) = args_of(class.call_desc(short(at + 1)?)?);
                    stack.truncate(stack.len().checked_sub(kinds.len())?);
                    stack.push(blank(back));
                }
                0xbb => {
                    let made = self.make(class.class(short(at + 1)?)?);
                    stack.push(Val::Thing(made));
                }
                0xbc | 0xbd => {
                    let size = match stack.pop()? {
                        Val::Int(size) if (0..4096).contains(&size) => size as usize,
                        _ => 0,
                    };
                    let made = self.make("[");
                    self.things[made].list = Some(vec![if op == 0xbd { Val::Null } else { Val::Int(0) }; size]);
                    stack.push(Val::Thing(made));
                }
                0xbe => {
                    let list = stack.pop()?;
                    let size = match list {
                        Val::Thing(at) => self.things[at].list.as_ref().map(Vec::len),
                        _ => None,
                    };
                    stack.push(size.map_or(Val::Unknown, |size| Val::Int(size as i32)));
                }
                0xc0 => {}
                0xc1 => {
                    stack.pop()?;
                    stack.push(Val::Unknown);
                }
                0xc2 | 0xc3 => drop(stack.pop()?),
                0xc4 => {
                    let (inner, slot) = (byte(at + 1)?, short(at + 2)? as usize);
                    match inner {
                        0x15..=0x19 => stack.push(locals.get(slot)?.clone()),
                        0x36..=0x3a => *locals.get_mut(slot)? = stack.pop()?,
                        0x84 => {
                            if let Val::Int(one) = locals.get_mut(slot)? {
                                *one = one.wrapping_add(i32::from(short(at + 4)? as i16));
                            }
                        }
                        _ => return None,
                    }
                }
                0xc5 => {
                    stack.truncate(stack.len().checked_sub(byte(at + 3)? as usize)?);
                    stack.push(Val::Unknown);
                }
                _ => return None,
            }
            at = next;
        }
    }
}

fn compare(kind: u8, a: i32, b: i32) -> bool {
    match kind {
        0 => a == b,
        1 => a != b,
        2 => a < b,
        3 => a >= b,
        4 => a > b,
        _ => a <= b,
    }
}

fn sum(kind: u8, a: &Val, b: &Val) -> Option<Val> {
    let on = |a: f64, b: f64| match kind {
        0 => a + b,
        1 => a - b,
        2 => a * b,
        3 => a / b,
        _ => a % b,
    };
    let whole = |a: i64, b: i64| {
        Some(match kind {
            0 => a.wrapping_add(b),
            1 => a.wrapping_sub(b),
            2 => a.wrapping_mul(b),
            3 => a.checked_div(b)?,
            _ => a.checked_rem(b)?,
        })
    };
    Some(match (a, b) {
        (Val::Int(a), Val::Int(b)) => Val::Int(whole(i64::from(*a), i64::from(*b))? as i32),
        (Val::Long(a), Val::Long(b)) => Val::Long(whole(*a, *b)?),
        (Val::Float(a), Val::Float(b)) => Val::Float(on(f64::from(*a), f64::from(*b)) as f32),
        (Val::Double(a), Val::Double(b)) => Val::Double(on(*a, *b)),
        _ => return None,
    })
}
