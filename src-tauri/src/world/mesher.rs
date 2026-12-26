use super::textures::{BlockLook, LookBox, LookFace};
use std::collections::{HashMap, HashSet};
use std::f64::consts::FRAC_1_SQRT_2;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use super::blockview::{lands_of, DIG};
use crate::app::locks::LockExt;

const WATER: [&str; 2] = ["water", "bubble_column"];
const WET: [&str; 4] = ["kelp", "kelp_plant", "seagrass", "tall_seagrass"];
const JELLY: [&str; 4] = ["ice", "frosted_ice", "slime_block", "honey_block"];
const SEA: &str = "minecraft:water[level=0]";
const SEA_COLOR: u32 = 0x3f_76_e4;
const PLAIN_COLOR: u32 = 0x8a_8a_8a;
const INSET: f64 = 0.002;
const FULL_SKY: u8 = 0xf0;
const WATER_TOP: f32 = 0.89;
const SHADE: [f32; 6] = [0.6, 0.6, 1.0, 0.5, 0.8, 0.8];
const COVERED: f32 = 0.4;
pub const BLEND: usize = 2;
const DEEP_WATER: u32 = 0x1d_3f_86;
const DEEP_CAVE: u32 = 0x17_17_1b;
const SLAB: usize = 8;
const MOST_LANES: usize = 3;
const PARTS: usize = 6;
const INNER: usize = 3;
const WHOLE: i32 = 128;
const LOWEST: i32 = 2048;
const DEEP: u8 = 10;
const FROM_EDGE: u8 = 7;
const UNSEEN: u8 = u8::MAX;
const MOST_SHEETS: usize = 3800;
const FULL_BOOK: usize = MOST_SHAPES / 4 * 3;
const PANES: usize = 15;
const WIDE: usize = 8;
const NORMALS: [[i32; 3]; 6] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const MOST_SHAPES: usize = 1 << 20;
const FLIPPED: u32 = 1 << 28;
const STRAIGHT: [usize; 4] = [0, 1, 2, 3];

pub struct Ground<'a> {
    pub width: usize,
    pub height: usize,
    pub depth: usize,
    pub corner: [i32; 3],
    pub chunks: &'a [(i32, i32)],
    pub radius: usize,
    pub names: &'a [String],
    pub colors: &'a [u32],
    pub tints: &'a [u32],
    pub columns: &'a [u8],
    pub cells: &'a [u16],
    pub light: &'a [u8],
}

pub struct Looks<'a> {
    pub looks: &'a HashMap<String, BlockLook>,
    pub files: &'a HashMap<String, String>,
    pub joined: bool,
    pub keep: bool,
}

pub type Quad = [u32; 6];
pub type Shape = [f32; 24];

#[derive(Default)]
pub struct Piece {
    pub spot: (i32, i32),
    pub parts: [Part; PARTS],
}

#[derive(Default)]
pub struct Part {
    pub quads: Vec<Quad>,
    pub sides: Vec<Side>,
    pub bounds: [f32; 6],
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Side {
    way: usize,
    quads: usize,
    edge: f32,
}

pub struct Book {
    pub serial: u64,
    pub look: String,
    shapes: Shapes,
    sheets: Sheets,
    kinds: HashMap<String, Arc<Kind>>,
    plains: HashMap<String, usize>,
    base: u32,
}

impl Book {
    pub fn new(look: &str) -> Book {
        Book::kept(look, Vec::new(), Vec::new())
    }

    pub fn kept(look: &str, shapes: Vec<Shape>, sheets: Vec<String>) -> Book {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let mut book = Book {
            serial: NEXT.fetch_add(1, Ordering::Relaxed),
            look: look.to_string(),
            shapes: Shapes::default(),
            sheets: Sheets::default(),
            kinds: HashMap::new(),
            plains: HashMap::new(),
            base: 0,
        };
        for shape in shapes {
            book.shapes.known.entry(shape.map(f32::to_bits)).or_insert(book.shapes.list.len() as u32);
            book.shapes.list.push(shape);
        }
        for name in sheets {
            book.sheets.names.push(name.clone());
            book.sheets.known.entry(name).or_insert(book.sheets.names.len() as u16);
        }
        let square = [0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
        book.base = book.shapes.add(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0], &square, &[0.0, 1.0, 0.0]);
        book
    }

    pub fn full(&self) -> bool {
        self.sheets.names.len() >= MOST_SHEETS || self.shapes.list.len() >= FULL_BOOK
    }

    pub fn shapes(&self) -> &[Shape] {
        &self.shapes.list
    }

    pub fn sheets(&self) -> &[String] {
        &self.sheets.names
    }

    pub fn unknown(&self, names: &[String]) -> Vec<String> {
        let sea = SEA.to_string();
        let fresh: Vec<String> = names.iter().chain([&sea]).filter(|one| !self.kinds.contains_key(*one)).cloned().collect();
        looks_wanted(&fresh)
    }

    fn kind(&mut self, name: &str, color: u32, looks: &Looks) -> Arc<Kind> {
        if let Some(found) = self.kinds.get(name) {
            return found.clone();
        }
        let mut kind = Painter { sheets: &mut self.sheets, shapes: &mut self.shapes, looks }.kind(name, color);
        let next = self.plains.len();
        kind.name = *self.plains.entry(plain(name).to_string()).or_insert(next);
        kind.buried = kind.plant.is_empty() && (!kind.wet || kind.water) && kind.faces.iter().all(|face| face.cull.is_some());
        let kind = Arc::new(kind);
        if looks.keep && super::deco::skin_key(name).is_none() {
            self.kinds.insert(name.to_string(), kind.clone());
        }
        kind
    }
}

struct Join {
    up: usize,
    right: usize,
    open: bool,
    layers: Vec<u16>,
}

struct Face {
    shapes: [u32; 4],
    ahead: [[bool; 2]; 4],
    lean: [f64; 3],
    layer: u16,
    tint: u32,
    biome: u8,
    cull: Option<usize>,
    join: Option<Join>,
}

#[derive(Default)]
struct Kind {
    faces: Vec<Face>,
    plant: Vec<Face>,
    opaque: bool,
    dark: bool,
    water: bool,
    wet: bool,
    through: bool,
    clear: bool,
    alpha: u32,
    name: usize,
    empty: bool,
    buried: bool,
    covers: [f64; 6],
}

struct Flags {
    water: bool,
    wet: bool,
    leaf: bool,
    clear: bool,
    thin: bool,
    lava: bool,
}

#[derive(Default)]
struct Sheets {
    names: Vec<String>,
    known: HashMap<String, u16>,
}

impl Sheets {
    fn add(&mut self, key: String) -> u16 {
        if let Some(found) = self.known.get(&key) {
            return *found;
        }
        if self.names.len() >= 0xfff {
            return 0;
        }
        self.names.push(key.clone());
        let at = self.names.len() as u16;
        self.known.insert(key, at);
        at
    }
}

#[derive(Default)]
struct Shapes {
    list: Vec<Shape>,
    known: HashMap<[u32; 24], u32>,
}

impl Shapes {
    fn add(&mut self, points: &[f32; 12], uv: &[f64; 8], normal: &[f64; 3]) -> u32 {
        let mut shape = [0.0; 24];
        for corner in 0..4 {
            shape[corner * 4..corner * 4 + 3].copy_from_slice(&points[corner * 3..corner * 3 + 3]);
            shape[corner * 4 + 3] = uv[corner * 2] as f32;
            shape[16 + corner] = uv[corner * 2 + 1] as f32;
        }
        for axis in 0..3 {
            shape[20 + axis] = normal[axis] as f32;
        }
        let key = shape.map(f32::to_bits);
        if let Some(found) = self.known.get(&key) {
            return *found;
        }
        if self.list.len() >= MOST_SHAPES {
            return 0;
        }
        let at = self.list.len() as u32;
        self.list.push(shape);
        self.known.insert(key, at);
        at
    }
}

#[derive(Clone, Copy, Default)]
struct Lit {
    shade: [f32; 4],
    sky: [f32; 4],
    glow: [f32; 4],
}

fn plain(state: &str) -> &str {
    state.split('[').next().unwrap_or(state)
}

fn is_wet(state: &str) -> bool {
    state.contains("waterlogged=true")
}

fn flags_of(state: &str) -> Flags {
    let name = plain(state);
    let base = name.split_once(':').map_or(name, |one| one.1);
    let word = |wanted: &str| base.split(['_', '/']).any(|one| one == wanted);
    let water = WATER.contains(&base);
    Flags {
        water,
        wet: water || WET.contains(&base) || is_wet(state),
        leaf: word("leaves"),
        clear: water || JELLY.contains(&base) || word("glass"),
        thin: water || base == "ice" || base == "frosted_ice",
        lava: base == "lava",
    }
}

pub fn dry_of(state: &str) -> String {
    if !state.contains("waterlogged=") {
        return state.to_string();
    }
    let bare = state.strip_suffix(']').unwrap_or(state);
    let (name, inner) = bare.split_once('[').unwrap_or((bare, ""));
    let rest: Vec<&str> = inner.split(',').filter(|one| !one.is_empty() && !one.starts_with("waterlogged=")).collect();
    if rest.is_empty() {
        name.to_string()
    } else {
        format!("{name}[{}]", rest.join(","))
    }
}

pub fn looks_wanted(names: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let sea = names.iter().any(|one| is_wet(one)).then(|| SEA.to_string());
    names.iter().map(|one| dry_of(one)).chain(sea).filter(|one| seen.insert(one.clone())).collect()
}

fn sheet_joins(state: &str, texture: &str) -> bool {
    let name = plain(state);
    let base = name.split_once(':').map_or(name, |one| one.1);
    base.split(['_', '/']).any(|one| one == "glass") && !["pane_top", "_edge", "_end"].iter().any(|one| texture.ends_with(one))
}

fn real(value: Option<&f32>, or: f64) -> f64 {
    value.filter(|one| one.is_finite()).map_or(or, |one| f64::from(*one))
}

fn spin_point(point: [f64; 3], axis: u8, cos: f64, sin: f64, pivot: [f64; 3]) -> [f64; 3] {
    let v = [point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]];
    let out = match axis {
        0 => [v[0], v[1] * cos - v[2] * sin, v[1] * sin + v[2] * cos],
        1 => [v[0] * cos + v[2] * sin, v[1], -v[0] * sin + v[2] * cos],
        _ => [v[0] * cos - v[1] * sin, v[0] * sin + v[1] * cos, v[2]],
    };
    [out[0] + pivot[0], out[1] + pivot[1], out[2] + pivot[2]]
}

fn normal_of(p: &[f64; 12]) -> [f64; 3] {
    let a = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    let b = [p[9] - p[0], p[10] - p[1], p[11] - p[2]];
    let out = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let size = (out[0] * out[0] + out[1] * out[1] + out[2] * out[2]).sqrt();
    let size = if size == 0.0 { 1.0 } else { size };
    out.map(|one| one / size)
}

fn shade_of(n: [f64; 3]) -> f32 {
    (n[0] * n[0] * 0.6 + n[2] * n[2] * 0.8 + n[1] * n[1] * if n[1] > 0.0 { 1.0 } else { 0.5 }) as f32
}

fn corners(dir: usize, a: [f64; 3], b: [f64; 3]) -> [[f64; 3]; 4] {
    let ([x0, y0, z0], [x1, y1, z1]) = (a, b);
    match dir {
        0 => [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1], [x1, y0, z0]],
        1 => [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0], [x0, y0, z1]],
        2 => [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1]],
        3 => [[x0, y0, z1], [x1, y0, z1], [x0, y0, z0], [x1, y0, z0]],
        4 => [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1]],
        _ => [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0], [x0, y0, z0]],
    }
}

fn across(cull: usize) -> (usize, usize) {
    (usize::from(cull < 2), if cull < 4 { 2 } else { 1 })
}

fn side_of(way: [f64; 3]) -> usize {
    let mut axis = 0;
    for one in [1, 2] {
        if way[one].abs() > way[axis].abs() {
            axis = one;
        }
    }
    axis * 2 + usize::from(way[axis] < 0.0)
}

fn ways_of(points: &[f64; 12], uv: &[f64; 8]) -> (usize, usize) {
    let way = |part: usize| {
        let (over, down) = (uv[2 + part] - uv[part], uv[4 + part] - uv[part]);
        let (corner, by) = if over.abs() > down.abs() { (1, over) } else { (2, down) };
        let sign = if by == 0.0 { 0.0 } else { by.signum() };
        side_of([0, 1, 2].map(|axis| (points[corner * 3 + axis] - points[axis]) * sign))
    };
    (way(1), way(0))
}

pub fn wide_tile(mask: usize) -> usize {
    let bit = |at: usize| mask >> at & 1;
    let (up, down, left, right) = (bit(0), bit(1), bit(2), bit(3));
    let (up_left, up_right, down_left, down_right) = (bit(4), bit(5), bit(6), bit(7));
    let mut x = up + down * 2;
    let mut y = left + right * 2;
    match 4 - up - down - left - right {
        0 => {
            x += up_right + up_left * 2;
            y += down_left + down_right * 2;
        }
        1 => {
            let (row, first, second) = if right == 0 {
                (4, down_left, up_left)
            } else if left == 0 {
                (5, down_right, up_right)
            } else if down == 0 {
                (6, up_left, up_right)
            } else {
                (7, down_left, down_right)
            };
            if first + second > 0 {
                (x, y) = (first + second * 2 - 1, row);
            }
        }
        2 if up & left & up_left | down & left & down_left | up & right & up_right | down & right & down_right == 1 => x += 3,
        _ => {}
    }
    x + y * WIDE
}

struct Made {
    points: [f64; 12],
    normal: [f64; 3],
    uv: [f64; 8],
    layer: u16,
    tint: u32,
    biome: u8,
    cull: Option<usize>,
    join: Option<Join>,
}

impl Made {
    fn face(self, shapes: &mut Shapes, water: bool) -> Face {
        let points = self.points.map(|one| one as f32);
        let mut all = [shapes.add(&points, &self.uv, &self.normal); 4];
        if water {
            for (way, slot) in all.iter_mut().enumerate().skip(1) {
                let mut moved = points;
                if way & 1 == 1 {
                    for corner in 0..4 {
                        moved[corner * 3 + 1] = moved[corner * 3 + 1].min(WATER_TOP);
                    }
                }
                if way & 2 == 2 {
                    moved = moved.map(|one| one.clamp(INSET as f32, (1.0 - INSET) as f32));
                }
                *slot = shapes.add(&moved, &self.uv, &self.normal);
            }
        }
        let (first, second) = across(self.cull.unwrap_or(0));
        Face {
            ahead: STRAIGHT.map(|at| [self.points[at * 3 + first] > 0.5, self.points[at * 3 + second] > 0.5]),
            shapes: all,
            lean: self.normal,
            layer: self.layer,
            tint: self.tint,
            biome: self.biome,
            cull: self.cull,
            join: self.join,
        }
    }
}

struct Painter<'a> {
    sheets: &'a mut Sheets,
    shapes: &'a mut Shapes,
    looks: &'a Looks<'a>,
}

impl Painter<'_> {
    fn layer(&mut self, texture: &str, leaf: bool) -> u16 {
        if self.looks.files.get(texture).is_none_or(String::is_empty) {
            return 0;
        }
        self.sheets.add(if leaf { format!("{texture}#leaf") } else { texture.to_string() })
    }

    fn panes(&mut self, texture: &str, own: u16) -> Option<Vec<u16>> {
        if self.looks.files.get(texture).is_none_or(String::is_empty) {
            return None;
        }
        Some(std::iter::once(own).chain((1..=PANES).map(|mask| self.sheets.add(format!("{texture}#pane{mask}")))).collect())
    }

    fn box_face(&mut self, name: &str, part: &LookBox, face: &LookFace, leaf: bool, kind: &mut Kind) {
        let dir = face.dir as usize;
        if dir > 5 {
            return;
        }
        let from = [0, 1, 2].map(|at| real(part.from.get(at), 0.0) / 16.0);
        let to = [0, 1, 2].map(|at| real(part.to.get(at), 16.0) / 16.0);
        let edge = [to[0] == 1.0, from[0] == 0.0, to[1] == 1.0, from[1] == 0.0, to[2] == 1.0, from[2] == 0.0];
        let mut points = corners(dir, from, to);
        let mut normal = NORMALS[dir].map(f64::from);
        if let Some(spin) = &part.spin {
            let angle = real(Some(&spin.angle), 0.0) * std::f64::consts::PI / 180.0;
            let (sin, cos) = (angle.sin(), angle.cos());
            let pivot = [0, 1, 2].map(|at| real(spin.origin.get(at), 8.0) / 16.0);
            points = points.map(|point| spin_point(point, spin.axis, cos, sin, pivot));
            normal = spin_point(normal, spin.axis, cos, sin, [0.0; 3]);
        }
        let [u0, v0, u1, v1] = [0, 1, 2, 3].map(|at| real(face.uv.get(at), 0.0) / 16.0);
        let round = [[u0, 1.0 - v0], [u1, 1.0 - v0], [u1, 1.0 - v1], [u0, 1.0 - v1]];
        let [tl, tr, br, bl] = STRAIGHT.map(|at| round[(at + face.turn as usize) % 4]);
        let uv = [tl[0], tl[1], tr[0], tr[1], bl[0], bl[1], br[0], br[1]];
        let mut spread = [0.0; 12];
        for (at, one) in points.iter().flatten().enumerate() {
            spread[at] = *one;
        }
        let layer = self.layer(&face.texture, leaf);
        let open = self.looks.joined && face.join.is_none() && part.spin.is_none() && sheet_joins(name, &face.texture);
        let panes = if open { self.panes(&face.texture, layer) } else { None };
        let join = match (panes, &face.join) {
            (Some(layers), _) => {
                let (up, right) = ways_of(&spread, &uv);
                Some(Join { up, right, open: true, layers })
            }
            (None, Some(join)) => {
                let sheet = |one: &String| if one.is_empty() { 0 } else { self.layer(one, leaf) };
                let layers = join.sheets.iter().map(sheet).map(|one| if one == 0 { layer } else { one }).collect();
                Some(Join { up: join.up as usize, right: join.right as usize, open: join.open, layers })
            }
            _ => None,
        };
        let flush = part.spin.is_none() && edge[dir];
        if flush {
            let size = [0, 1, 2].map(|at| to[at] - from[at]);
            kind.covers[dir] += [size[1] * size[2], size[0] * size[2], size[0] * size[1]][dir >> 1];
        }
        let cull = flush.then_some(dir);
        kind.faces
            .push(Made { points: spread, normal, uv, layer, tint: face.tint, biome: face.biome, cull, join }.face(self.shapes, kind.water));
    }

    fn kind(&mut self, name: &str, color: u32) -> Kind {
        let looks = self.looks;
        let look = looks.looks.get(&dry_of(name));
        let flags = flags_of(name);
        let clear = flags.clear || look.is_some_and(|one| one.clear == 2);
        let through = clear || flags.lava || flags.leaf;
        let full = look.is_some_and(|one| one.full);
        let leaf = flags.leaf && full;
        let dark = full && !through && look.is_some_and(|one| one.clear == 0 && !one.hidden);
        let mut kind = Kind {
            through,
            clear,
            alpha: if flags.thin { 179 } else { 255 },
            opaque: dark || leaf,
            dark,
            water: flags.water,
            wet: flags.wet,
            empty: look.is_some_and(|one| one.hidden),
            ..Kind::default()
        };
        let square = [0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
        let Some(look) = look else {
            for (dir, normal) in NORMALS.iter().enumerate() {
                let mut points = [0.0; 12];
                for (at, one) in corners(dir, [0.0; 3], [1.0; 3]).iter().flatten().enumerate() {
                    points[at] = *one;
                }
                let normal = normal.map(f64::from);
                kind.faces.push(
                    Made { points, normal, uv: square, layer: 0, tint: color, biome: 0, cull: Some(dir), join: None }
                        .face(self.shapes, kind.water),
                );
            }
            return kind;
        };
        if look.hidden {
            return kind;
        }
        if !look.cross.is_empty() {
            let layer = self.layer(&look.cross, false);
            for (points, x) in [
                ([0.05, 1.0, 0.95, 0.95, 1.0, 0.05, 0.05, 0.0, 0.95, 0.95, 0.0, 0.05], FRAC_1_SQRT_2),
                ([0.05, 1.0, 0.05, 0.95, 1.0, 0.95, 0.05, 0.0, 0.05, 0.95, 0.0, 0.95], -FRAC_1_SQRT_2),
            ] {
                let (tint, biome) = (look.cross_tint, look.cross_biome);
                kind.plant.push(
                    Made { points, normal: [x, 0.0, FRAC_1_SQRT_2], uv: square, layer, tint, biome, cull: None, join: None }
                        .face(self.shapes, kind.water),
                );
            }
        }
        for part in &look.boxes {
            for face in &part.faces {
                self.box_face(name, part, face, leaf, &mut kind);
            }
        }
        for quad in &look.quads {
            if quad.points.len() != 12 || quad.uvs.len() != 8 {
                continue;
            }
            let mut points = [0.0; 12];
            let mut uv = [0.0; 8];
            for (at, one) in points.iter_mut().enumerate() {
                *one = real(quad.points.get(at), 0.0) / 16.0;
            }
            for (at, one) in uv.iter_mut().enumerate() {
                let raw = real(quad.uvs.get(at), 0.0);
                *one = if at % 2 == 1 { 1.0 - raw } else { raw };
            }
            let layer = self.layer(&quad.texture, leaf);
            let normal = normal_of(&points);
            kind.faces.push(
                Made { points, normal, uv, layer, tint: quad.tint, biome: quad.biome, cull: None, join: None }
                    .face(self.shapes, kind.water),
            );
        }
        kind
    }
}

fn quad([x, y, z]: Spot, shape: u32, layer: u16, color: u32, alpha: u32, lit: &Lit) -> Quad {
    let flip = f64::from(lit.shade[0]) + f64::from(lit.shade[3]) > f64::from(lit.shade[1]) + f64::from(lit.shade[2]) + 0.001;
    let bytes = |list: [f32; 4], by: f32| u32::from_le_bytes(list.map(|one| (one * by) as u8));
    [
        x as u32 | (z as u32) << 8 | (y as u32) << 16 | if flip { FLIPPED } else { 0 },
        shape << 12 | u32::from(layer),
        bytes(lit.shade, 255.0),
        bytes(lit.sky, 17.0),
        bytes(lit.glow, 17.0),
        color & 0xff_ff_ff | alpha << 24,
    ]
}

fn bounds_of(list: &[Quad], shapes: &[Shape]) -> [f32; 6] {
    let (mut low, mut high) = ([f32::MAX; 3], [f32::MIN; 3]);
    for one in list {
        let Some(shape) = shapes.get((one[1] >> 12) as usize) else { continue };
        let cell = [one[0] & 255, one[0] >> 16 & 0xfff, one[0] >> 8 & 255];
        for axis in 0..3 {
            for corner in 0..4 {
                let value = cell[axis] as f32 + shape[corner * 4 + axis];
                low[axis] = low[axis].min(value);
                high[axis] = high[axis].max(value);
            }
        }
    }
    [low[0], low[1], low[2], high[0], high[1], high[2]]
}

struct Scene<'a> {
    ground: &'a Ground<'a>,
    kinds: Vec<Arc<Kind>>,
    drawn: Vec<bool>,
    seen: Vec<u8>,
    opaque: Vec<bool>,
    dark: Vec<bool>,
    sea: Option<usize>,
    base: u32,
    layer: usize,
}

struct Lane {
    parts: [Vec<Quad>; PARTS],
    blended: Vec<i32>,
}

type Spot = [i32; 3];

impl Scene<'_> {
    fn within(&self, [x, y, z]: Spot) -> bool {
        let g = self.ground;
        x > 0 && y > 0 && z > 0 && x < g.width as i32 - 1 && y < g.height as i32 - 1 && z < g.depth as i32 - 1
    }

    fn at(&self, [x, y, z]: Spot) -> Option<usize> {
        let g = self.ground;
        let inside = x >= 0 && y >= 0 && z >= 0 && x < g.width as i32 && y < g.height as i32 && z < g.depth as i32;
        inside.then(|| y as usize * self.layer + z as usize * g.width + x as usize)
    }

    fn step(&self, dir: usize) -> isize {
        let by = [1, self.layer as isize, self.ground.width as isize][dir >> 1];
        if dir & 1 == 1 {
            -by
        } else {
            by
        }
    }

    fn lit(&self, at: usize) -> u8 {
        self.ground.light.get(at).copied().unwrap_or(FULL_SKY)
    }

    fn light(&self, spot: Spot) -> Option<u8> {
        if spot[1] >= self.ground.height as i32 {
            return Some(FULL_SKY);
        }
        self.at(spot).map(|at| self.lit(at))
    }

    fn is_dark(&self, spot: Spot) -> bool {
        self.at(spot).is_some_and(|at| self.dark[self.ground.cells[at] as usize])
    }

    fn covers(&self, other: u16, kind: &Kind) -> bool {
        if other == 0 {
            return false;
        }
        let one = &self.kinds[other as usize];
        self.opaque[other as usize] || (kind.water && one.wet) || (kind.through && one.name == kind.name)
    }

    fn hides(&self, spot: Spot, at: usize, dir: usize, kind: &Kind) -> bool {
        if self.within(spot) {
            return self.covers(self.ground.cells[at.wrapping_add_signed(self.step(dir))], kind);
        }
        let g = self.ground;
        let [x, y, z] = [0, 1, 2].map(|axis| spot[axis] + NORMALS[dir][axis]);
        if y < 0 {
            return true;
        }
        if x < 0 || z < 0 || x >= g.width as i32 || z >= g.depth as i32 {
            return kind.water;
        }
        self.at([x, y, z]).is_some_and(|at| self.covers(g.cells[at], kind))
    }

    fn flat(&self, spot: Spot, normal: [f64; 3], shade: f32) -> Lit {
        let own = self.light(spot).unwrap_or(0);
        let mut by = usize::from(normal[1].abs() > normal[0].abs());
        if normal[2].abs() > normal[by].abs() {
            by = 2;
        }
        let mut next = spot;
        next[by] += if normal[by] > 0.0 { 1 } else { -i32::from(normal[by] < 0.0) };
        let next = self.light(next).unwrap_or(0);
        Lit { shade: [shade; 4], sky: [f32::from((own >> 4).max(next >> 4)); 4], glow: [f32::from((own & 15).max(next & 15)); 4] }
    }

    fn smooth(&self, spot: Spot, at: usize, face: &Face, cull: usize) -> Lit {
        let (first, second) = across(cull);
        let shade = SHADE[cull];
        let mut out = Lit::default();
        let near = self.within(spot);
        let front = [0, 1, 2].map(|axis| spot[axis] + NORMALS[cull][axis]);
        let strides = [1isize, self.layer as isize, self.ground.width as isize];
        let ahead = if near { at.wrapping_add_signed(self.step(cull)) } else { 0 };
        for corner in 0..4 {
            let [a, b] = face.ahead[corner];
            let (mut sky, mut glow, mut count) = (0u32, 0u32, 0u32);
            let mut add = |found: Option<u8>| {
                if let Some(found) = found {
                    sky += u32::from(found >> 4);
                    glow += u32::from(found & 15);
                    count += 1;
                }
            };
            let (side_a, side_b, tip);
            if near {
                let by_a = if a { strides[first] } else { -strides[first] };
                let by_b = if b { strides[second] } else { -strides[second] };
                let spots = [ahead.wrapping_add_signed(by_a), ahead.wrapping_add_signed(by_b), ahead.wrapping_add_signed(by_a + by_b)];
                let dark = spots.map(|one| self.dark[self.ground.cells[one] as usize]);
                (side_a, side_b, tip) = (dark[0], dark[1], (dark[0] && dark[1]) || dark[2]);
                add(Some(self.lit(ahead)));
                for (covered, one) in [side_a, side_b, tip].into_iter().zip(spots) {
                    if !covered {
                        add(Some(self.lit(one)));
                    }
                }
            } else {
                let mut spots = [front; 3];
                let (by_a, by_b) = (if a { 1 } else { -1 }, if b { 1 } else { -1 });
                spots[0][first] += by_a;
                spots[1][second] += by_b;
                spots[2][first] += by_a;
                spots[2][second] += by_b;
                let dark = spots.map(|one| self.is_dark(one));
                (side_a, side_b, tip) = (dark[0], dark[1], (dark[0] && dark[1]) || dark[2]);
                add(self.light(front));
                for (covered, one) in [side_a, side_b, tip].into_iter().zip(spots) {
                    if !covered {
                        add(self.light(one));
                    }
                }
            }
            let part = |covered: bool| if covered { COVERED } else { 1.0 };
            out.shade[corner] = shade * (1.0 + part(side_a) + part(side_b) + part(tip)) / 4.0;
            if count > 0 {
                out.sky[corner] = sky as f32 / count as f32;
                out.glow[corner] = glow as f32 / count as f32;
            } else {
                let over = [spot[0], spot[1] + 1, spot[2]];
                let spare = if self.light(front).is_none() { FULL_SKY } else { self.light(over).unwrap_or(0) };
                out.sky[corner] = f32::from(spare >> 4);
                out.glow[corner] = f32::from(spare & 15);
            }
        }
        out
    }

    fn same(&self, spot: Spot, kind: &Kind) -> bool {
        self.at(spot).is_some_and(|at| self.kinds[self.ground.cells[at] as usize].name == kind.name)
    }

    fn joins(&self, mut spot: Spot, steps: &[usize], front: Option<usize>, kind: &Kind) -> bool {
        for dir in steps {
            for (axis, one) in spot.iter_mut().enumerate() {
                *one += NORMALS[*dir][axis];
            }
        }
        if !self.same(spot, kind) {
            return false;
        }
        let Some(front) = front else { return true };
        !self.same([0, 1, 2].map(|axis| spot[axis] + NORMALS[front][axis]), kind)
    }

    fn sheet(&self, face: &Face, spot: Spot, kind: &Kind) -> u16 {
        let Some(join) = &face.join else { return face.layer };
        let (up, right) = (join.up, join.right);
        let (down, left) = (up ^ 1, right ^ 1);
        let around: [&[usize]; 8] = [&[up], &[down], &[left], &[right], &[up, left], &[up, right], &[down, left], &[down, right]];
        let wide = join.layers.len() > 16;
        let front = face.cull.filter(|_| join.open);
        let used = if wide { 8 } else { 4 };
        let mask = (0..used).filter(|at| self.joins(spot, around[*at], front, kind)).fold(0, |sum, at| sum | 1 << at);
        join.layers.get(if wide { wide_tile(mask) } else { mask }).copied().unwrap_or(face.layer)
    }

    fn paint(&self, lane: &mut Lane, face: &Face, column: usize) -> u32 {
        let hex = if face.biome > 0 { self.blend(lane, column, face.biome as usize) } else { None };
        hex.unwrap_or(face.tint)
    }

    fn blend(&self, lane: &mut Lane, column: usize, biome: usize) -> Option<u32> {
        let g = self.ground;
        if g.columns.is_empty() || g.tints.is_empty() || biome > 3 {
            return None;
        }
        if lane.blended.is_empty() {
            lane.blended = vec![-1; self.layer * 3];
        }
        let slot = column * 3 + biome - 1;
        if lane.blended[slot] >= 0 {
            return Some(lane.blended[slot] as u32);
        }
        let (x, z) = (column % g.width, column / g.width);
        let (mut sum, mut count) = ([0u32; 3], 0u32);
        for bz in z.saturating_sub(g.radius)..=(z + g.radius).min(g.depth - 1) {
            for bx in x.saturating_sub(g.radius)..=(x + g.radius).min(g.width - 1) {
                let Some(hex) = g.columns.get(bz * g.width + bx).and_then(|one| g.tints.get(*one as usize * 3 + biome - 1)) else {
                    continue;
                };
                for (at, one) in sum.iter_mut().enumerate() {
                    *one += hex >> (16 - at * 8) & 255;
                }
                count += 1;
            }
        }
        if count == 0 {
            return None;
        }
        let [r, green, b] = sum.map(|one| (one * 2 + count) / (count * 2));
        let hex = r << 16 | green << 8 | b;
        lane.blended[slot] = hex as i32;
        Some(hex)
    }

    fn faces(&self, lane: &mut Lane, kind: &Kind, spot: Spot, at: usize, within: Option<&Kind>) {
        let g = self.ground;
        let column = at % self.layer;
        let low = kind.water && !g.cells.get(at + self.layer).is_some_and(|one| self.kinds[*one as usize].wet);
        for face in &kind.faces {
            if let Some(cull) = face.cull {
                if self.hides(spot, at, cull, kind) || within.is_some_and(|one| one.covers[cull] > 0.99) {
                    continue;
                }
            }
            let color = self.paint(lane, face, column);
            let lit = match face.cull {
                Some(cull) => self.smooth(spot, at, face, cull),
                None => self.flat(spot, face.lean, shade_of(face.lean)),
            };
            let shape = face.shapes[usize::from(low) | usize::from(within.is_some()) << 1];
            let layer = self.sheet(face, spot, kind);
            let (into, alpha) = if kind.clear { (2, kind.alpha) } else { (0, 255) };
            let into = into + self.under(spot, at, face.cull);
            lane.parts[into].push(quad(spot, shape, layer, color, alpha, &lit));
        }
    }

    fn under(&self, spot: Spot, at: usize, cull: Option<usize>) -> usize {
        if self.seen.is_empty() {
            return 0;
        }
        let front = match cull {
            Some(_) if !self.within(spot) => return 0,
            Some(cull) => at.wrapping_add_signed(self.step(cull)),
            None => at,
        };
        let hidden = self.seen[front] == UNSEEN && !self.dark[self.ground.cells[front] as usize];
        if hidden {
            INNER
        } else {
            0
        }
    }

    fn look_in(&mut self) {
        let g = self.ground;
        let size = self.layer * g.height;
        if g.light.len() < size || !g.light[..size].iter().any(|one| one >> 4 > 0) {
            return;
        }
        let (w, d, h) = (g.width, g.depth, g.height);
        let closed = |at: usize| self.dark[g.cells[at] as usize];
        let around: [isize; 6] = std::array::from_fn(|dir| self.step(dir));
        let mut seen = vec![UNSEEN; size];
        let mut turns: Vec<Vec<u32>> = vec![Vec::new(); DEEP as usize + 1];
        for y in 0..h {
            for z in 0..d {
                for x in 0..w {
                    let at = y * self.layer + z * w + x;
                    if g.light[at] >> 4 > 0 {
                        seen[at] = 0;
                        continue;
                    }
                    if closed(at) {
                        continue;
                    }
                    if x == 0 || z == 0 || x == w - 1 || z == d - 1 {
                        turns[FROM_EDGE as usize].push(at as u32);
                    } else if around
                        .iter()
                        .any(|by| at.checked_add_signed(*by).filter(|one| *one < size).is_some_and(|one| g.light[one] >> 4 > 0))
                    {
                        turns[1].push(at as u32);
                    }
                }
            }
        }
        for step in 1..=DEEP {
            while let Some(at) = turns[step as usize].pop() {
                let at = at as usize;
                let wet = self.kinds[g.cells[at] as usize].water;
                if seen[at] <= step {
                    continue;
                }
                seen[at] = step;
                if step == DEEP && !wet {
                    continue;
                }
                let (x, z) = (at % w, at / w % d);
                for (dir, by) in around.iter().enumerate() {
                    let out = match dir {
                        0 => x == w - 1,
                        1 => x == 0,
                        4 => z == d - 1,
                        5 => z == 0,
                        _ => false,
                    };
                    let Some(next) = at.checked_add_signed(*by).filter(|one| !out && *one < size) else { continue };
                    let there = step + u8::from(!wet || !self.kinds[g.cells[next] as usize].water);
                    if there <= DEEP && seen[next] > there && !closed(next) {
                        turns[there as usize].push(next as u32);
                    }
                }
            }
        }
        self.seen = seen;
    }

    fn floor(&self, lane: &mut Lane) {
        let g = self.ground;
        let lit = Lit { shade: [1.0; 4], sky: [15.0; 4], glow: [1.0; 4] };
        for z in 0..g.depth {
            for x in 0..g.width {
                let column = z * g.width + x;
                if !self.drawn[column] {
                    continue;
                }
                let kind = &self.kinds[g.cells[column] as usize];
                if kind.opaque || g.light.get(column).is_some_and(|one| one >> 4 == 15) || (!kind.water && g.light.is_empty()) {
                    continue;
                }
                let color = if kind.water { DEEP_WATER } else { DEEP_CAVE };
                lane.parts[self.under([0; 3], column, None)].push(quad([x as i32, 0, z as i32], self.base, 0, color, 255, &lit));
            }
        }
    }

    fn slab(&self, lane: &mut Lane, from: usize, to: usize) {
        let g = self.ground;
        let around: [isize; 6] = std::array::from_fn(|dir| self.step(dir));
        for y in from..to {
            for z in 0..g.depth {
                for x in 0..g.width {
                    if !self.drawn[z * g.width + x] {
                        continue;
                    }
                    let at = y * self.layer + z * g.width + x;
                    let id = g.cells[at] as usize;
                    if id == 0 {
                        continue;
                    }
                    let kind = &self.kinds[id];
                    let spot = [x as i32, y as i32, z as i32];
                    if kind.empty
                        || (kind.buried
                            && self.within(spot)
                            && around.iter().all(|by| self.opaque[g.cells[at.wrapping_add_signed(*by)] as usize]))
                    {
                        continue;
                    }
                    if !kind.plant.is_empty() {
                        let lit = self.flat(spot, [0.0, 1.0, 0.0], 1.0);
                        for face in &kind.plant {
                            let color = self.paint(lane, face, z * g.width + x);
                            lane.parts[1 + self.under(spot, at, None)].push(quad(spot, face.shapes[0], face.layer, color, 255, &lit));
                        }
                    }
                    self.faces(lane, kind, spot, at, None);
                    if let Some(sea) = self.sea.filter(|_| kind.wet && !kind.water) {
                        self.faces(lane, &self.kinds[sea], spot, at, Some(kind));
                    }
                }
            }
        }
    }
}

pub fn build(ground: &Ground, looks: &Looks, book: &Mutex<Book>) -> Vec<Piece> {
    let layer = ground.width * ground.depth;
    if layer == 0 || ground.width > 256 || ground.depth > 256 || ground.height > 2048 || ground.cells.len() < layer * ground.height {
        return Vec::new();
    }
    let sea = ground.names.iter().any(|one| is_wet(one)) && !ground.names.iter().any(|one| flags_of(one).water);
    let (kinds, base) = {
        let mut book = book.locked();
        let color = |at: usize| ground.colors.get(at).copied().unwrap_or(PLAIN_COLOR);
        let mut kinds: Vec<Arc<Kind>> = ground.names.iter().enumerate().map(|(at, name)| book.kind(name, color(at), looks)).collect();
        if sea {
            kinds.push(book.kind(SEA, SEA_COLOR, looks));
        }
        (kinds, book.base)
    };
    let known = kinds.len();
    if ground.cells[..layer * ground.height].iter().any(|one| *one as usize >= known) {
        return Vec::new();
    }
    let [left, low, top] = ground.corner;
    let chunk_of = |x: usize, z: usize| {
        let spot = ((left + x as i32) >> 4, (top + z as i32) >> 4);
        ground.chunks.iter().position(|one| *one == spot)
    };
    let columns: Vec<Option<usize>> = (0..layer).map(|at| chunk_of(at % ground.width, at / ground.width)).collect();
    let mut scene = Scene {
        ground,
        drawn: columns.iter().map(Option::is_some).collect(),
        seen: Vec::new(),
        opaque: kinds.iter().map(|one| one.opaque).collect(),
        dark: kinds.iter().map(|one| one.dark).collect(),
        sea: kinds.iter().position(|one| one.water && !one.faces.is_empty()),
        base,
        layer,
        kinds,
    };
    scene.look_in();
    let scene = scene;
    let slabs = ground.height.div_ceil(SLAB);
    let next = AtomicUsize::new(0);
    let lanes = if ground.chunks.len() < 4 {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |all| (all.get() / 4).clamp(1, MOST_LANES))
    };
    let work = || {
        let mut blended = Vec::new();
        let mut out = Vec::new();
        loop {
            let at = next.fetch_add(1, Ordering::Relaxed);
            if at >= slabs {
                return out;
            }
            let mut lane = Lane { parts: Default::default(), blended: std::mem::take(&mut blended) };
            if at == 0 {
                scene.floor(&mut lane);
            }
            scene.slab(&mut lane, at * SLAB, (at * SLAB + SLAB).min(ground.height));
            blended = lane.blended;
            out.push((at, lane.parts));
        }
    };
    let mut made = if lanes == 1 {
        work()
    } else {
        std::thread::scope(|scope| {
            let all: Vec<_> = (0..lanes).map(|_| scope.spawn(work)).collect();
            all.into_iter().flat_map(|one| one.join().unwrap_or_default()).collect()
        })
    };
    made.sort_by_key(|one| one.0);
    let shapes = book.locked().shapes.list.clone();
    let mut sorted: Vec<[Vec<Quad>; PARTS]> = ground.chunks.iter().map(|_| Default::default()).collect();
    for (_, parts) in made {
        for (kind, part) in parts.into_iter().enumerate() {
            for mut quad in part {
                let (x, z, y) = (quad[0] & 255, quad[0] >> 8 & 255, quad[0] >> 16 & 0xfff);
                let Some(at) = columns[z as usize * ground.width + x as usize] else { continue };
                let (x, z) = ((left + x as i32).rem_euclid(WHOLE) as u32, (top + z as i32).rem_euclid(WHOLE) as u32);
                let y = (y as i32 + low + LOWEST).clamp(0, 0xfff) as u32;
                quad[0] = quad[0] & FLIPPED | x | z << 8 | y << 16;
                sorted[at][kind].push(quad);
            }
        }
    }
    let pieces = ground.chunks.iter().zip(sorted);
    pieces.map(|(spot, parts)| Piece { spot: *spot, parts: std::array::from_fn(|kind| part_of(kind, &parts[kind], &shapes)) }).collect()
}

fn part_of(kind: usize, quads: &[Quad], shapes: &[Shape]) -> Part {
    if quads.is_empty() {
        return Part::default();
    }
    let bounds = bounds_of(quads, shapes);
    if kind.is_multiple_of(INNER) {
        let (quads, sides) = by_side(quads, shapes);
        return Part { quads, sides, bounds };
    }
    Part { quads: quads.to_vec(), sides: vec![Side { way: 0, quads: quads.len(), edge: 0.0 }], bounds }
}

pub struct Kept {
    pub from: usize,
    pub height: usize,
    pub cells: Vec<u16>,
    pub light: Vec<u8>,
    pub names: Vec<String>,
    pub colors: Vec<u32>,
    pub tints: Vec<u32>,
    pub columns: Vec<u8>,
    pub ground: Option<f64>,
}

fn mixed(ground: &Ground, column: usize) -> Option<[u32; 3]> {
    let (x, z) = (column % ground.width, column / ground.width);
    let (mut sum, mut count) = ([[0u32; 3]; 3], 0u32);
    for bz in z.saturating_sub(ground.radius)..=(z + ground.radius).min(ground.depth - 1) {
        for bx in x.saturating_sub(ground.radius)..=(x + ground.radius).min(ground.width - 1) {
            let at = *ground.columns.get(bz * ground.width + bx)? as usize * 3;
            let Some(tints) = ground.tints.get(at..at + 3) else { continue };
            for (sum, hex) in sum.iter_mut().zip(tints) {
                for (at, one) in sum.iter_mut().enumerate() {
                    *one += hex >> (16 - at * 8) & 255;
                }
            }
            count += 1;
        }
    }
    (count > 0).then(|| {
        sum.map(|one| {
            let [r, g, b] = one.map(|one| (one * 2 + count) / (count * 2));
            r << 16 | g << 8 | b
        })
    })
}

pub fn kept_of(ground: &Ground, chunk: (i32, i32), whole: bool) -> Option<Kept> {
    const SIDE: usize = 18;
    let x0 = usize::try_from(chunk.0 * 16 - 1 - ground.corner[0]).ok()?;
    let z0 = usize::try_from(chunk.1 * 16 - 1 - ground.corner[2]).ok()?;
    if x0 + SIDE > ground.width || z0 + SIDE > ground.depth {
        return None;
    }
    let layer = ground.width * ground.depth;
    let row = |y: usize, z: usize| {
        let at = y * layer + (z0 + z) * ground.width + x0;
        at..at + SIDE
    };
    let full = |y: usize| (0..SIDE).any(|z| ground.cells[row(y, z)].iter().any(|one| *one != 0));
    let top = ((0..ground.height).rev().find(|y| full(*y)).unwrap_or(0) + 2).min(ground.height).max(1);
    let from = if whole {
        0
    } else {
        let lands = lands_of(ground.names);
        let land = |x: usize, z: usize| (0..top).rev().find(|y| lands[ground.cells[row(*y, z).start + x] as usize]);
        let low = (0..SIDE * SIDE).filter_map(|at| land(at % SIDE, at / SIDE)).min().unwrap_or(top);
        low.saturating_sub(DIG as usize).min(top.saturating_sub(16))
    };
    let height = top - from;
    let mut moved = vec![u16::MAX; ground.names.len()];
    moved[0] = 0;
    let mut names = vec![ground.names[0].clone()];
    let mut colors = vec![ground.colors.first().copied().unwrap_or(PLAIN_COLOR)];
    let mut cells = Vec::with_capacity(SIDE * SIDE * height);
    let mut light = Vec::with_capacity(SIDE * SIDE * height);
    for y in from..top {
        for z in 0..SIDE {
            for id in &ground.cells[row(y, z)] {
                let slot = &mut moved[*id as usize];
                if *slot == u16::MAX {
                    *slot = names.len() as u16;
                    names.push(ground.names[*id as usize].clone());
                    colors.push(ground.colors.get(*id as usize).copied().unwrap_or(PLAIN_COLOR));
                }
                cells.push(*slot);
            }
            if let Some(part) = ground.light.get(row(y, z)) {
                light.extend_from_slice(part);
            }
        }
    }
    let mut tints: Vec<[u32; 3]> = Vec::new();
    let mut columns = Vec::new();
    if !ground.columns.is_empty() && !ground.tints.is_empty() {
        for at in 0..SIDE * SIDE {
            let mix = mixed(ground, (z0 + at / SIDE) * ground.width + x0 + at % SIDE).unwrap_or_default();
            let found = tints.iter().position(|one| *one == mix).unwrap_or_else(|| {
                if tints.len() >= 256 {
                    return 255;
                }
                tints.push(mix);
                tints.len() - 1
            });
            columns.push(found as u8);
        }
    }
    let tops: Vec<usize> = (0..SIDE * SIDE)
        .step_by(7)
        .filter_map(|column| (0..height).rev().find(|y| cells[y * SIDE * SIDE + column] != 0).map(|y| y + 1))
        .collect();
    let mean = (!tops.is_empty()).then(|| tops.iter().sum::<usize>() as f64 / tops.len() as f64);
    Some(Kept { from, height, cells, light, names, colors, tints: tints.into_flattened(), columns, ground: mean })
}

#[derive(serde::Serialize)]
struct PartHead<'a> {
    quads: usize,
    sides: &'a [Side],
    bounds: [f32; 6],
    at: usize,
}

fn way_of(quad: &Quad, shapes: &[Shape]) -> (usize, f32) {
    let Some(shape) = shapes.get((quad[1] >> 12) as usize) else { return (0, 0.0) };
    let normal = &shape[20..23];
    let Some(axis) = (0..3).find(|axis| normal[*axis].abs() > 0.999) else { return (0, 0.0) };
    let up = normal[axis] > 0.0;
    let flat = (1..4).all(|at| (shape[at * 4 + axis] - shape[axis]).abs() < 1e-4);
    if !flat || (axis == 1 && up) {
        return (0, 0.0);
    }
    let cell = [quad[0] & 255, quad[0] >> 16 & 0xfff, quad[0] >> 8 & 255][axis] as f32;
    (1 + axis * 2 + usize::from(!up), cell + shape[axis])
}

fn by_side(part: &[Quad], shapes: &[Shape]) -> (Vec<Quad>, Vec<Side>) {
    let mut found: [(Vec<Quad>, f32); 7] = std::array::from_fn(|way| (Vec::new(), if way % 2 == 1 { f32::MAX } else { f32::MIN }));
    for quad in part {
        let (way, edge) = way_of(quad, shapes);
        let (list, most) = &mut found[way];
        list.push(*quad);
        *most = if way % 2 == 1 { most.min(edge) } else { most.max(edge) };
    }
    let sides = found.iter().enumerate().filter(|(_, (list, _))| !list.is_empty());
    let sides = sides.map(|(way, (list, edge))| Side { way, quads: list.len(), edge: *edge }).collect();
    (found.into_iter().flat_map(|(list, _)| list).collect(), sides)
}

#[derive(serde::Serialize)]
struct Head<'a, T: serde::Serialize> {
    #[serde(rename = "box")]
    view: T,
    ground: Option<f64>,
    parts: Vec<Option<PartHead<'a>>>,
    wide: bool,
    cells: usize,
    light: usize,
    lit: bool,
}

pub fn put<const N: usize, T: Copy>(out: &mut Vec<u8>, list: &[T], bytes: impl Fn(T) -> [u8; N]) {
    out.reserve(list.len() * N + 4);
    for one in list {
        out.extend_from_slice(&bytes(*one));
    }
    out.resize(out.len().next_multiple_of(4), 0);
}

pub fn framed<T: serde::Serialize>(head: &T, body: &[u8]) -> Vec<u8> {
    let mut text = serde_json::to_vec(head).unwrap_or_default();
    text.resize(text.len().next_multiple_of(4), b' ');
    let mut out = Vec::with_capacity(4 + text.len() + body.len());
    out.extend_from_slice(&(text.len() as u32).to_le_bytes());
    out.extend_from_slice(&text);
    out.extend_from_slice(body);
    out
}

pub fn pack<T: serde::Serialize>(view: T, piece: &Piece, ground: Option<f64>, cells: &[u16], light: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    let mut parts = Vec::new();
    for part in &piece.parts {
        if part.quads.is_empty() {
            parts.push(None);
            continue;
        }
        parts.push(Some(PartHead { quads: part.quads.len(), sides: &part.sides, bounds: part.bounds, at: body.len() }));
        put(&mut body, part.quads.as_flattened(), u32::to_le_bytes);
    }
    let cells_at = body.len();
    let wide = cells.iter().any(|one| *one > 255);
    if wide {
        put(&mut body, cells, u16::to_le_bytes);
    } else {
        put(&mut body, cells, |one| [one as u8]);
    }
    let light_at = body.len();
    put(&mut body, light, |one| [one]);
    framed(&Head { view, ground, parts, wide, cells: cells_at, light: light_at, lit: !light.is_empty() }, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(names: &[&str], cells: &[u16], look: impl Fn(&str) -> Option<BlockLook>, light: &[u8]) -> (Piece, Vec<String>) {
        let names: Vec<String> = names.iter().map(|one| one.to_string()).collect();
        let looks: HashMap<String, BlockLook> = names.iter().filter_map(|one| Some((dry_of(one), look(one)?))).collect();
        let files = HashMap::from([("block/fern".to_string(), "data:".to_string())]);
        let ground = Ground {
            width: 3,
            height: 3,
            depth: 3,
            corner: [0, -64, 0],
            chunks: &[(0, 0)],
            radius: BLEND,
            names: &names,
            colors: &[0, 0x10_20_30],
            tints: &[],
            columns: &[],
            cells,
            light,
        };
        let book = Mutex::new(Book::new(""));
        let mut made = build(&ground, &Looks { looks: &looks, files: &files, joined: false, keep: true }, &book);
        let sheets = book.locked().sheets().to_vec();
        (made.remove(0), sheets)
    }

    #[test]
    fn draws_only_the_open_sides() {
        let solid = |one: &str| {
            let mut look = BlockLook { full: true, ..BlockLook::default() };
            look.hidden = one.contains("air");
            let faces = (0..6).map(|dir| LookFace { dir, uv: vec![0.0, 0.0, 16.0, 16.0], ..LookFace::default() }).collect();
            look.boxes = vec![LookBox { from: vec![0.0; 3], to: vec![16.0; 3], faces, spin: None }];
            Some(look)
        };
        let mut cells = [0u16; 27];
        cells[13] = 1;
        assert_eq!(
            drawn(&["minecraft:air", "minecraft:stone"], &cells, solid, &[0xf0; 27]).0.parts.map(|one| one.quads.len()),
            [6, 0, 0, 0, 0, 0]
        );
        cells[14] = 1;
        assert_eq!(drawn(&["minecraft:air", "minecraft:stone"], &cells, solid, &[0xf0; 27]).0.parts[0].quads.len(), 10);
        let mut dim = [0u8; 27];
        dim[..9].fill(0x10);
        let edges = drawn(&["minecraft:air", "minecraft:stone"], &cells, solid, &dim).0.parts.map(|one| one.quads.len());
        assert_eq!(edges, [19, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn sets_deep_caves_apart() {
        let names: Vec<String> = ["minecraft:air", "minecraft:stone"].map(String::from).to_vec();
        let faces = (0..6).map(|dir| LookFace { dir, uv: vec![0.0, 0.0, 16.0, 16.0], ..LookFace::default() }).collect();
        let stone = BlockLook {
            full: true,
            boxes: vec![LookBox { from: vec![0.0; 3], to: vec![16.0; 3], faces, spin: None }],
            ..BlockLook::default()
        };
        let looks = HashMap::from([(names[0].clone(), BlockLook { hidden: true, ..BlockLook::default() }), (names[1].clone(), stone)]);
        let (side, high) = (18, 40);
        let mut cells = vec![1u16; side * side * high];
        let mut light = vec![0u8; cells.len()];
        let at = |x: usize, y: usize, z: usize| (y * side + z) * side + x;
        for y in 2..40 {
            cells[at(8, y, 8)] = 0;
        }
        light[at(8, 39, 8)] = 0xf0;
        let ground = Ground {
            width: side,
            height: high,
            depth: side,
            corner: [15, 0, 15],
            chunks: &[(1, 1)],
            radius: 0,
            names: &names,
            colors: &[0, 1],
            tints: &[],
            columns: &[],
            cells: &cells,
            light: &light,
        };
        let book = Mutex::new(Book::new(""));
        let made = build(&ground, &Looks { looks: &looks, files: &HashMap::new(), joined: false, keep: true }, &book).remove(0);
        assert!(made.parts[0].quads.len() >= 40 && made.parts[INNER].quads.len() >= 40);
        assert!(made.parts[0].quads.iter().all(|one| (16..32).contains(&(one[0] & 255))));
        assert!(made.parts[INNER].bounds[4] < 2048.0 + 32.0);
        let kept = kept_of(&ground, (1, 1), true).unwrap();
        assert_eq!((kept.height, kept.cells.len(), kept.names.len()), (40, side * side * 40, 2));
        assert!(kept_of(&ground, (2, 1), true).is_none());
    }

    #[test]
    fn plants_go_to_their_own_part() {
        let mut cells = [0u16; 27];
        cells[13] = 1;
        let fern = |one: &str| {
            let cross = if one.contains("fern") { "block/fern".to_string() } else { String::new() };
            Some(BlockLook { hidden: cross.is_empty(), cross, cross_tint: 0x44_55_66, ..BlockLook::default() })
        };
        let (made, sheets) = drawn(&["minecraft:air", "minecraft:fern"], &cells, fern, &[0xf0; 27]);
        assert_eq!(made.parts[1].quads.len(), 2);
        assert_eq!(sheets, ["block/fern"]);
        let one = made.parts[1].quads[0];
        assert_eq!((one[0] & 0xfff_ffff, one[1] & 0xfff, one[5]), (1 | 1 << 8 | (2048 - 63) << 16, 1, 0xff44_5566));
    }

    #[test]
    fn names_lose_only_their_water() {
        assert_eq!(dry_of("a:b[facing=up,waterlogged=true]"), "a:b[facing=up]");
        assert_eq!(dry_of("a:b[waterlogged=false]"), "a:b");
        assert_eq!(looks_wanted(&["a:b[waterlogged=true]".into()]), ["a:b", SEA]);
    }

    #[test]
    fn sorts_quads_by_the_side_they_face() {
        let mut shape = [0.0f32; 24];
        shape[20] = 1.0;
        for at in 0..4 {
            shape[at * 4] = 1.0;
        }
        let mut back = shape;
        back[20] = -1.0;
        let mut top = [0.0f32; 24];
        top[21] = 1.0;
        let quad = |x: u32, shape: u32| [x, shape << 12, 0, 0, 0, 0];
        let list = [quad(9, 1), quad(5, 0), quad(1, 2), quad(3, 0), quad(20, 1)];
        let (sorted, sides) = by_side(&list, &[shape, back, top]);
        assert_eq!(sorted.iter().map(|one| one[0]).collect::<Vec<_>>(), [1, 5, 3, 9, 20]);
        assert_eq!(sides.iter().map(|one| (one.way, one.quads)).collect::<Vec<_>>(), [(0, 1), (1, 2), (2, 2)]);
        assert_eq!((sides[1].edge, sides[2].edge), (4.0, 21.0));
    }

    #[test]
    fn packs_what_the_map_reads() {
        let mut cells = [0u16; 27];
        cells[13] = 1;
        let made = drawn(
            &["minecraft:air", "x:y"],
            &cells,
            |one| one.contains("air").then(|| BlockLook { hidden: true, ..BlockLook::default() }),
            &[0xf0; 27],
        )
        .0;
        let bytes = pack((), &made, Some(2.0), &cells, &[0xf0; 27]);
        let long = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        let head: serde_json::Value = serde_json::from_slice(&bytes[4..4 + long]).unwrap();
        assert_eq!((long % 4, bytes.len() % 4), (0, 0));
        assert_eq!(head["parts"][0]["quads"], 6);
        assert_eq!(head["wide"], false);
        let at = 4 + long + head["cells"].as_u64().unwrap() as usize;
        assert_eq!(bytes[at + 13], 1);
    }
}
