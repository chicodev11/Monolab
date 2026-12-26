use std::collections::HashMap;

use fastnbt::Value;

use super::createparts::{Move, Part};

const TUBE: &str = "nixie.";
const TANK: &str = "tank.";
const FLAG: &str = "flag.";
const BELT: &str = "casing.";
const BUCKETS: f64 = 8.0;
const DROPLETS: f64 = 81_000.0;
const MILLIS: f64 = 1000.0;
const WIDEST: i64 = 3;
const TALLEST: i64 = 64;
const CENTER: [f32; 3] = [8.0; 3];
const START: [f32; 3] = [0.0; 3];

#[derive(Clone, Debug, PartialEq)]
pub enum Extra {
    Fluid { id: String, from: [f32; 3], to: [f32; 3] },
    Letter { code: u8, top: f32, bright: u32, dark: u32 },
}

fn safe(name: &str) -> bool {
    !name.is_empty() && name.len() <= 60 && name.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || one == b'_')
}

fn spoken(value: &serde_json::Value, out: &mut String) {
    match value {
        serde_json::Value::String(one) => out.push_str(one),
        serde_json::Value::Array(all) => all.iter().for_each(|one| spoken(one, out)),
        serde_json::Value::Object(map) => ["text", "extra"].iter().filter_map(|key| map.get(*key)).for_each(|one| spoken(one, out)),
        _ => {}
    }
}

fn written(value: &Value, out: &mut String) {
    match value {
        Value::String(one) => match serde_json::from_str::<serde_json::Value>(one) {
            Ok(found) if one.starts_with(['"', '{', '[']) => spoken(&found, out),
            _ => out.push_str(one),
        },
        Value::List(all) => all.iter().for_each(|one| written(one, out)),
        Value::Compound(map) => ["text", "extra"].iter().filter_map(|key| map.get(*key)).for_each(|one| written(one, out)),
        _ => {}
    }
}

pub fn tube(text: Option<&Value>, index: Option<&Value>, strength: Option<&Value>) -> Option<String> {
    let number = |one: Option<&Value>| one.and_then(Value::as_i64);
    let pair = match text {
        Some(text) => {
            let mut all = String::new();
            written(text, &mut all);
            let from = usize::try_from(number(index).unwrap_or(0)).ok()?.checked_mul(2)?;
            let mut rest = all.chars().skip(from);
            [rest.next(), rest.next()].map(|one| one.unwrap_or(' '))
        }
        None => {
            let power = number(strength)?.clamp(0, 15) as u8;
            [if power < 10 { '0' } else { '1' }, char::from(b'0' + power % 10)]
        }
    };
    let codes = pair.map(|one| if one.is_ascii_graphic() { one as u32 } else { 32 });
    (codes != [32, 32]).then(|| format!("{TUBE}{}.{}", codes[0], codes[1]))
}

pub fn tank(fluid: Option<&Value>, content: Option<&Value>, size: Option<&Value>, height: Option<&Value>) -> Option<String> {
    let map = |one: Option<&Value>| match one {
        Some(Value::Compound(own)) => Some(own.clone()),
        _ => None,
    };
    let modern = map(fluid);
    let unit = if modern.is_some() { DROPLETS } else { MILLIS };
    let own = modern.or_else(|| {
        let content = map(content)?;
        if content.contains_key("FluidName") {
            return Some(content);
        }
        map(content.get("Fluid"))
    })?;
    let id = match own.get("id").or_else(|| own.get("FluidName"))? {
        Value::String(one) => one.as_str(),
        _ => return None,
    };
    let (space, name) = id.split_once(':').unwrap_or(("minecraft", id));
    if !safe(space) || !safe(name) {
        return None;
    }
    let amount = own.get("amount").or_else(|| own.get("Amount"))?.as_f64().filter(|one| one.is_finite())?;
    let side = |one: Option<&Value>, most: i64| one.and_then(Value::as_i64).unwrap_or(1).clamp(1, most);
    let (width, tall) = (side(size, WIDEST), side(height, TALLEST));
    let share = (amount / ((width * width * tall) as f64 * BUCKETS * unit)).clamp(0.0, 1.0);
    let level = (share * 50.0).ceil() as i64;
    (level > 0).then(|| format!("{TANK}{space}.{name}.{width}.{tall}.{level}"))
}

pub fn belt(casing: Option<&Value>, covered: Option<&Value>) -> Option<String> {
    let Value::String(casing) = casing? else { return None };
    let casing = casing.to_ascii_lowercase();
    let covered = covered.and_then(Value::as_i64).is_some_and(|one| one != 0);
    matches!(casing.as_str(), "andesite" | "brass").then(|| format!("{BELT}{casing}.{}", u8::from(covered)))
}

pub fn target(value: Option<&Value>) -> Option<[i32; 3]> {
    let all: Vec<i32> = match value? {
        Value::IntArray(all) => all.iter().copied().collect(),
        Value::Compound(map) => {
            ["X", "Y", "Z"].iter().filter_map(|key| map.get(*key)?.as_i64().and_then(|one| i32::try_from(one).ok())).collect()
        }
        _ => return None,
    };
    <[i32; 3]>::try_from(all).ok().filter(|all| all.iter().all(|one| one.abs() <= 256))
}

pub fn flag(track: &str, away: [i32; 3], ahead: bool) -> Option<String> {
    let shape = track.split_once("shape=")?.1.split([',', ']']).next()?;
    let (x, z) = match shape {
        "xo" | "te" | "cr_o" => (1, 0),
        "tw" => (-1, 0),
        "zo" | "ts" => (0, 1),
        "tn" => (0, -1),
        "pd" | "cr_pdx" | "cr_pdz" => (1, 1),
        "nd" | "cr_d" | "cr_ndx" | "cr_ndz" => (-1, 1),
        "an" => (0, 1),
        "as" => (0, -1),
        "ae" => (-1, 0),
        "aw" => (1, 0),
        _ => return None,
    };
    let sign = if ahead { 1 } else { -1 };
    let (x, z) = (x * sign, z * sign);
    let (yaw, right) = match (x, z) {
        (_, -1) => (180, [1, 0]),
        (_, 1) => (0, [-1, 0]),
        (1, _) => (270, [0, 1]),
        _ => (90, [0, -1]),
    };
    let flipped = away[0] * right[0] + away[2] * right[1] > 0;
    Some(format!("{FLAG}{}.{}", (630 - yaw) % 360, u8::from(flipped)))
}

fn colors(name: &str) -> (u32, u32) {
    match name.strip_suffix("_nixie_tube").unwrap_or("orange") {
        "black" => (0x45403b, 0x21201f),
        "red" => (0xb13937, 0x632737),
        "green" => (0x208a46, 0x1d6045),
        "brown" => (0xac855c, 0x68533e),
        "blue" => (0x5391e1, 0x504b90),
        "gray" => (0x5d666f, 0x313538),
        "light_gray" => (0x95969b, 0x707070),
        "purple" => (0x9f54ae, 0x63366c),
        "cyan" => (0x3eabb4, 0x3c7872),
        "pink" => (0xd5a8cb, 0xb86b95),
        "lime" => (0xa3df55, 0x4fb16f),
        "yellow" => (0xe6d756, 0xe9ac29),
        "light_blue" => (0x69ced2, 0x508aa5),
        "magenta" => (0xf062b0, 0xc04488),
        "white" => (0xedeae5, 0xbbb6b0),
        _ => (0xee9246, 0xd94927),
    }
}

fn special(extra: Extra, moves: Vec<Move>) -> Part {
    Part { extra: Some(extra), ..Part::of(String::new(), moves) }
}

pub fn tubes(name: &str, props: &HashMap<String, String>, deco: &str) -> Vec<Part> {
    let turn = match props.get("facing").map(String::as_str) {
        Some("east") => 90.0,
        Some("west") => -90.0,
        Some("north") => 180.0,
        _ => 0.0,
    };
    let face = props.get("double_face").map_or("floor", String::as_str);
    let (yaw, roll) = match face {
        "wall_reversed" => (turn + 90.0, 90.0),
        "wall" => (turn - 90.0, -90.0),
        _ => (turn - 90.0, 0.0),
    };
    let base = vec![Move::Shift(CENTER), Move::Spin(1, yaw, START), Move::Spin(2, roll, START)];
    let over = face == "ceiling" || props.get("facing").is_some_and(|one| one == "down");
    let mut glass = base.clone();
    if over {
        glass.push(Move::Spin(2, 180.0, START));
    }
    let mut out = vec![Part::of("create:block/nixie_tube/tube".into(), glass)];
    let codes = deco.strip_prefix(TUBE).unwrap_or("").split('.').filter_map(|one| one.parse::<u8>().ok());
    let (bright, dark) = colors(name);
    let top = if face == "ceiling" { 5.0 } else { 3.0 };
    for (code, side) in codes.zip([-4.0, 4.0]) {
        if (33..127).contains(&code) {
            let mut moves = base.clone();
            moves.extend([Move::Shift([side, 0.0, 0.0]), Move::Stretch([0.8; 3])]);
            out.push(special(Extra::Letter { code, top, bright, dark }, moves));
        }
    }
    out
}

pub fn filled(deco: &str) -> Vec<Part> {
    let words: Vec<&str> = deco.strip_prefix(TANK).unwrap_or("").split('.').collect();
    let [space, name, width, tall, level] = words[..] else { return Vec::new() };
    let number = |one: &str, most: i64| one.parse::<i64>().ok().filter(|one| (1..=most).contains(one)).map(|one| one as f32);
    let (Some(width), Some(tall), Some(level)) = (number(width, WIDEST), number(tall, TALLEST), number(level, 50)) else {
        return Vec::new();
    };
    let edge = 1.125;
    let to = [width * 16.0 - edge, 5.0 + (tall * 16.0 - 9.0) * level / 50.0, width * 16.0 - edge];
    vec![special(Extra::Fluid { id: format!("{space}:{name}"), from: [edge, 5.0, edge], to }, Vec::new())]
}

pub fn covers(props: &HashMap<String, String>, deco: &str) -> Vec<Part> {
    let Some((casing, "1")) = deco.strip_prefix(BELT).and_then(|one| one.split_once('.')) else { return Vec::new() };
    let axis = if props.get("facing").is_some_and(|one| one == "east" || one == "west") { "x" } else { "z" };
    vec![Part::of(format!("create:block/belt_cover/{casing}_belt_cover_{axis}"), Vec::new())]
}

pub fn recased(deco: &str, texture: &str) -> Option<String> {
    let rest = texture.strip_prefix("create:block/belt/brass_").filter(|one| one.starts_with("casing_") || *one == "belt_casing")?;
    deco.starts_with("casing.andesite").then(|| format!("create:block/belt/andesite_{rest}"))
}

pub fn raised(props: &HashMap<String, String>, deco: &str) -> Vec<Part> {
    let Some((yaw, flipped)) = deco.strip_prefix(FLAG).and_then(|one| one.split_once('.')) else { return Vec::new() };
    let Ok(yaw) = yaw.parse::<f32>() else { return Vec::new() };
    let flipped = flipped == "1";
    let look = if props.get("assembling").is_some_and(|one| one == "true") { "assemble" } else { "off" };
    let side = if flipped { 14.0 - 0.03125 } else { 2.0 + 0.03125 };
    let mut moves =
        vec![Move::Spin(1, yaw, CENTER), Move::Shift([0.03125, 9.5, side]), Move::Spin(0, if flipped { 270.0 } else { -270.0 }, START)];
    if !flipped {
        moves.push(Move::Spin(1, 180.0, [0.5, 0.0, 0.0]));
    }
    vec![Part::of(format!("create:block/track_station/flag_{look}"), moves)]
}

type Sheet = ([[f32; 3]; 4], [[f32; 2]; 4]);

pub fn letter_faces(code: u8, top: f32, wide: f32) -> Vec<(Sheet, usize)> {
    let (u, v) = (f32::from(code % 16) / 16.0, f32::from(code / 16) / 16.0);
    let span = wide / 128.0;
    let left = (wide + 0.5) / -2.0;
    let face = |by: [f32; 3], back: bool| {
        let (from, to) = (left + by[0], left + by[0] + wide);
        let (high, low) = (top + by[1], top + by[1] - 8.0);
        let (first, last) = if back { (-from, -to) } else { (from, to) };
        let (near, far) = (u, u + span);
        (
            [[first, high, by[2]], [last, high, by[2]], [first, low, by[2]], [last, low, by[2]]],
            [[near, v], [far, v], [near, v + 0.0625], [far, v + 0.0625]],
        )
    };
    vec![(face([0.0; 3], false), 0), (face([0.5, -0.5, -0.0625], false), 1), (face([0.0, 0.0, -0.125], true), 1)]
}

pub fn fluid_faces(from: [f32; 3], to: [f32; 3]) -> Vec<Sheet> {
    let cuts = |axis: usize| {
        let mut out = vec![from[axis]];
        let mut next = (from[axis] / 16.0).floor() * 16.0 + 16.0;
        while next < to[axis] {
            out.push(next);
            next += 16.0;
        }
        out.push(to[axis]);
        out.windows(2).map(|one| (one[0], one[1])).collect::<Vec<_>>()
    };
    let within = |at: f32, base: f32| (at - (base / 16.0).floor() * 16.0) / 16.0;
    let mut out = Vec::new();
    for (x0, x1) in cuts(0) {
        for (z0, z1) in cuts(2) {
            let (a, b, c, d) = (within(x0, x0), within(x1, x0), within(z0, z0), within(z1, z0));
            out.push(([[x0, to[1], z0], [x1, to[1], z0], [x0, to[1], z1], [x1, to[1], z1]], [[a, c], [b, c], [a, d], [b, d]]));
        }
    }
    for (y0, y1) in cuts(1) {
        let (low, high) = (1.0 - within(y0, y0), 1.0 - within(y1, y0));
        for (x0, x1) in cuts(0) {
            let (a, b) = (within(x0, x0), within(x1, x0));
            let uvs = [[a, high], [b, high], [a, low], [b, low]];
            out.push(([[x0, y1, to[2]], [x1, y1, to[2]], [x0, y0, to[2]], [x1, y0, to[2]]], uvs));
            out.push(([[x1, y1, from[2]], [x0, y1, from[2]], [x1, y0, from[2]], [x0, y0, from[2]]], uvs));
        }
        for (z0, z1) in cuts(2) {
            let (a, b) = (within(z0, z0), within(z1, z0));
            let uvs = [[a, high], [b, high], [a, low], [b, low]];
            out.push(([[to[0], y1, z1], [to[0], y1, z0], [to[0], y0, z1], [to[0], y0, z0]], uvs));
            out.push(([[from[0], y1, z0], [from[0], y1, z1], [from[0], y0, z0], [from[0], y0, z1]], uvs));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nbt(pairs: Vec<(&str, Value)>) -> Value {
        Value::Compound(pairs.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    #[test]
    fn reads_what_a_tube_shows() {
        let text = |one: &str| Value::String(one.into());
        assert_eq!(tube(None, None, Some(&Value::Int(13))).as_deref(), Some("nixie.49.51"));
        assert_eq!(tube(Some(&text("\"Hello\"")), Some(&Value::Int(1)), None).as_deref(), Some("nixie.108.108"));
        assert_eq!(tube(Some(&nbt(vec![("text", text("Hi"))])), None, None).as_deref(), Some("nixie.72.105"));
        assert_eq!(tube(Some(&text("한글")), None, None), None);
        assert_eq!(tubes("nixie_tube", &HashMap::new(), "nixie.72.32").len(), 2);
    }

    #[test]
    fn fills_a_tank_from_both_loaders() {
        let fluid = |amount: i32| nbt(vec![("id", Value::String("minecraft:water".into())), ("amount", Value::Int(amount))]);
        let (two, three) = (Value::Int(2), Value::Int(3));
        let fabric = tank(Some(&fluid(81_000 * 48)), None, Some(&two), Some(&three));
        let forge = tank(None, Some(&nbt(vec![("Fluid", fluid(48_000))])), Some(&two), Some(&three));
        assert_eq!(fabric.as_deref(), Some("tank.minecraft.water.2.3.25"));
        assert_eq!(fabric, forge);
        let parts = filled(fabric.as_deref().unwrap());
        assert_eq!(
            parts[0].extra,
            Some(Extra::Fluid { id: "minecraft:water".into(), from: [1.125, 5.0, 1.125], to: [30.875, 24.5, 30.875] })
        );
        assert_eq!(fluid_faces([1.0, 5.0, 1.0], [31.0, 24.0, 31.0]).len(), 4 + 2 * 8);
        assert!(filled("tank.minecraft.water.9.3.25").is_empty());
    }

    #[test]
    fn dresses_belts_and_raises_flags() {
        let casing = Value::String("ANDESITE".into());
        assert_eq!(belt(Some(&casing), Some(&Value::Byte(1))).as_deref(), Some("casing.andesite.1"));
        assert_eq!(belt(Some(&Value::String("NONE".into())), None), None);
        assert_eq!(
            recased("casing.andesite.0", "create:block/belt/brass_casing_3").as_deref(),
            Some("create:block/belt/andesite_casing_3")
        );
        assert_eq!(recased("casing.brass.0", "create:block/belt/brass_casing_3"), None);
        assert_eq!(flag("create:track[shape=xo]", [0, 0, 2], true).as_deref(), Some("flag.0.1"));
        assert_eq!(flag("create:track[shape=zo]", [2, 0, 0], true).as_deref(), Some("flag.270.0"));
        assert_eq!(flag("minecraft:stone", [0, 0, 1], true), None);
    }
}
