use std::collections::HashMap;

use base64::Engine;
use fastnbt::Value;
use image::RgbaImage;

use super::modjars::Assets;

pub const DECO: &str = "deco=";
const BANNER: &str = "deco/banner/";
const MOST_PATTERNS: usize = 16;
const COLORS: [&str; 16] = [
    "white",
    "orange",
    "magenta",
    "light_blue",
    "yellow",
    "lime",
    "pink",
    "gray",
    "light_gray",
    "cyan",
    "purple",
    "blue",
    "brown",
    "green",
    "red",
    "black",
];
const CODES: [(&str, &str); 41] = [
    ("bs", "stripe_bottom"),
    ("ts", "stripe_top"),
    ("ls", "stripe_left"),
    ("rs", "stripe_right"),
    ("cs", "stripe_center"),
    ("ms", "stripe_middle"),
    ("drs", "stripe_downright"),
    ("dls", "stripe_downleft"),
    ("ss", "small_stripes"),
    ("cr", "cross"),
    ("sc", "straight_cross"),
    ("bt", "triangle_bottom"),
    ("tt", "triangle_top"),
    ("bts", "triangles_bottom"),
    ("tts", "triangles_top"),
    ("ld", "diagonal_left"),
    ("rd", "diagonal_up_right"),
    ("lud", "diagonal_up_left"),
    ("rud", "diagonal_right"),
    ("mc", "circle"),
    ("mr", "rhombus"),
    ("vh", "half_vertical"),
    ("hh", "half_horizontal"),
    ("vhr", "half_vertical_right"),
    ("hhb", "half_horizontal_bottom"),
    ("bo", "border"),
    ("cbo", "curly_border"),
    ("gra", "gradient"),
    ("gru", "gradient_up"),
    ("bri", "bricks"),
    ("glb", "globe"),
    ("cre", "creeper"),
    ("sku", "skull"),
    ("flo", "flower"),
    ("moj", "mojang"),
    ("bl", "square_bottom_left"),
    ("br", "square_bottom_right"),
    ("tl", "square_top_left"),
    ("tr", "square_top_right"),
    ("pig", "piglin"),
    ("flw", "flow"),
];

fn compound(value: &Value) -> Option<&HashMap<String, Value>> {
    match value {
        Value::Compound(one) => Some(one),
        _ => None,
    }
}

fn text(value: Option<&Value>) -> Option<&str> {
    match value? {
        Value::String(one) => Some(one),
        _ => None,
    }
}

fn plain(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || one == b'_')
}

pub fn banner(patterns: &Value) -> Option<String> {
    let Value::List(list) = patterns else { return None };
    let parts: Vec<String> = list
        .iter()
        .filter_map(|one| {
            let one = compound(one)?;
            let (pattern, color) = match one.get("pattern") {
                Some(Value::Compound(own)) => (text(own.get("asset_id"))?, text(one.get("color"))?),
                Some(own) => (text(Some(own))?, text(one.get("color"))?),
                None => {
                    let code = text(one.get("Pattern"))?;
                    let color = one.get("Color").and_then(Value::as_i64).and_then(|at| COLORS.get(usize::try_from(at).ok()?))?;
                    (CODES.iter().find(|(short, _)| *short == code)?.1, *color)
                }
            };
            let pattern = pattern.strip_prefix("minecraft:").unwrap_or(pattern);
            (plain(pattern) && COLORS.contains(&color)).then(|| format!("{pattern}.{color}"))
        })
        .take(MOST_PATTERNS)
        .collect();
    (!parts.is_empty()).then(|| parts.join(".."))
}

fn skin_of(encoded: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded.trim()).ok()?;
    let found: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let hash = found.pointer("/textures/SKIN/url")?.as_str()?.rsplit('/').next()?.to_ascii_lowercase();
    ((32..=80).contains(&hash.len()) && hash.bytes().all(|one| one.is_ascii_hexdigit())).then(|| format!("skin.{hash}"))
}

pub fn head(owner: &Value) -> Option<String> {
    let named = |name: &str| {
        let name = name.to_ascii_lowercase();
        (plain(&name) && name.len() <= 16).then(|| format!("name.{name}"))
    };
    let Some(own) = compound(owner) else { return named(text(Some(owner))?) };
    let first = match own.get("properties") {
        Some(Value::List(list)) => list
            .iter()
            .filter_map(compound)
            .find(|one| text(one.get("name")) == Some("textures"))
            .and_then(|one| text(one.get("value")))
            .and_then(skin_of),
        _ => None,
    };
    let old = || {
        let Some(Value::List(list)) = compound(own.get("Properties")?)?.get("textures") else { return None };
        skin_of(text(compound(list.first()?)?.get("Value"))?)
    };
    first.or_else(old).or_else(|| named(text(own.get("name").or_else(|| own.get("Name")))?))
}

pub fn skin_key(name: &str) -> Option<&str> {
    let inner = name.strip_prefix("minecraft:player_")?.strip_suffix(']')?.split_once('[')?.1;
    let deco = inner.split(',').find_map(|one| one.strip_prefix(DECO))?;
    (deco.starts_with("skin.") || deco.starts_with("name.")).then_some(deco)
}

pub fn without(name: &str) -> String {
    let Some((block, inner)) = name.strip_suffix(']').and_then(|one| one.split_once('[')) else { return name.to_string() };
    let rest: Vec<&str> = inner.split(',').filter(|one| !one.starts_with(DECO)).collect();
    if rest.is_empty() {
        return block.to_string();
    }
    format!("{block}[{}]", rest.join(","))
}

pub fn with(state: &str, deco: &str) -> String {
    match state.strip_suffix(']') {
        Some(open) => format!("{open},{DECO}{deco}]"),
        None => format!("{state}[{DECO}{deco}]"),
    }
}

pub fn flag_texture(color: &str, deco: &str) -> String {
    format!("{BANNER}{color}..{deco}")
}

pub fn skin_texture(deco: &str) -> String {
    format!("deco/head/{deco}")
}

pub fn skin_sheet(bytes: &[u8]) -> Option<RgbaImage> {
    let image = image::load_from_memory(bytes).ok()?.to_rgba8();
    if image.width() != 64 || !matches!(image.height(), 32 | 64) {
        return None;
    }
    let mut sheet = RgbaImage::new(64, 64);
    image::imageops::replace(&mut sheet, &image, 0, 0);
    let hat = || (32..64).flat_map(|x| (0..32).map(move |y| (x, y)));
    if image.height() == 32 && hat().all(|(x, y)| sheet.get_pixel(x, y)[3] >= 128) {
        for (x, y) in hat() {
            sheet.get_pixel_mut(x, y)[3] = 0;
        }
    }
    Some(sheet)
}

pub fn tint(image: &mut RgbaImage, color: u32) {
    let by = [color >> 16 & 255, color >> 8 & 255, color & 255];
    for pixel in image.pixels_mut() {
        for (at, one) in by.iter().enumerate() {
            pixel[at] = (u32::from(pixel[at]) * one / 255) as u8;
        }
    }
}

pub fn picture<A: Assets>(zip: &mut A, name: &str, dye: impl Fn(&str) -> Option<u32>) -> Option<RgbaImage> {
    let mut parts = name.strip_prefix(BANNER)?.split("..");
    let sheet = |zip: &mut A, pattern: &str, color: &str| {
        let bytes = zip.bytes(&format!("assets/minecraft/textures/entity/banner/{pattern}.png"))?;
        let mut image = image::load_from_memory(&bytes).ok()?.to_rgba8();
        tint(&mut image, dye(color)?);
        Some(image)
    };
    let mut flag = sheet(zip, "base", parts.next()?)?;
    for (pattern, color) in parts.filter_map(|one| one.split_once('.')) {
        let Some(mut over) = sheet(zip, pattern, color) else { continue };
        if over.dimensions() != flag.dimensions() {
            over = image::imageops::resize(&over, flag.width(), flag.height(), image::imageops::FilterType::Nearest);
        }
        image::imageops::overlay(&mut flag, &over, 0, 0);
    }
    Some(flag)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nbt(pairs: Vec<(&str, Value)>) -> Value {
        Value::Compound(pairs.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    #[test]
    fn reads_both_kinds_of_banner() {
        let new = Value::List(vec![
            nbt(vec![("pattern", Value::String("minecraft:creeper".into())), ("color", Value::String("red".into()))]),
            nbt(vec![("pattern", Value::String("minecraft:../x".into())), ("color", Value::String("red".into()))]),
        ]);
        let old = Value::List(vec![nbt(vec![("Pattern", Value::String("cre".into())), ("Color", Value::Int(14))])]);
        assert_eq!(banner(&new).as_deref(), Some("creeper.red"));
        assert_eq!(banner(&old).as_deref(), Some("creeper.red"));
        assert_eq!(banner(&Value::List(vec![])), None);
    }

    #[test]
    fn finds_the_skin_of_a_head() {
        let hash = "a".repeat(64);
        let body = format!(r#"{{"textures":{{"SKIN":{{"url":"http://textures.minecraft.net/texture/{hash}"}}}}}}"#);
        let value = Value::String(base64::engine::general_purpose::STANDARD.encode(body));
        let new =
            nbt(vec![("properties", Value::List(vec![nbt(vec![("name", Value::String("textures".into())), ("value", value.clone())])]))]);
        let old = nbt(vec![("Properties", nbt(vec![("textures", Value::List(vec![nbt(vec![("Value", value)])]))]))]);
        assert_eq!(head(&new), Some(format!("skin.{hash}")));
        assert_eq!(head(&old), Some(format!("skin.{hash}")));
        assert_eq!(head(&Value::String("Notch".into())).as_deref(), Some("name.notch"));
        assert_eq!(head(&Value::String("../x".into())), None);
    }

    #[test]
    fn keeps_the_state_around_the_picture() {
        let state = with("minecraft:player_head[rotation=3]", "name.notch");
        assert_eq!(skin_key(&state), Some("name.notch"));
        assert_eq!(without(&state), "minecraft:player_head[rotation=3]");
        assert_eq!(without(&with("minecraft:red_banner", "creeper.red")), "minecraft:red_banner");
    }
}
