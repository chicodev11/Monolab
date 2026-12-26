use base64::Engine;
use std::io::{Read, Write};

use super::blockview::{chunk_at, region_candidates};
use super::keep;
use super::worldmap::{parse_tile, plain_color, Palette, Tile, SPAN};
use crate::app::locks::LockExt;
use crate::*;

pub const BASE: usize = 2;
pub const COARSEST: usize = 64;
pub const NOTHING: i16 = i16::MIN;
const MAGIC: &[u8; 4] = b"MNS2";
const ROOF: i32 = 127;

#[derive(Clone, Debug, PartialEq)]
pub struct Coarse {
    pub step: usize,
    pub heights: Vec<i16>,
    pub colors: Vec<u8>,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceTile {
    pub step: u32,
    pub heights: String,
    pub colors: String,
}

impl Coarse {
    pub fn side(&self) -> usize {
        SPAN / self.step
    }

    pub fn of(tile: &Tile, palette: &Palette) -> Coarse {
        let side = SPAN / BASE;
        let mut out = Coarse { step: BASE, heights: Vec::with_capacity(side * side), colors: Vec::with_capacity(side * side * 3) };
        for cell in 0..side * side {
            let (x, z) = (cell % side * BASE, cell / side * BASE);
            let spots = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(dx, dz)| (z + dz) * SPAN + x + dx);
            out.add(spots.iter().filter_map(|at| plain_color(palette, tile, *at).map(|color| (tile.height[*at], color))));
        }
        out
    }

    fn add(&mut self, spots: impl Iterator<Item = (i16, [f32; 3])>) {
        let (mut tops, mut color) = (Vec::with_capacity(4), [0f32; 3]);
        for (height, one) in spots {
            tops.push(height);
            for at in 0..3 {
                color[at] += one[at];
            }
        }
        if tops.is_empty() {
            self.heights.push(NOTHING);
            self.colors.extend_from_slice(&[0; 3]);
            return;
        }
        let count = tops.len() as f32;
        let at = tops.len() / 4;
        self.heights.push(*tops.select_nth_unstable_by(at, |a, b| b.cmp(a)).1);
        self.colors.extend(color.map(|one| (one / count).round().clamp(0.0, 255.0) as u8));
    }

    pub fn shrink(&self, step: usize) -> Coarse {
        let step = step.clamp(BASE, COARSEST).next_power_of_two();
        if step <= self.step {
            return self.clone();
        }
        let (side, many, own) = (SPAN / step, step / self.step, self.side());
        let mut out = Coarse { step, heights: Vec::with_capacity(side * side), colors: Vec::with_capacity(side * side * 3) };
        for cell in 0..side * side {
            let (x, z) = (cell % side * many, cell / side * many);
            let spots = (0..many * many).map(|at| (z + at / many) * own + x + at % many);
            out.add(spots.filter(|at| self.heights[*at] != NOTHING).map(|at| {
                let color = [0, 1, 2].map(|part| f32::from(self.colors[at * 3 + part]));
                (self.heights[at], color)
            }));
        }
        out
    }

    fn raw_heights(&self) -> Vec<u8> {
        self.heights.iter().flat_map(|one| one.to_le_bytes()).collect()
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        let mut gz = flate2::write::GzEncoder::new(&mut out, flate2::Compression::fast());
        let done = gz.write_all(&self.raw_heights()).and_then(|()| gz.write_all(&self.colors)).and_then(|()| gz.finish().map(|_| ()));
        if done.is_err() {
            return Vec::new();
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Coarse> {
        let cells = (SPAN / BASE) * (SPAN / BASE);
        let mut raw = Vec::with_capacity(cells * 5);
        flate2::read::GzDecoder::new(bytes.strip_prefix(MAGIC)?).take(cells as u64 * 5 + 1).read_to_end(&mut raw).ok()?;
        if raw.len() != cells * 5 {
            return None;
        }
        let colors = raw.split_off(cells * 2);
        Some(Coarse { step: BASE, heights: raw.as_chunks::<2>().0.iter().map(|two| i16::from_le_bytes(*two)).collect(), colors })
    }

    fn view(&self) -> SurfaceTile {
        let text = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        SurfaceTile { step: self.step as u32, heights: text(&self.raw_heights()), colors: text(&self.colors) }
    }
}

fn kinds(name: &str) -> (bool, bool) {
    let air = name.is_empty() || matches!(name, "minecraft:air" | "minecraft:cave_air" | "minecraft:void_air");
    (air, matches!(name, "minecraft:water" | "minecraft:bubble_column" | "minecraft:kelp" | "minecraft:kelp_plant" | "minecraft:seagrass"))
}

pub fn tile_of_region(bytes: &[u8], roofed: bool) -> Tile {
    let mut tile = Tile::empty();
    tile.present = true;
    let mut names: HashMap<String, u16> = HashMap::new();
    let mut biomes: HashMap<String, u16> = HashMap::new();
    for index in 0..1024i32 {
        let (cx, cz) = (index % 32, index / 32);
        let Some(mut chunk) = chunk_at(bytes, cx, cz) else { continue };
        chunk.sections.sort_by_key(|one| std::cmp::Reverse(one.y));
        let mut done = [false; 256];
        let mut open = [!roofed; 256];
        for section in &chunk.sections {
            let palette: Vec<(u16, bool, bool)> = section
                .names()
                .into_iter()
                .map(|name| {
                    let (air, wet) = kinds(&name);
                    let next = names.len().min(usize::from(u16::MAX) - 2) as u16;
                    let id = *names.entry(name.clone()).or_insert_with(|| {
                        tile.blocks.push(name);
                        next
                    });
                    (id, air, wet)
                })
                .collect();
            if palette.is_empty() || palette.iter().all(|one| one.1) && !roofed {
                continue;
            }
            let biome = section.biome().map_or(0, |name| {
                let next = biomes.len() as u16;
                *biomes.entry(name.to_string()).or_insert_with(|| {
                    tile.biomes.push(name.to_string());
                    next
                })
            });
            for local in (0..4096usize).rev() {
                let side = local % 256;
                if done[side] {
                    continue;
                }
                let y = i32::from(section.y) * 16 + (local / 256) as i32;
                let Some((id, air, wet)) = palette.get(section.pick(local)).copied() else { continue };
                if !open[side] {
                    open[side] = air && y < ROOF;
                    continue;
                }
                if air {
                    continue;
                }
                let at = (cz as usize * 16 + side / 16) * SPAN + cx as usize * 16 + side % 16;
                if tile.block[at] == u16::MAX {
                    tile.block[at] = id;
                    tile.biome[at] = biome;
                    tile.height[at] = y as i16;
                }
                if wet {
                    tile.depth[at] = tile.depth[at].saturating_add(1);
                } else {
                    tile.floor[at] = id;
                    done[side] = true;
                }
            }
            if done.iter().all(|one| *one) {
                break;
            }
        }
    }
    tile
}

fn realms_of(world: &str) -> Vec<String> {
    let full = world.to_lowercase().replace([':', '/'], ".");
    match world.strip_prefix("minecraft:") {
        Some("overworld") => vec!["overworld".into()],
        Some("the_nether") => vec!["nether".into()],
        Some("the_end") => vec!["end".into()],
        Some(plain) => vec![super::worldmap::realm_key(plain), super::worldmap::realm_key(&full)],
        None => vec![super::worldmap::realm_key(&full)],
    }
}

fn realm_in(app: &AppHandle, id: &str, world: &str) -> String {
    let all = realms_of(world);
    all.iter().find(|one| drawn(app, id, one).is_some()).unwrap_or(&all[0]).clone()
}

fn drawn(app: &AppHandle, id: &str, realm: &str) -> Option<Arc<RegionStamps>> {
    app.state::<AppState>().map_index.locked().get(&(id.to_string(), realm.to_string())).cloned()
}

async fn saved(app: &AppHandle, instance: &ServerInstance, world: &str) -> (String, Arc<RegionStamps>) {
    let level = level_name_any(app, instance).await;
    keep::regions(app, instance, &region_candidates(&level, world)).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn surface_regions(app: AppHandle, id: String, world: String, past: String) -> Result<Vec<(i32, i32)>, String> {
    let instance = instance_by_id(&app, &id)?;
    if let Some(past) = super::past::find(&app, &instance, &world, &past).await? {
        let mut out: Vec<(i32, i32)> = past.regions.keys().copied().collect();
        out.sort_unstable();
        return Ok(out);
    }
    let mut spots: HashSet<(i32, i32)> =
        drawn(&app, &id, &realm_in(&app, &id, &world)).map(|one| one.keys().copied().collect()).unwrap_or_default();
    if spots.is_empty() || !is_far(&instance) {
        spots.extend(saved(&app, &instance, &world).await.1.keys());
    }
    let mut out: Vec<(i32, i32)> = spots.into_iter().collect();
    out.sort_unstable();
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn surface_tile(
    app: AppHandle,
    id: String,
    world: String,
    rx: i32,
    rz: i32,
    step: u32,
    past: String,
) -> Result<Option<SurfaceTile>, String> {
    let instance = instance_by_id(&app, &id)?;
    let realm = realm_in(&app, &id, &world);
    let past = super::past::find(&app, &instance, &world, &past).await?;
    let mut old = None;
    if let Some(past) = &past {
        old = past.region(&app, &instance, rx, rz).await?;
        if old.is_none() {
            return Ok(None);
        }
    }
    let from_map = drawn(&app, &id, &realm).and_then(|one| one.get(&(rx, rz)).copied());
    let (folder, stamp) = match from_map {
        _ if past.is_some() => (String::new(), (0, 0)),
        Some(stamp) => (String::new(), stamp),
        None => {
            let (folder, stamps) = saved(&app, &instance, &world).await;
            match stamps.get(&(rx, rz)) {
                Some(stamp) => (folder, *stamp),
                None => return Ok(None),
            }
        }
    };
    let palettes = app.state::<AppState>().map_palettes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let (palette, unsure) = world::tiles::instance_palette(&app, &instance, &palettes);
            let (palette, look) = world::mappacks::packed_palette(&app, &instance, palette, &world::modjars::mod_jars(&app, &instance));
            let root = instance_data_dir(&app, &id)?.join("map-surface");
            let place = match &past {
                Some(past) => root.join(format!("past-{}", past.stamp)).join(&realm),
                None => root.join(&realm),
            };
            let name = keep::file_name(rx, rz, stamp, &format!("{}-{}{look}.mn2", palette.blocks.len(), palette.biomes.len()));
            if let Some(found) = keep::read(&place.join(&name)).and_then(|bytes| Coarse::from_bytes(&bytes)) {
                return Ok(Some(found.shrink(step as usize).view()));
            }
            let tile = if let Some(bytes) = old {
                Some(tile_of_region(&bytes, realm == "nether"))
            } else if folder.is_empty() {
                map_region_bytes(&app, &instance, &realm, rx, rz, Some(stamp))?.and_then(|bytes| parse_tile(&bytes))
            } else {
                let bytes = if is_far(&instance) {
                    keep::kept_region(&app, &instance, &folder, rx, rz, stamp)
                } else {
                    fs::read(Path::new(&instance.path).join(format!("{folder}/r.{rx}.{rz}.mca"))).ok()
                };
                bytes.map(|bytes| tile_of_region(&bytes, realm == "nether"))
            };
            let Some(tile) = tile else { return Ok(None) };
            let coarse = Coarse::of(&tile, &palette);
            if !unsure {
                keep::save(&place, &keep::prefix(rx, rz), &name, &coarse.to_bytes());
                keep::trim(&root, keep::MOST_SURFACE);
            }
            Ok(Some(coarse.shrink(step as usize).view()))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::super::worldmap::Tint;
    use super::*;

    fn palette() -> Palette {
        let mut palette = Palette::empty();
        palette.blocks.insert("minecraft:stone".into(), (0x0064_6464, Tint::None));
        palette.blocks.insert("minecraft:sand".into(), (0x00c8_c864, Tint::None));
        palette
    }

    fn hills() -> Tile {
        let mut tile = Tile::empty();
        tile.present = true;
        tile.blocks = vec!["minecraft:stone".into(), "minecraft:sand".into()];
        for at in 0..SPAN * SPAN {
            let (x, z) = (at % SPAN, at / SPAN);
            if x < 256 {
                tile.block[at] = u16::from(z >= 256);
                tile.height[at] = if z >= 256 { 100 } else { 60 };
            }
        }
        tile
    }

    #[test]
    fn builds_height_and_color_and_leaves_holes() {
        let one = Coarse::of(&hills(), &palette());
        assert_eq!((one.side(), one.heights.len(), one.colors.len()), (256, 256 * 256, 256 * 256 * 3));
        assert_eq!((one.heights[0], one.heights[255 * 256], one.heights[255]), (60, 100, NOTHING));
        assert_eq!(one.colors[0], one.colors[2]);
        assert!(one.colors[255 * 256 * 3] > one.colors[255 * 256 * 3 + 2]);
    }

    #[test]
    fn gets_coarser_without_losing_the_shape() {
        let one = Coarse::of(&hills(), &palette());
        for step in [4, 8, 16, 32, 64] {
            let small = one.shrink(step);
            let side = SPAN / step;
            assert_eq!((small.step, small.heights.len()), (step, side * side));
            assert_eq!((small.heights[0], small.heights[side * side - side], small.heights[side - 1]), (60, 100, NOTHING));
        }
        assert_eq!(one.shrink(1), one);
        assert_eq!(one.shrink(500).step, COARSEST);
    }

    #[test]
    fn keeps_the_result_and_refuses_broken_files() {
        let one = Coarse::of(&hills(), &palette());
        let bytes = one.to_bytes();
        assert!(bytes.len() < 60_000);
        assert_eq!(Coarse::from_bytes(&bytes).unwrap(), one);
        assert!(Coarse::from_bytes(&bytes[..bytes.len() / 2]).is_none());
        assert!(Coarse::from_bytes(b"MNS2").is_none());
        assert!(Coarse::from_bytes(b"other").is_none());
    }

    #[test]
    fn knows_the_map_folder_of_a_world() {
        assert_eq!(realms_of("minecraft:overworld"), ["overworld"]);
        assert_eq!(realms_of("minecraft:the_nether"), ["nether"]);
        assert_eq!(realms_of("minecraft:mines"), ["mines", "minecraft.mines"]);
        assert_eq!(realms_of("aether:the_aether"), ["aether.the_aether"]);
    }

    #[derive(Serialize)]
    struct States {
        palette: Vec<String>,
        data: fastnbt::LongArray,
    }
    #[derive(Serialize)]
    struct Section {
        #[serde(rename = "Y")]
        y: i8,
        block_states: States,
    }
    #[derive(Serialize)]
    struct Chunk {
        sections: Vec<Section>,
    }

    fn region(layers: &[(i8, &str)]) -> Vec<u8> {
        let sections = layers
            .iter()
            .map(|(y, name)| Section {
                y: *y,
                block_states: States { palette: vec![(*name).into()], data: fastnbt::LongArray::new(vec![]) },
            })
            .collect();
        let nbt = fastnbt::to_bytes(&Chunk { sections }).unwrap();
        let mut body = ((nbt.len() + 1) as u32).to_be_bytes().to_vec();
        body.push(3);
        body.extend_from_slice(&nbt);
        body.resize(body.len().div_ceil(4096) * 4096, 0);
        let mut bytes = vec![0u8; 8192];
        bytes[..4].copy_from_slice(&[0, 0, 2, (body.len() / 4096) as u8]);
        bytes.extend_from_slice(&body);
        bytes
    }

    #[test]
    fn reads_the_top_from_a_region_file() {
        let sea = tile_of_region(&region(&[(4, "minecraft:air"), (3, "minecraft:water"), (2, "minecraft:sand")]), false);
        assert_eq!((sea.height[0], sea.depth[0]), (63, 16));
        assert_eq!(sea.blocks[sea.floor[0] as usize], "minecraft:sand");
        assert_eq!(sea.block[16], u16::MAX);
        let nether = [(7, "minecraft:bedrock"), (6, "minecraft:air"), (1, "minecraft:netherrack")];
        assert_eq!(tile_of_region(&region(&nether), true).height[0], 31);
        assert_eq!(tile_of_region(&region(&nether), false).height[0], 127);
    }
}
