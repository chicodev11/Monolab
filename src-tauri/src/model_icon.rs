//! Item icons drawn from the game's own models: every element box of the model, turned and scaled the way the
//! inventory shows it (the model's \`display.gui\`), with each face's own texture, UVs and rotation.

use image::{Rgba, RgbaImage};
use serde_json::Value;
use std::collections::HashMap;

/// Reads one file out of the client jar.
pub trait Source {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>>;
}

type V3 = [f32; 3];

/// A model with its parents folded in: the nearest one's elements, gui transform and light win.
#[derive(Default)]
pub struct Model {
    pub textures: HashMap<String, String>,
    pub elements: Option<Vec<Value>>,
    pub gui: Option<Value>,
    pub front_light: Option<bool>,
    /// \`generated\` or \`entity\` when the chain ends in a built-in model.
    pub builtin: Option<String>,
}

fn path_of(name: &str) -> (String, String) {
    let name = name.trim();
    match name.split_once(':') {
        Some((space, rest)) => (space.to_string(), rest.to_string()),
        None => ("minecraft".to_string(), name.to_string()),
    }
}

pub fn load_model(src: &mut dyn Source, name: &str) -> Option<Model> {
    let mut model = Model::default();
    let mut next = Some(name.to_string());
    let mut found_any = false;
    for _ in 0..16 {
        let Some(name) = next.take() else { break };
        let (space, path) = path_of(&name);
        if let Some(rest) = path.strip_prefix("builtin/") {
            model.builtin = Some(rest.to_string());
            break;
        }
        let Some(raw) = src.bytes(&format!("assets/{space}/models/{path}.json")) else { break };
        let Ok(json) = serde_json::from_slice::<Value>(&raw) else { break };
        found_any = true;
        if let Some(map) = json.get("textures").and_then(Value::as_object) {
            for (key, value) in map {
                let text = match value {
                    Value::String(text) => Some(text.clone()),
                    Value::Object(inner) => inner.get("sprite").and_then(Value::as_str).map(str::to_string),
                    _ => None,
                };
                if let Some(text) = text {
                    model.textures.entry(key.clone()).or_insert(text);
                }
            }
        }
        if model.elements.is_none() {
            if let Some(list) = json.get("elements").and_then(Value::as_array) {
                model.elements = Some(list.clone());
            }
        }
        if model.gui.is_none() {
            if let Some(gui) = json.pointer("/display/gui") {
                model.gui = Some(gui.clone());
            }
        }
        if model.front_light.is_none() {
            if let Some(light) = json.get("gui_light").and_then(Value::as_str) {
                model.front_light = Some(light == "front");
            }
        }
        next = json.get("parent").and_then(Value::as_str).map(str::to_string);
    }
    found_any.then_some(model)
}

/// \`#side\` → \`block/stone\`, following references.
pub fn resolve(textures: &HashMap<String, String>, key: &str) -> Option<String> {
    let mut at = key.trim_start_matches('#').to_string();
    for _ in 0..8 {
        let value = textures.get(&at)?;
        match value.strip_prefix('#') {
            Some(rest) => at = rest.to_string(),
            None => return Some(value.clone()),
        }
    }
    None
}

/// A texture's first frame (animated ones are tall strips).
pub fn texture(src: &mut dyn Source, cache: &mut HashMap<String, Option<RgbaImage>>, name: &str) -> Option<RgbaImage> {
    if let Some(found) = cache.get(name) {
        return found.clone();
    }
    let (space, path) = path_of(name);
    let found = src.bytes(&format!("assets/{space}/textures/{path}.png")).and_then(|raw| {
        let full = image::load_from_memory(&raw).ok()?.to_rgba8();
        let width = full.width();
        Some(if full.height() > width { image::imageops::crop_imm(&full, 0, 0, width, width).to_image() } else { full })
    });
    cache.insert(name.to_string(), found.clone());
    found
}

fn v3(value: Option<&Value>, fallback: V3) -> V3 {
    let Some(list) = value.and_then(Value::as_array) else { return fallback };
    let at = |i: usize| list.get(i).and_then(Value::as_f64).map_or(fallback[i], |one| one as f32);
    [at(0), at(1), at(2)]
}

fn rotate(p: V3, axis: usize, degrees: f32) -> V3 {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let [x, y, z] = p;
    match axis {
        0 => [x, y * cos - z * sin, y * sin + z * cos],
        1 => [x * cos + z * sin, y, -x * sin + z * cos],
        _ => [x * cos - y * sin, x * sin + y * cos, z],
    }
}

/// Places a model point (block units, centred) in the inventory slot: scale, then turn (z, then y, then x), then move.
struct Gui {
    rotation: V3,
    translation: V3,
    scale: V3,
}

impl Gui {
    fn of(value: Option<&Value>) -> Gui {
        Gui {
            rotation: v3(value.and_then(|one| one.get("rotation")), [0.0, 0.0, 0.0]),
            translation: v3(value.and_then(|one| one.get("translation")), [0.0, 0.0, 0.0]),
            scale: v3(value.and_then(|one| one.get("scale")), [1.0, 1.0, 1.0]),
        }
    }
    fn turn(&self, p: V3) -> V3 {
        rotate(rotate(rotate(p, 2, self.rotation[2]), 1, self.rotation[1]), 0, self.rotation[0])
    }
    fn place(&self, p: V3) -> V3 {
        let scaled = [p[0] * self.scale[0], p[1] * self.scale[1], p[2] * self.scale[2]];
        let [x, y, z] = self.turn(scaled);
        [x + self.translation[0] / 16.0, y + self.translation[1] / 16.0, z + self.translation[2] / 16.0]
    }
}

const FACES: [&str; 6] = ["down", "up", "north", "south", "west", "east"];

/// The four corners of a face as seen from outside (top-left, top-right, bottom-right, bottom-left) and its default UVs.
fn corners(face: &str, f: V3, t: V3) -> ([V3; 4], [f32; 4], V3) {
    match face {
        "down" => (
            [[f[0], f[1], t[2]], [t[0], f[1], t[2]], [t[0], f[1], f[2]], [f[0], f[1], f[2]]],
            [f[0], 16.0 - t[2], t[0], 16.0 - f[2]],
            [0.0, -1.0, 0.0],
        ),
        "up" => {
            ([[f[0], t[1], f[2]], [t[0], t[1], f[2]], [t[0], t[1], t[2]], [f[0], t[1], t[2]]], [f[0], f[2], t[0], t[2]], [0.0, 1.0, 0.0])
        }
        "north" => (
            [[t[0], t[1], f[2]], [f[0], t[1], f[2]], [f[0], f[1], f[2]], [t[0], f[1], f[2]]],
            [16.0 - t[0], 16.0 - t[1], 16.0 - f[0], 16.0 - f[1]],
            [0.0, 0.0, -1.0],
        ),
        "south" => (
            [[f[0], t[1], t[2]], [t[0], t[1], t[2]], [t[0], f[1], t[2]], [f[0], f[1], t[2]]],
            [f[0], 16.0 - t[1], t[0], 16.0 - f[1]],
            [0.0, 0.0, 1.0],
        ),
        "west" => (
            [[f[0], t[1], f[2]], [f[0], t[1], t[2]], [f[0], f[1], t[2]], [f[0], f[1], f[2]]],
            [f[2], 16.0 - t[1], t[2], 16.0 - f[1]],
            [-1.0, 0.0, 0.0],
        ),
        _ => (
            [[t[0], t[1], t[2]], [t[0], t[1], f[2]], [t[0], f[1], f[2]], [t[0], f[1], t[2]]],
            [16.0 - t[2], 16.0 - t[1], 16.0 - f[2], 16.0 - f[1]],
            [1.0, 0.0, 0.0],
        ),
    }
}

struct Canvas {
    size: u32,
    color: Vec<[f32; 4]>,
    depth: Vec<f32>,
}

impl Canvas {
    fn new(size: u32) -> Canvas {
        Canvas { size, color: vec![[0.0; 4]; (size * size) as usize], depth: vec![f32::NEG_INFINITY; (size * size) as usize] }
    }
}

/// One quad: screen corners with depth, the UV at each corner, its texture and brightness.
fn fill(
    canvas: &mut Canvas,
    points: [[f32; 3]; 4],
    uvs: [[f32; 2]; 4],
    image: &RgbaImage,
    light: f32,
    tint: Option<[f32; 3]>,
    pass_solid: bool,
) {
    let s = canvas.size as f32;
    for tri in [[0usize, 1, 2], [0, 2, 3]] {
        let [a, b, c] = tri.map(|i| points[i]);
        let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if area.abs() < 1e-6 {
            continue;
        }
        let min_x = a[0].min(b[0]).min(c[0]).floor().max(0.0) as i32;
        let max_x = a[0].max(b[0]).max(c[0]).ceil().min(s) as i32;
        let min_y = a[1].min(b[1]).min(c[1]).floor().max(0.0) as i32;
        let max_y = a[1].max(b[1]).max(c[1]).ceil().min(s) as i32;
        for py in min_y..max_y {
            for px in min_x..max_x {
                let (x, y) = (px as f32 + 0.5, py as f32 + 0.5);
                let w0 = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / area;
                let w1 = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }
                let z = w0 * a[2] + w1 * b[2] + w2 * c[2];
                let at = (py as u32 * canvas.size + px as u32) as usize;
                if z < canvas.depth[at] - 1e-4 {
                    continue;
                }
                let [ua, ub, uc] = tri.map(|i| uvs[i]);
                let u = w0 * ua[0] + w1 * ub[0] + w2 * uc[0];
                let v = w0 * ua[1] + w1 * ub[1] + w2 * uc[1];
                let tx = ((u / 16.0 * image.width() as f32).floor() as i64).clamp(0, i64::from(image.width()) - 1) as u32;
                let ty = ((v / 16.0 * image.height() as f32).floor() as i64).clamp(0, i64::from(image.height()) - 1) as u32;
                let Rgba([r, g, bl, alpha]) = *image.get_pixel(tx, ty);
                if alpha < 8 {
                    continue;
                }
                let solid = alpha >= 250;
                if solid != pass_solid {
                    continue;
                }
                let mut rgb = [r as f32 / 255.0, g as f32 / 255.0, bl as f32 / 255.0];
                if let Some(tint) = tint {
                    for i in 0..3 {
                        rgb[i] *= tint[i];
                    }
                }
                let rgb = rgb.map(|one| (one * light).min(1.0));
                if solid {
                    canvas.color[at] = [rgb[0], rgb[1], rgb[2], 1.0];
                    canvas.depth[at] = z;
                } else {
                    let a = alpha as f32 / 255.0;
                    let under = canvas.color[at];
                    let out_a = a + under[3] * (1.0 - a);
                    let mix = |top: f32, low: f32| if out_a > 0.0 { (top * a + low * under[3] * (1.0 - a)) / out_a } else { 0.0 };
                    canvas.color[at] = [mix(rgb[0], under[0]), mix(rgb[1], under[1]), mix(rgb[2], under[2]), out_a];
                }
            }
        }
    }
}

/// Draws a model made of element boxes, or None when it has none.
pub fn draw_elements_tinted(
    src: &mut dyn Source,
    cache: &mut HashMap<String, Option<RgbaImage>>,
    model: &Model,
    tints: &[Option<[f32; 3]>],
    size: u32,
) -> Option<RgbaImage> {
    let elements = model.elements.as_ref()?;
    let gui = Gui::of(model.gui.as_ref());
    let front = model.front_light.unwrap_or(false);
    let mut quads = Vec::new();
    for element in elements {
        let from = v3(element.get("from"), [0.0; 3]);
        let to = v3(element.get("to"), [16.0; 3]);
        let spin = element.get("rotation");
        let axis = spin.and_then(|one| one.get("axis")).and_then(Value::as_str).map(|one| match one {
            "x" => 0,
            "y" => 1,
            _ => 2,
        });
        let angle = spin.and_then(|one| one.get("angle")).and_then(Value::as_f64).unwrap_or(0.0) as f32;
        let origin = v3(spin.and_then(|one| one.get("origin")), [8.0; 3]);
        let rescale = spin.and_then(|one| one.get("rescale")).and_then(Value::as_bool).unwrap_or(false);
        let Some(faces) = element.get("faces").and_then(Value::as_object) else { continue };
        for name in FACES {
            let Some(face) = faces.get(name) else { continue };
            let Some(texture_name) = face.get("texture").and_then(Value::as_str).and_then(|one| resolve(&model.textures, one)) else {
                continue;
            };
            let Some(image) = texture(src, cache, &texture_name) else { continue };
            let (points, default_uv, normal) = corners(name, from, to);
            let uv = face.get("uv").and_then(Value::as_array).filter(|one| one.len() == 4).map_or(default_uv, |list| {
                let at = |i: usize| list[i].as_f64().unwrap_or(0.0) as f32;
                [at(0), at(1), at(2), at(3)]
            });
            let corner_uv = [[uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]], [uv[0], uv[3]]];
            let turns = ((face.get("rotation").and_then(Value::as_i64).unwrap_or(0) / 90).rem_euclid(4)) as usize;
            let uvs: [[f32; 2]; 4] = std::array::from_fn(|i| corner_uv[(i + 4 - turns) % 4]);
            let place = |p: V3| -> V3 {
                let mut q = p;
                if let Some(axis) = axis {
                    let moved = [q[0] - origin[0], q[1] - origin[1], q[2] - origin[2]];
                    let mut turned = rotate(moved, axis, angle);
                    if rescale && angle != 0.0 {
                        let grow = 1.0 / angle.to_radians().cos();
                        for (i, one) in turned.iter_mut().enumerate() {
                            if i != axis {
                                *one *= grow;
                            }
                        }
                    }
                    q = [turned[0] + origin[0], turned[1] + origin[1], turned[2] + origin[2]];
                }
                gui.place([q[0] / 16.0 - 0.5, q[1] / 16.0 - 0.5, q[2] / 16.0 - 0.5])
            };
            let placed = points.map(place);
            let mut turned_normal = normal;
            if let Some(axis) = axis {
                turned_normal = rotate(turned_normal, axis, angle);
            }
            let n = gui.turn(turned_normal);
            let light = if front || n[1] > 0.5 {
                1.0
            } else if n[1] < -0.5 {
                0.5
            } else if n[0] <= 0.0 {
                0.8
            } else {
                0.62
            };
            let s = size as f32;
            let screen = placed.map(|p| [(p[0] + 0.5) * s, (0.5 - p[1]) * s, p[2]]);
            let tint = face
                .get("tintindex")
                .and_then(Value::as_i64)
                .and_then(|index| usize::try_from(index).ok())
                .and_then(|index| tints.get(index).copied().flatten());
            quads.push((screen, uvs, image, light, tint));
        }
    }
    if quads.is_empty() {
        return None;
    }
    let mut canvas = Canvas::new(size);
    for (screen, uvs, image, light, tint) in &quads {
        fill(&mut canvas, *screen, *uvs, image, *light, *tint, true);
    }
    // See-through texels after the solid ones, far to near.
    let mut order: Vec<usize> = (0..quads.len()).collect();
    let mid = |i: usize| quads[i].0.iter().map(|p| p[2]).sum::<f32>();
    order.sort_by(|a, b| mid(*a).total_cmp(&mid(*b)));
    for i in order {
        let (screen, uvs, image, light, tint) = &quads[i];
        fill(&mut canvas, *screen, *uvs, image, *light, *tint, false);
    }
    let mut out = RgbaImage::new(size, size);
    for (at, pixel) in canvas.color.iter().enumerate() {
        let to = |one: f32| (one * 255.0).round().clamp(0.0, 255.0) as u8;
        out.put_pixel(at as u32 % size, at as u32 / size, Rgba([to(pixel[0]), to(pixel[1]), to(pixel[2]), to(pixel[3])]));
    }
    Some(out)
}

/// A flat item: its layers stacked, each stretched to the icon.
pub fn draw_layers(
    src: &mut dyn Source,
    cache: &mut HashMap<String, Option<RgbaImage>>,
    model: &Model,
    tints: &[Option<[f32; 3]>],
    size: u32,
) -> Option<RgbaImage> {
    let mut out: Option<RgbaImage> = None;
    for layer in 0..5 {
        let Some(name) = resolve(&model.textures, &format!("layer{layer}")) else { break };
        let Some(image) = texture(src, cache, &name) else { continue };
        let mut image = image::imageops::resize(&image, size, size, image::imageops::FilterType::Nearest);
        if let Some(Some(tint)) = tints.get(layer) {
            for pixel in image.pixels_mut() {
                for i in 0..3 {
                    pixel[i] = (f32::from(pixel[i]) * tint[i]).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
        match out.as_mut() {
            Some(base) => image::imageops::overlay(base, &image, 0, 0),
            None => out = Some(image),
        }
    }
    out
}

/// What an item shows in the inventory (\`items/<id>.json\` since 1.21.4): its model, the special renderer if any, and
/// the colour for each tint index.
pub struct ItemEntry {
    pub model: String,
    pub special: Option<Value>,
    pub tints: Vec<Option<[f32; 3]>>,
}

fn rgb_of(value: i64) -> [f32; 3] {
    let value = value as u32;
    [((value >> 16) & 255) as f32 / 255.0, ((value >> 8) & 255) as f32 / 255.0, (value & 255) as f32 / 255.0]
}

fn tint_of(value: &Value) -> Option<[f32; 3]> {
    let kind = value.get("type").and_then(Value::as_str).unwrap_or_default().trim_start_matches("minecraft:");
    if let Some(one) = value.get("value").or_else(|| value.get("default")).and_then(Value::as_i64) {
        return Some(rgb_of(one));
    }
    match kind {
        "grass" => Some(rgb_of(0x91bd59)),
        "constant" | "dye" | "potion" | "firework" | "map_color" | "team" | "custom_model_data" => None,
        _ => None,
    }
}

pub fn item_entry(src: &mut dyn Source, id: &str) -> Option<ItemEntry> {
    fn find(value: &Value) -> Option<ItemEntry> {
        match value {
            Value::Object(map) => {
                let kind = map.get("type").and_then(Value::as_str).unwrap_or_default().trim_start_matches("minecraft:");
                let tints =
                    || map.get("tints").and_then(Value::as_array).map(|list| list.iter().map(tint_of).collect()).unwrap_or_default();
                if kind == "model" {
                    if let Some(model) = map.get("model").and_then(Value::as_str) {
                        return Some(ItemEntry { model: model.to_string(), special: None, tints: tints() });
                    }
                }
                if kind == "special" {
                    let base = map.get("base").and_then(Value::as_str).unwrap_or_default().to_string();
                    return Some(ItemEntry { model: base, special: map.get("model").cloned(), tints: Vec::new() });
                }
                // Selects and conditions: their fallback first, else the first case.
                ["fallback", "on_false", "on_true", "cases", "entries", "model"]
                    .iter()
                    .find_map(|key| map.get(*key).and_then(find))
                    .or_else(|| map.values().find_map(find))
            }
            Value::Array(list) => list.iter().find_map(find),
            _ => None,
        }
    }
    let raw = src.bytes(&format!("assets/minecraft/items/{id}.json"))?;
    let json = serde_json::from_slice::<Value>(&raw).ok()?;
    find(json.get("model")?)
}

/// The faces of one box from an entity texture, laid out the way the game's model parts are (\`(u, v)\` is the box's
/// corner in the texture, in pixels). \`flipped\`: the part is turned upside down into the block (heads, shulker boxes,
/// banners), so its \`-y\` side is the top and its \`-z\` side faces south; otherwise it stands as built (chests).
fn box_faces(at: (f32, f32), size: (f32, f32, f32), texture: (u32, u32), flipped: bool, tint: bool) -> Value {
    let (u, v) = at;
    let (w, h, d) = size;
    let su = 16.0 / texture.0 as f32;
    let sv = 16.0 / texture.1 as f32;
    let face = |u0: f32, v0: f32, u1: f32, v1: f32| {
        let mut one = serde_json::json!({ "texture": "#t", "uv": [u0 * su, v0 * sv, u1 * su, v1 * sv] });
        if tint {
            one["tintindex"] = serde_json::json!(0);
        }
        one
    };
    if flipped {
        serde_json::json!({
            "up": face(u + d, v, u + d + w, v + d),
            "down": face(u + d + w, v + d, u + d + w + w, v),
            "west": face(u, v + d, u + d, v + d + h),
            "south": face(u + d, v + d, u + d + w, v + d + h),
            "east": face(u + d + w, v + d, u + d + w + d, v + d + h),
            "north": face(u + d + w + d, v + d, u + d + w + d + w, v + d + h),
        })
    } else {
        serde_json::json!({
            "up": face(u + d + w, v + d, u + d + w + w, v),
            "down": face(u + d, v, u + d + w, v + d),
            "west": face(u, v + d + h, u + d, v + d),
            "north": face(u + d, v + d + h, u + d + w, v + d),
            "east": face(u + d + w, v + d + h, u + d + w + d, v + d),
            "south": face(u + d + w + d, v + d + h, u + d + w + d + w, v + d),
        })
    }
}

fn entity_box(from: V3, to: V3, at: (f32, f32), texture: (u32, u32), flipped: bool) -> Value {
    entity_box_tinted(from, to, at, texture, flipped, false)
}

fn entity_box_tinted(from: V3, to: V3, at: (f32, f32), texture: (u32, u32), flipped: bool, tint: bool) -> Value {
    let size = (to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    serde_json::json!({ "from": from, "to": to, "faces": box_faces(at, size, texture, flipped, tint) })
}

/// A box given in the entity's own space (y down, front at -z), turned upside down into the block the way the game's
/// head items are: centred on x and z, \`lift\` entity pixels above the floor, and scaled by \`scale\`.
fn flipped_part(from: V3, to: V3, at: (f32, f32), texture: (u32, u32), scale: f32, lift: f32) -> Value {
    let a = [8.0 + from[0] * scale, (lift - to[1]) * scale, 8.0 - to[2] * scale];
    let b = [8.0 + to[0] * scale, (lift - from[1]) * scale, 8.0 - from[2] * scale];
    let mut part = entity_box(a, b, at, texture, true);
    // The faces are laid out for the box's size in texture pixels, not its scaled size.
    part["faces"] = box_faces(at, (to[0] - from[0], to[1] - from[1], to[2] - from[2]), texture, true, false);
    part
}

fn dye(name: &str) -> [f32; 3] {
    rgb_of(match name {
        "orange" => 0xf9801d,
        "magenta" => 0xc74ebd,
        "light_blue" => 0x3ab3da,
        "yellow" => 0xfed83d,
        "lime" => 0x80c71f,
        "pink" => 0xf38baa,
        "gray" => 0x474f52,
        "light_gray" => 0x9d9d97,
        "cyan" => 0x169c9c,
        "purple" => 0x8932b8,
        "blue" => 0x3c44aa,
        "brown" => 0x835432,
        "green" => 0x5e7c16,
        "red" => 0xb02e26,
        "black" => 0x1d1d21,
        _ => 0xf9fffe,
    })
}

fn named(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(|one| one.trim_start_matches("minecraft:").to_string())
}

/// Items the game draws with its entity renderers (chests, shulker boxes, heads, banners), rebuilt from their entity
/// textures as boxes. None for the ones not covered.
fn draw_special(
    src: &mut dyn Source,
    cache: &mut HashMap<String, Option<RgbaImage>>,
    special: &Value,
    base: Option<Model>,
    size: u32,
) -> Option<RgbaImage> {
    let kind = named(special, "type")?;
    let gui = base.and_then(|one| one.gui);
    let build = |src: &mut dyn Source,
                 cache: &mut HashMap<String, Option<RgbaImage>>,
                 texture_name: String,
                 elements: Vec<Value>,
                 tints: &[Option<[f32; 3]>]| {
        let mut model = Model { gui: gui.clone(), ..Model::default() };
        model.textures.insert("t".into(), texture_name);
        model.elements = Some(elements);
        draw_elements_tinted(src, cache, &model, tints, size)
    };
    match kind.as_str() {
        "shulker_box" => {
            let name = named(special, "texture").unwrap_or_else(|| "shulker".into());
            let texture_name = format!("entity/shulker/{name}");
            let image = texture(src, cache, &texture_name)?;
            let dims = (image.width() * 64 / image.width().max(1), image.height() * 64 / image.width().max(1));
            let elements = vec![
                entity_box([0.0, 0.0, 0.0], [16.0, 8.0, 16.0], (0.0, 28.0), dims, true),
                entity_box([0.0, 4.0, 0.0], [16.0, 16.0, 16.0], (0.0, 0.0), dims, true),
            ];
            build(src, cache, texture_name, elements, &[])
        }
        "chest" => {
            let name = named(special, "texture").unwrap_or_else(|| "normal".into());
            let texture_name = format!("entity/chest/{name}");
            texture(src, cache, &texture_name)?;
            let elements = vec![
                entity_box([1.0, 0.0, 1.0], [15.0, 10.0, 15.0], (0.0, 19.0), (64, 64), false),
                entity_box([1.0, 9.0, 1.0], [15.0, 14.0, 15.0], (0.0, 0.0), (64, 64), false),
                entity_box([7.0, 7.0, 15.0], [9.0, 11.0, 16.0], (0.0, 0.0), (64, 64), false),
            ];
            build(src, cache, texture_name, elements, &[])
        }
        "head" | "player_head" => {
            let kind = if kind == "player_head" { "player".to_string() } else { named(special, "kind").unwrap_or_default() };
            let texture_name = match named(special, "texture") {
                Some(own) => format!("entity/{own}"),
                None => match kind.as_str() {
                    "skeleton" => "entity/skeleton/skeleton".into(),
                    "wither_skeleton" => "entity/skeleton/wither_skeleton".into(),
                    "zombie" => "entity/zombie/zombie".into(),
                    "creeper" => "entity/creeper/creeper".into(),
                    "piglin" => "entity/piglin/piglin".into(),
                    "player" => "entity/player/wide/steve".into(),
                    "dragon" => "entity/enderdragon/dragon".into(),
                    _ => return None,
                },
            };
            if kind == "piglin" {
                texture(src, cache, &texture_name)?;
                let dims = (64, 64);
                let elements = vec![
                    flipped_part([-5.0, -8.0, -4.0], [5.0, 0.0, 4.0], (0.0, 0.0), dims, 1.0, 0.0),
                    flipped_part([-2.0, -4.0, -5.0], [2.0, 0.0, -4.0], (31.0, 1.0), dims, 1.0, 0.0),
                    flipped_part([5.0, -6.0, -2.0], [6.0, -1.0, 2.0], (51.0, 6.0), dims, 1.0, 0.0),
                    flipped_part([-6.0, -6.0, -2.0], [-5.0, -1.0, 2.0], (39.0, 6.0), dims, 1.0, 0.0),
                ];
                return build(src, cache, texture_name, elements, &[]);
            }
            if kind == "dragon" {
                texture(src, cache, &texture_name)?;
                let dims = (256, 256);
                let s = 0.75;
                let elements = vec![
                    flipped_part([-8.0, -8.0, -10.0], [8.0, 8.0, 6.0], (112.0, 30.0), dims, s, 8.0),
                    flipped_part([-6.0, -1.0, -24.0], [6.0, 4.0, -8.0], (176.0, 44.0), dims, s, 8.0),
                    flipped_part([-6.0, 4.0, -24.0], [6.0, 8.0, -8.0], (176.0, 65.0), dims, s, 8.0),
                    flipped_part([-5.0, -3.0, -22.0], [-3.0, -1.0, -18.0], (112.0, 0.0), dims, s, 8.0),
                    flipped_part([3.0, -3.0, -22.0], [5.0, -1.0, -18.0], (112.0, 0.0), dims, s, 8.0),
                    flipped_part([-5.0, -12.0, -4.0], [-3.0, -8.0, 2.0], (0.0, 0.0), dims, s, 8.0),
                    flipped_part([3.0, -12.0, -4.0], [5.0, -8.0, 2.0], (0.0, 0.0), dims, s, 8.0),
                ];
                return build(src, cache, texture_name, elements, &[]);
            }
            let image = texture(src, cache, &texture_name)?;
            let dims = (64, (64 * image.height() / image.width().max(1)).max(32));
            let mut elements = vec![entity_box([4.0, 0.0, 4.0], [12.0, 8.0, 12.0], (0.0, 0.0), dims, true)];
            if dims.1 == 64 {
                elements.push(entity_box([3.75, -0.25, 3.75], [12.25, 8.25, 12.25], (32.0, 0.0), dims, true));
            }
            build(src, cache, texture_name, elements, &[])
        }
        "banner" => {
            // The standing banner, scaled by 2/3 and turned upside down into the block as the game's item does.
            let color = dye(&named(special, "color").unwrap_or_default());
            let k = 2.0 / 3.0;
            let place = |x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32| -> (V3, V3) {
                let a = [8.0 + x0 * k, -y1 * k, 8.0 - z1 * k];
                let b = [8.0 + x1 * k, -y0 * k, 8.0 - z0 * k];
                (a, b)
            };
            let (flag_a, flag_b) = place(-10.0, -44.0, -2.0, 10.0, -4.0, -1.0);
            let (pole_a, pole_b) = place(-1.0, -42.0, -1.0, 1.0, 0.0, 1.0);
            let (bar_a, bar_b) = place(-10.0, -44.0, -1.0, 10.0, -42.0, 1.0);
            let elements = vec![
                entity_box_tinted(flag_a, flag_b, (0.0, 0.0), (64, 64), true, true),
                entity_box(pole_a, pole_b, (44.0, 0.0), (64, 64), true),
                entity_box(bar_a, bar_b, (0.0, 42.0), (64, 64), true),
            ];
            build(src, cache, "entity/banner/banner_base".into(), elements, &[Some(color)])
        }
        _ => None,
    }
}

/// An item's inventory icon drawn from its model, or None when this can't draw it (the caller has a simpler look).
pub fn draw_item(src: &mut dyn Source, cache: &mut HashMap<String, Option<RgbaImage>>, id: &str, size: u32) -> Option<RgbaImage> {
    let entry = item_entry(src, id).unwrap_or_else(|| ItemEntry { model: format!("item/{id}"), special: None, tints: Vec::new() });
    let model = load_model(src, &entry.model);
    if let Some(special) = &entry.special {
        return draw_special(src, cache, special, model, size);
    }
    let model = model?;
    if model.builtin.as_deref() == Some("generated") || (model.elements.is_none() && model.textures.contains_key("layer0")) {
        return draw_layers(src, cache, &model, &entry.tints, size);
    }
    draw_elements_tinted(src, cache, &model, &entry.tints, size)
}
