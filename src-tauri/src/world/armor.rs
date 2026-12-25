use std::collections::HashMap;

use image::{imageops, RgbaImage};
use serde_json::Value;

use super::deco::tint;
use super::modjars::Assets;

const LAYERS: [&str; 6] = ["humanoid", "humanoid_leggings", "wings", "horse_body", "wolf_body", "llama_body"];
const LEATHER: u32 = 0xa0_65_40;

fn split(id: &str) -> Option<(&str, &str)> {
    let safe = |one: &str| {
        !one.is_empty()
            && !one.contains("..")
            && one.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-' | b'.' | b'/'))
    };
    id.split_once(':').filter(|(space, path)| safe(space) && !space.contains('/') && safe(path))
}

fn picture<A: Assets>(zip: &mut A, path: &str) -> Option<RgbaImage> {
    Some(image::load_from_memory(&zip.bytes(path)?).ok()?.to_rgba8())
}

fn sheets<A: Assets>(zip: &mut A, layer: &str, asset: &str, color: Option<u32>) -> Option<Vec<(String, Option<u32>)>> {
    let (space, name) = split(asset)?;
    let info = [format!("assets/{space}/equipment/{name}.json"), format!("assets/{space}/models/equipment/{name}.json")]
        .iter()
        .find_map(|path| serde_json::from_slice::<Value>(&zip.bytes(path)?).ok());
    if let Some(info) = info {
        let list = info.pointer(&format!("/layers/{layer}"))?.as_array()?;
        let out = list
            .iter()
            .filter_map(|one| {
                let (space, name) = split(one.get("texture")?.as_str()?)?;
                let path = format!("assets/{space}/textures/entity/equipment/{layer}/{name}.png");
                let Some(dye) = one.get("dyeable") else { return Some((path, None)) };
                let plain = dye.get("color_when_undyed").and_then(Value::as_i64).map(|one| (one & 0xff_ff_ff) as u32);
                Some((path, Some(color.or(plain)?)))
            })
            .collect();
        return Some(out);
    }
    let old = if name == "turtle_scute" { "turtle" } else { name };
    let base = [
        format!("assets/{space}/textures/entity/equipment/{layer}/{name}"),
        match layer {
            "humanoid" => format!("assets/{space}/textures/models/armor/{old}_layer_1"),
            "humanoid_leggings" => format!("assets/{space}/textures/models/armor/{old}_layer_2"),
            "horse_body" => format!("assets/{space}/textures/entity/horse/armor/horse_armor_{old}"),
            "wolf_body" => format!("assets/{space}/textures/entity/wolf/wolf_armor"),
            "llama_body" => format!("assets/{space}/textures/entity/llama/decor/{}", old.trim_end_matches("_carpet")),
            _ => format!("assets/{space}/textures/entity/{old}"),
        },
    ]
    .into_iter()
    .find(|one| zip.has(&format!("{one}.png")))?;
    let over = format!("{base}_overlay.png");
    if zip.has(&over) && layer != "wolf_body" {
        return Some(vec![(format!("{base}.png"), Some(color.unwrap_or(LEATHER))), (over, None)]);
    }
    Some(vec![(format!("{base}.png"), None)])
}

fn trim<A: Assets>(zip: &mut A, layer: &str, asset: &str, pattern: &str, material: &str) -> Option<RgbaImage> {
    let (space, name) = split(pattern)?;
    let (from, metal) = split(material)?;
    let tail = if layer == "humanoid" { "" } else { "_leggings" };
    let mut image = picture(zip, &format!("assets/{space}/textures/trims/entity/{layer}/{name}.png"))
        .or_else(|| picture(zip, &format!("assets/{space}/textures/trims/models/armor/{name}{tail}.png")))?;
    let keys = picture(zip, "assets/minecraft/textures/trims/color_palettes/trim_palette.png")?;
    let folder = format!("assets/{from}/textures/trims/color_palettes/{metal}");
    let same = split(asset).is_some_and(|(_, one)| one == metal);
    let dark = if same { picture(zip, &format!("{folder}_darker.png")) } else { None };
    let colors = dark.or_else(|| picture(zip, &format!("{folder}.png")))?;
    let known: Vec<([u8; 3], [u8; 3])> =
        keys.pixels().zip(colors.pixels()).map(|(key, color)| ([key[0], key[1], key[2]], [color[0], color[1], color[2]])).collect();
    for pixel in image.pixels_mut() {
        if let Some((_, to)) = known.iter().find(|(key, _)| *key == [pixel[0], pixel[1], pixel[2]]) {
            (pixel[0], pixel[1], pixel[2]) = (to[0], to[1], to[2]);
        }
    }
    Some(image)
}

pub fn draw<A: Assets>(zip: &mut A, key: &str) -> Option<RgbaImage> {
    let (layer, part) = key.split_once('|')?;
    if !LAYERS.contains(&layer) {
        return None;
    }
    let mut bits = part.split('~');
    let asset = bits.next()?;
    let color = bits.next().filter(|one| one.len() == 6).and_then(|one| u32::from_str_radix(one, 16).ok());
    let mut out: Option<RgbaImage> = None;
    let mut add = |mut image: RgbaImage| match &mut out {
        Some(base) => {
            if image.dimensions() != base.dimensions() {
                image = imageops::resize(&image, base.width(), base.height(), imageops::FilterType::Nearest);
            }
            imageops::overlay(base, &image, 0, 0);
        }
        None => out = Some(image),
    };
    for (path, dye) in sheets(zip, layer, asset, color)? {
        let Some(mut image) = picture(zip, &path) else { continue };
        if let Some(dye) = dye {
            tint(&mut image, dye);
        }
        add(image);
    }
    if let (Some(pattern), Some(material), true) = (bits.next(), bits.next(), layer.starts_with("humanoid")) {
        if let Some(image) = trim(zip, layer, asset, pattern, material) {
            add(image);
        }
    }
    out
}

pub fn pictures<A: Assets>(zip: &mut A, keys: &[String], url: impl Fn(&RgbaImage) -> Option<String>) -> HashMap<String, String> {
    keys.iter().take(256).filter_map(|key| Some((key.clone(), url(&draw(zip, key)?)?))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Files(HashMap<String, Vec<u8>>);

    impl Assets for Files {
        fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
            self.0.get(path).cloned()
        }

        fn has(&mut self, path: &str) -> bool {
            self.0.contains_key(path)
        }
    }

    fn png(color: [u8; 4], wide: u32) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        RgbaImage::from_pixel(wide, 1, image::Rgba(color)).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn dyes_new_and_old_leather() {
        let info = r#"{"layers":{"humanoid":[{"dyeable":{"color_when_undyed":-6265536},"texture":"minecraft:leather"}]}}"#;
        let mut new = Files(HashMap::from([
            ("assets/minecraft/equipment/leather.json".into(), info.into()),
            ("assets/minecraft/textures/entity/equipment/humanoid/leather.png".into(), png([255, 255, 255, 255], 1)),
        ]));
        assert_eq!(draw(&mut new, "humanoid|minecraft:leather~0000ff").unwrap().get_pixel(0, 0).0, [0, 0, 255, 255]);
        assert_eq!(draw(&mut new, "humanoid|minecraft:leather").unwrap().get_pixel(0, 0).0, [0xa0, 0x65, 0x40, 255]);
        assert!(draw(&mut new, "wings|minecraft:leather").is_none());
        let mut old = Files(HashMap::from([
            ("assets/minecraft/textures/models/armor/leather_layer_2.png".into(), png([255, 255, 255, 255], 1)),
            ("assets/minecraft/textures/models/armor/leather_layer_2_overlay.png".into(), png([0, 0, 0, 0], 1)),
        ]));
        assert_eq!(draw(&mut old, "humanoid_leggings|minecraft:leather~00ff00").unwrap().get_pixel(0, 0).0, [0, 255, 0, 255]);
    }

    #[test]
    fn paints_a_trim_with_its_metal() {
        let mut files = Files(HashMap::from([
            ("assets/minecraft/textures/entity/equipment/humanoid/iron.png".into(), png([9, 9, 9, 255], 1)),
            ("assets/minecraft/textures/trims/entity/humanoid/coast.png".into(), png([224, 224, 224, 255], 1)),
            ("assets/minecraft/textures/trims/color_palettes/trim_palette.png".into(), png([224, 224, 224, 255], 1)),
            ("assets/minecraft/textures/trims/color_palettes/gold.png".into(), png([222, 177, 45, 255], 1)),
        ]));
        let drawn = draw(&mut files, "humanoid|minecraft:iron~~minecraft:coast~minecraft:gold").unwrap();
        assert_eq!(drawn.get_pixel(0, 0).0, [222, 177, 45, 255]);
        assert!(draw(&mut files, "humanoid|minecraft:../iron").is_none());
    }
}
