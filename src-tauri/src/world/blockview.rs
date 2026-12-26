use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::chunkstats::{location, payload};
use super::worldmap::Palette;

pub const MAX_SIDE: i32 = 256;
pub const MAX_HEIGHT: i32 = 96;
pub const MAX_SCAN: i32 = 384;
const MAX_DEEP: i32 = 1024;
pub const DIG: i32 = 12;
const DIM: u8 = 5;
const MAX_EXTRA: usize = 512;
const MAX_CELLS: i32 = 4_000_000;
const MAX_TALL: i32 = 7_000_000;
const FULL_SKY: u8 = 0xf0;

pub type RegionBytes = ((i32, i32), Option<Vec<u8>>);
const AIR: [&str; 4] = ["minecraft:air", "minecraft:cave_air", "minecraft:void_air", ""];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub x0: i32,
    pub y0: i32,
    pub z0: i32,
    pub x1: i32,
    pub y1: i32,
    pub z1: i32,
}

impl Bounds {
    pub fn fit(x0: i32, y0: i32, z0: i32, x1: i32, y1: i32, z1: i32) -> Bounds {
        let (x0, x1) = (x0.min(x1), x0.max(x1));
        let (y0, y1) = (y0.min(y1).clamp(-2048, 2047), y0.max(y1).clamp(-2048, 2047));
        let (z0, z1) = (z0.min(z1), z0.max(z1));
        Bounds { x0, y0, z0, x1: x1.min(x0 + MAX_SIDE - 1), y1: y1.min(y0 + MAX_SCAN - 1), z1: z1.min(z0 + MAX_SIDE - 1) }
    }

    pub fn width(&self) -> i32 {
        self.x1 - self.x0 + 1
    }

    pub fn height(&self) -> i32 {
        self.y1 - self.y0 + 1
    }

    pub fn depth(&self) -> i32 {
        self.z1 - self.z0 + 1
    }

    pub fn regions(&self) -> Vec<(i32, i32)> {
        let mut out = Vec::new();
        for rz in self.z0.div_euclid(512)..=self.z1.div_euclid(512) {
            for rx in self.x0.div_euclid(512)..=self.x1.div_euclid(512) {
                out.push((rx, rz));
            }
        }
        out
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockArea {
    pub world: String,
    pub x0: i32,
    pub y0: i32,
    pub z0: i32,
    pub x1: i32,
    pub y1: i32,
    pub z1: i32,
    #[serde(default)]
    pub deep: bool,
    #[serde(default)]
    pub packed: bool,
    #[serde(default)]
    pub past: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockBox {
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub width: i32,
    pub height: i32,
    pub depth: i32,
    pub names: Vec<String>,
    pub colors: Vec<u32>,
    pub cells: String,
    pub light: String,
    pub missing: bool,
    pub gaps: Vec<(i32, i32, u32)>,
    pub tints: Vec<u32>,
    pub biomes: String,
    pub floor: i32,
}

pub struct Raw {
    pub view: BlockBox,
    pub cells: Vec<u16>,
    pub light: Vec<u8>,
    pub columns: Vec<u8>,
}

#[derive(Deserialize)]
pub(super) struct Chunk {
    #[serde(default)]
    pub(super) sections: Vec<Section>,
    #[serde(rename = "isLightOn", default)]
    lit: bool,
    #[serde(default)]
    block_entities: Vec<Worn>,
    #[serde(rename = "Status")]
    status: Option<String>,
}

impl Chunk {
    fn whole(&self) -> bool {
        self.status.as_ref().is_none_or(|one| one.ends_with("full") || one == "postprocessed")
    }
}

pub type LiveChunks = HashMap<(i32, i32), std::sync::Arc<Vec<u8>>>;

pub fn saved_at(bytes: &[u8], cx: i32, cz: i32) -> u32 {
    let at = 4096 + (cx.rem_euclid(32) + cz.rem_euclid(32) * 32) as usize * 4;
    bytes.get(at..at + 4).map_or(0, |one| u32::from_be_bytes([one[0], one[1], one[2], one[3]]))
}

struct Found {
    cx: i32,
    cz: i32,
    chunk: Option<Chunk>,
    gap: Option<u32>,
}

#[derive(Deserialize)]
struct Worn {
    x: Option<fastnbt::Value>,
    y: Option<fastnbt::Value>,
    z: Option<fastnbt::Value>,
    #[serde(rename = "Material")]
    material: Option<fastnbt::Value>,
    material_data: Option<fastnbt::Value>,
    patterns: Option<fastnbt::Value>,
    #[serde(rename = "Patterns")]
    old_patterns: Option<fastnbt::Value>,
    profile: Option<fastnbt::Value>,
    #[serde(rename = "SkullOwner")]
    owner: Option<fastnbt::Value>,
    #[serde(rename = "Connections")]
    connections: Option<fastnbt::Value>,
    #[serde(rename = "DefaultYaw")]
    yaw: Option<fastnbt::Value>,
    #[serde(rename = "State")]
    power: Option<fastnbt::Value>,
    #[serde(rename = "Restocker")]
    restocker: Option<fastnbt::Value>,
    top_left: Option<fastnbt::Value>,
    top_right: Option<fastnbt::Value>,
    bottom_left: Option<fastnbt::Value>,
    bottom_right: Option<fastnbt::Value>,
    #[serde(rename = "CustomText")]
    tube_text: Option<fastnbt::Value>,
    #[serde(rename = "CustomTextIndex")]
    tube_index: Option<fastnbt::Value>,
    #[serde(rename = "RedstoneStrength")]
    tube_power: Option<fastnbt::Value>,
    #[serde(rename = "Window")]
    window: Option<fastnbt::Value>,
    #[serde(rename = "Fluid")]
    fluid: Option<fastnbt::Value>,
    #[serde(rename = "TankContent")]
    tank: Option<fastnbt::Value>,
    #[serde(rename = "Size")]
    wide: Option<fastnbt::Value>,
    #[serde(rename = "Height")]
    tall: Option<fastnbt::Value>,
    #[serde(rename = "Casing")]
    casing: Option<fastnbt::Value>,
    #[serde(rename = "Covered")]
    covered: Option<fastnbt::Value>,
    #[serde(rename = "TargetTrack")]
    track: Option<fastnbt::Value>,
    #[serde(rename = "TargetDirection")]
    ahead: Option<fastnbt::Value>,
}

impl Worn {
    fn at(&self) -> Option<[i32; 3]> {
        let int = |one: &Option<fastnbt::Value>| match one {
            Some(fastnbt::Value::Int(one)) => Some(*one),
            _ => None,
        };
        Some([int(&self.x)?, int(&self.y)?, int(&self.z)?])
    }

    fn deco(&self, state: &str) -> Option<String> {
        let name = bare(state);
        if name.ends_with("_banner") {
            return super::deco::banner(self.patterns.as_ref().or(self.old_patterns.as_ref())?);
        }
        if name == "minecraft:player_head" || name == "minecraft:player_wall_head" {
            return super::deco::head(self.profile.as_ref().or(self.owner.as_ref())?);
        }
        let told = |one: &Option<fastnbt::Value>| one.as_ref().and_then(fastnbt::Value::as_f64).filter(|one| one.is_finite());
        match name.as_str() {
            "create:schematicannon" => return told(&self.yaw).map(|one| format!("yaw.{}", one.round() as i32)),
            "create:analog_lever" => return told(&self.power).map(|one| format!("power.{}", one as i32)),
            "create:belt" => return super::createdeco::belt(self.casing.as_ref(), self.covered.as_ref()),
            "create:fluid_tank" | "create:creative_fluid_tank" => {
                if told(&self.window).is_none_or(|one| one == 0.0) {
                    return None;
                }
                return super::createdeco::tank(self.fluid.as_ref(), self.tank.as_ref(), self.wide.as_ref(), self.tall.as_ref());
            }
            "create:factory_gauge" => {
                let slots = [&self.top_left, &self.top_right, &self.bottom_left, &self.bottom_right].map(Option::as_ref);
                return super::rails::panels(slots, told(&self.restocker).is_some_and(|one| one != 0.0));
            }
            _ => {}
        }
        if name.starts_with("create:") && name.ends_with("nixie_tube") {
            return super::createdeco::tube(self.tube_text.as_ref(), self.tube_index.as_ref(), self.tube_power.as_ref());
        }
        if name.contains("track") || name == "create:chain_conveyor" {
            return super::rails::joined(&name, self.connections.as_ref()?);
        }
        None
    }

    fn state(&self) -> Option<String> {
        let plain = |entry: &fastnbt::Value| {
            let state = entry_state(entry);
            (!state.is_empty() && !bare(&state).ends_with(":copycat_base") && !AIR.contains(&bare(&state).as_str())).then_some(state)
        };
        if let Some(found) = self.material.as_ref().and_then(plain) {
            return Some(found);
        }
        let Some(fastnbt::Value::Compound(sides)) = &self.material_data else { return None };
        let mut keys: Vec<&String> = sides.keys().collect();
        keys.sort();
        keys.into_iter().find_map(|key| match sides.get(key) {
            Some(fastnbt::Value::Compound(side)) => side.get("material").and_then(plain),
            _ => None,
        })
    }
}

const WEARS: &str = "wears=";

fn dressed(state: &str, worn: &str) -> String {
    let (name, inner) = worn.trim_end_matches(']').split_once('[').unwrap_or((worn.trim_end_matches(']'), ""));
    let mut inside = bare(name);
    for (key, value) in inner.split(',').filter_map(|one| one.split_once('=')).filter(|(key, _)| *key != "waterlogged") {
        inside.push_str(&format!("..{key}.{value}"));
    }
    match state.strip_suffix(']') {
        Some(open) => format!("{open},{WEARS}{inside}]"),
        None => format!("{state}[{WEARS}{inside}]"),
    }
}

pub fn undressed(state: &str) -> Option<(String, String)> {
    let (name, inner) = state.strip_suffix(']')?.split_once('[')?;
    let worn = inner.split(',').find_map(|one| one.strip_prefix(WEARS))?;
    let rest: Vec<&str> = inner.split(',').filter(|one| !one.starts_with(WEARS)).collect();
    let mut parts = worn.split("..");
    let block = parts.next()?;
    let props: Vec<String> = parts.filter_map(|one| one.split_once('.')).map(|(key, value)| format!("{key}={value}")).collect();
    let join = |name: &str, props: String| if props.is_empty() { name.to_string() } else { format!("{name}[{props}]") };
    Some((join(name, rest.join(",")), join(block, props.join(","))))
}

#[derive(Deserialize)]
pub(super) struct Section {
    #[serde(rename = "Y")]
    pub(super) y: i8,
    block_states: Option<States>,
    biomes: Option<BiomeStates>,
    #[serde(rename = "BlockLight")]
    block_light: Option<fastnbt::ByteArray>,
    #[serde(rename = "SkyLight")]
    sky_light: Option<fastnbt::ByteArray>,
}

#[derive(Deserialize)]
struct BiomeStates {
    #[serde(default)]
    palette: Vec<String>,
    data: Option<fastnbt::LongArray>,
}

#[derive(Deserialize)]
struct States {
    #[serde(default)]
    palette: Vec<fastnbt::Value>,
    data: Option<fastnbt::LongArray>,
}

impl Section {
    fn solid(&self) -> bool {
        self.block_states.as_ref().is_some_and(|one| one.palette.iter().any(|entry| !AIR.contains(&bare(entry_name(entry)).as_str())))
    }

    pub(super) fn names(&self) -> Vec<String> {
        self.block_states.as_ref().map(|one| one.palette.iter().map(|entry| bare(entry_name(entry))).collect()).unwrap_or_default()
    }

    pub(super) fn full_states(&self) -> Vec<String> {
        self.block_states.as_ref().map(|one| one.palette.iter().map(full_state).collect()).unwrap_or_default()
    }

    pub(super) fn biome(&self) -> Option<&str> {
        self.biomes.as_ref()?.palette.first().map(String::as_str)
    }

    pub(super) fn pick(&self, local: usize) -> usize {
        let Some(states) = &self.block_states else { return 0 };
        match block_bits(states.palette.len()) {
            0 => 0,
            bits => state_at(states.data.as_deref().unwrap_or(&[]), bits, local),
        }
    }
}

fn block_bits(names: usize) -> usize {
    if names > 1 {
        ((usize::BITS - (names - 1).leading_zeros()) as usize).max(4)
    } else {
        0
    }
}

pub(super) fn chunk_at(bytes: &[u8], cx: i32, cz: i32) -> Option<Chunk> {
    let index = (cx.rem_euclid(32) + cz.rem_euclid(32) * 32) as usize;
    let (offset, _) = location(bytes, index)?;
    fastnbt::from_bytes::<Chunk>(&payload(bytes, offset)?).ok()
}

#[derive(Serialize, Deserialize)]
struct KeptStates {
    palette: Vec<String>,
    data: Option<fastnbt::LongArray>,
}

#[derive(Serialize, Deserialize)]
struct KeptSection {
    #[serde(rename = "Y", default)]
    y: i8,
    block_states: KeptStates,
    biomes: Option<KeptStates>,
    #[serde(rename = "BlockLight", default, skip_serializing_if = "Option::is_none")]
    block_light: Option<fastnbt::ByteArray>,
    #[serde(rename = "SkyLight", default, skip_serializing_if = "Option::is_none")]
    sky_light: Option<fastnbt::ByteArray>,
}

#[derive(Serialize)]
struct KeptChunk {
    sections: Vec<KeptSection>,
}

fn kept_states(states: &States) -> KeptStates {
    let names: Vec<String> = states.palette.iter().map(entry_state).collect();
    let bits = block_bits(names.len());
    let data: &[i64] = states.data.as_deref().unwrap_or(&[]);
    let mut palette: Vec<String> = Vec::new();
    let mut moved: Vec<Option<usize>> = vec![None; names.len()];
    let mut cells = vec![0usize; 4096];
    for (local, cell) in cells.iter_mut().enumerate() {
        let pick = if bits == 0 { 0 } else { state_at(data, bits, local) };
        let Some(slot) = moved.get_mut(pick) else { continue };
        *cell = *slot.get_or_insert_with(|| {
            palette.iter().position(|one| *one == names[pick]).unwrap_or_else(|| {
                palette.push(names[pick].clone());
                palette.len() - 1
            })
        });
    }
    pack_states(palette, &cells)
}

fn pack_states(palette: Vec<String>, cells: &[usize]) -> KeptStates {
    let bits = block_bits(palette.len());
    if bits == 0 {
        return KeptStates { palette, data: None };
    }
    let per = 64 / bits;
    let packed = cells.chunks(per).map(|run| run.iter().enumerate().fold(0u64, |sum, (at, id)| sum | (*id as u64) << (at * bits)) as i64);
    KeptStates { palette, data: Some(fastnbt::LongArray::new(packed.collect())) }
}

pub(super) fn kept_sections(raw: &[u8]) -> Option<Vec<(i32, Vec<u8>)>> {
    let chunk = fastnbt::from_bytes::<Chunk>(raw).ok()?;
    chunk
        .sections
        .into_iter()
        .filter_map(|section| Some((section.y, section.block_states.filter(|one| !one.palette.is_empty())?, section.biomes)))
        .map(|(y, states, biomes)| {
            let biomes = biomes.map(|one| KeptStates { palette: one.palette, data: one.data });
            let one = KeptSection { y: 0, block_states: kept_states(&states), biomes, block_light: None, sky_light: None };
            Some((i32::from(y), fastnbt::to_bytes(&one).ok()?))
        })
        .collect()
}

pub(super) fn with_cells(raw: &[u8], cells: &[([i32; 3], &str)]) -> Option<Vec<u8>> {
    let chunk = fastnbt::from_bytes::<Chunk>(raw).ok()?;
    let mut by_y: HashMap<i32, Vec<(usize, String)>> = HashMap::new();
    for ([x, y, z], state) in cells {
        let local = (y.rem_euclid(16) * 256 + z.rem_euclid(16) * 16 + x.rem_euclid(16)) as usize;
        by_y.entry(y.div_euclid(16)).or_default().push((local, normal_state(state)));
    }
    let mut sections = Vec::new();
    for section in chunk.sections {
        let biomes = section.biomes.map(|one| KeptStates { palette: one.palette, data: one.data });
        let was = section.block_states.filter(|one| !one.palette.is_empty()).as_ref().map(kept_states);
        let changes = by_y.remove(&i32::from(section.y));
        if was.is_none() && changes.is_none() {
            continue;
        }
        let was = was.unwrap_or_else(|| KeptStates { palette: vec!["minecraft:air".into()], data: None });
        let block_states = match changes {
            Some(changes) => changed_states(was, changes),
            None => was,
        };
        sections.push(KeptSection { y: section.y, block_states, biomes, block_light: section.block_light, sky_light: section.sky_light });
    }
    for (y, changes) in by_y {
        let Ok(y) = i8::try_from(y) else { continue };
        let block_states = changed_states(KeptStates { palette: vec!["minecraft:air".into()], data: None }, changes);
        sections.push(KeptSection { y, block_states, biomes: None, block_light: None, sky_light: None });
    }
    sections.sort_by_key(|one| one.y);
    relight(&mut sections, cells);
    fastnbt::to_bytes(&KeptChunk { sections }).ok()
}

fn light_at(list: &[i8], local: usize) -> u8 {
    let pair = list[local / 2] as u8;
    if local.is_multiple_of(2) {
        pair & 15
    } else {
        pair >> 4
    }
}

fn relight(sections: &mut [KeptSection], cells: &[([i32; 3], &str)]) {
    let mut open: Vec<[i32; 3]> = cells
        .iter()
        .filter(|(_, state)| bare(state) == "minecraft:air")
        .map(|([x, y, z], _)| [x.rem_euclid(16), *y, z.rem_euclid(16)])
        .collect();
    open.sort_unstable_by_key(|[_, y, _]| -y);
    let at = |[x, y, z]: [i32; 3]| (y.rem_euclid(16) * 256 + z * 16 + x) as usize;
    for sky in [true, false] {
        for turn in 0..2 {
            for step in 0..open.len() {
                let [x, y, z] = open[if turn == 0 { step } else { open.len() - 1 - step }];
                let lit = |sections: &[KeptSection], cell: [i32; 3]| {
                    let section = sections.iter().find(|one| i32::from(one.y) == cell[1].div_euclid(16))?;
                    let list = if sky { &section.sky_light } else { &section.block_light };
                    list.as_ref().filter(|list| list.len() == 2048).map(|list| light_at(list, at(cell)))
                };
                let near = [[x, y + 1, z], [x, y - 1, z], [x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]];
                let best = near
                    .into_iter()
                    .filter(|[x, _, z]| (0..16).contains(x) && (0..16).contains(z))
                    .filter_map(|cell| {
                        lit(sections, cell).map(|one| if sky && one == 15 && cell[1] > y { 15 } else { one.saturating_sub(1) })
                    })
                    .max()
                    .unwrap_or(0);
                let Some(section) = sections.iter_mut().find(|one| i32::from(one.y) == y.div_euclid(16)) else { continue };
                let list = if sky { &mut section.sky_light } else { &mut section.block_light };
                let Some(list) = list.as_mut().filter(|list| list.len() == 2048) else { continue };
                let local = at([x, y, z]);
                if best > light_at(list, local) {
                    let pair = list[local / 2] as u8;
                    list[local / 2] = (if local.is_multiple_of(2) { (pair & 240) | best } else { (pair & 15) | (best << 4) }) as i8;
                }
            }
        }
    }
}

fn changed_states(was: KeptStates, changes: Vec<(usize, String)>) -> KeptStates {
    let KeptStates { mut palette, data } = was;
    let bits = block_bits(palette.len());
    let data: &[i64] = data.as_deref().unwrap_or(&[]);
    let mut cells: Vec<usize> = (0..4096).map(|local| if bits == 0 { 0 } else { state_at(data, bits, local) }).collect();
    for (local, state) in changes {
        cells[local] = palette.iter().position(|one| *one == state).unwrap_or_else(|| {
            palette.push(state);
            palette.len() - 1
        });
    }
    pack_states(palette, &cells)
}

pub(super) fn whole_chunk(sections: &[(i32, Vec<u8>)]) -> Option<Vec<u8>> {
    let sections = sections
        .iter()
        .filter_map(|(y, body)| {
            let mut one = fastnbt::from_bytes::<KeptSection>(body).ok()?;
            one.y = i8::try_from(*y).ok()?;
            Some(one)
        })
        .collect();
    fastnbt::to_bytes(&KeptChunk { sections }).ok()
}

const LANES: usize = 4;

fn chunks_in(b: &Bounds, rx: i32, rz: i32, bytes: Option<&[u8]>, live: &LiveChunks) -> Vec<Found> {
    let (cx0, cx1) = ((b.x0.max(rx * 512)) >> 4, (b.x1.min(rx * 512 + 511)) >> 4);
    let (cz0, cz1) = ((b.z0.max(rz * 512)) >> 4, (b.z1.min(rz * 512 + 511)) >> 4);
    let spots: Vec<(i32, i32)> = (cz0..=cz1).flat_map(|cz| (cx0..=cx1).map(move |cx| (cx, cz))).collect();
    let read = |&(cx, cz): &(i32, i32)| {
        let saved = bytes.and_then(|bytes| chunk_at(bytes, cx, cz));
        match live.get(&(cx, cz)).and_then(|raw| fastnbt::from_bytes::<Chunk>(raw).ok()) {
            Some(mut chunk) => {
                chunk.block_entities = saved.map(|one| one.block_entities).unwrap_or_default();
                Found { cx, cz, chunk: Some(chunk), gap: None }
            }
            None if saved.as_ref().is_some_and(Chunk::whole) => Found { cx, cz, chunk: saved, gap: None },
            None => Found { cx, cz, chunk: saved, gap: Some(bytes.map_or(0, |bytes| saved_at(bytes, cx, cz))) },
        }
    };
    let lanes = std::thread::available_parallelism().map_or(1, |all| (all.get() / 2).clamp(1, LANES));
    if lanes == 1 || spots.len() < LANES * 2 {
        return spots.iter().map(read).collect();
    }
    let read = &read;
    std::thread::scope(|scope| {
        let parts: Vec<_> =
            spots.chunks(spots.len().div_ceil(lanes)).map(|part| scope.spawn(move || part.iter().map(read).collect::<Vec<_>>())).collect();
        parts.into_iter().flat_map(|part| part.join().unwrap_or_default()).collect()
    })
}

#[cfg(test)]
pub fn read_box(bounds: Bounds, regions: &[RegionBytes], deep: bool) -> Reader {
    read_live_box(bounds, regions, deep, &LiveChunks::new())
}

pub fn read_live_box(bounds: Bounds, regions: &[RegionBytes], deep: bool, live: &LiveChunks) -> Reader {
    if !deep {
        let mut reader = Reader::new(bounds);
        for ((rx, rz), bytes) in regions {
            for found in chunks_in(&bounds, *rx, *rz, bytes.as_deref(), live) {
                reader.take(found);
            }
        }
        return reader;
    }
    let chunks: Vec<_> = regions.iter().flat_map(|((rx, rz), bytes)| chunks_in(&bounds, *rx, *rz, bytes.as_deref(), live)).collect();
    let filled = || chunks.iter().filter_map(|found| found.chunk.as_ref()).flat_map(|chunk| &chunk.sections);
    let low = filled().filter(|one| one.block_states.is_some()).map(|one| i32::from(one.y) * 16).min();
    let high = filled().filter(|one| one.solid()).map(|one| i32::from(one.y) * 16 + 15).max();
    let mut b = bounds;
    if let (Some(low), Some(high)) = (low, high) {
        (b.y0, b.y1) = (low, high.min(low + MAX_DEEP - 1).max(low));
    } else {
        b.y1 = b.y0 + 15;
    }
    let mut reader = Reader::new(b);
    reader.deep = true;
    for found in chunks {
        reader.take(found);
    }
    reader
}

const IGNORED: [&str; 3] = ["distance", "persistent", "power"];

fn wet_by_itself(name: &str) -> bool {
    let plain = name.strip_prefix("minecraft:").unwrap_or_default();
    matches!(plain, "conduit" | "sea_pickle") || ["_coral", "_coral_fan", "_coral_wall_fan"].iter().any(|end| plain.ends_with(end))
}

fn prop_text(value: &fastnbt::Value) -> Option<String> {
    match value {
        fastnbt::Value::String(text) => Some(text.clone()),
        fastnbt::Value::Byte(one) => Some((*one != 0).to_string()),
        fastnbt::Value::Int(one) => Some(one.to_string()),
        _ => None,
    }
}

fn entry_props(entry: &fastnbt::Value) -> Option<Vec<(String, String)>> {
    let fastnbt::Value::Compound(map) = entry else { return None };
    let Some(fastnbt::Value::Compound(props)) = map.get("Properties").or_else(|| map.get("properties")) else { return None };
    Some(props.iter().filter_map(|(key, value)| prop_text(value).map(|text| (key.clone(), text))).collect())
}

fn entry_state(entry: &fastnbt::Value) -> String {
    let name = entry_name(entry);
    match entry_props(entry) {
        Some(list) => join_state(name, list),
        None => name.to_string(),
    }
}

fn full_state(entry: &fastnbt::Value) -> String {
    let name = bare(entry_name(entry));
    let mut props = entry_props(entry).unwrap_or_default();
    props.retain(|(key, value)| key != "waterlogged" || value == "true");
    if props.is_empty() {
        return name;
    }
    props.sort();
    let inner: Vec<String> = props.into_iter().map(|(key, value)| format!("{key}={value}")).collect();
    format!("{name}[{}]", inner.join(","))
}

fn join_state(name: &str, mut props: Vec<(String, String)>) -> String {
    let name = bare(name);
    let usual = wet_by_itself(&name);
    if usual && !props.iter().any(|(key, _)| key == "waterlogged") {
        props.push(("waterlogged".to_string(), "true".to_string()));
    }
    props.retain(|(key, value)| !IGNORED.contains(&key.as_str()) && (key != "waterlogged" || usual || value == "true"));
    if props.is_empty() {
        return name;
    }
    props.sort();
    let inner: Vec<String> = props.into_iter().map(|(key, value)| format!("{key}={value}")).collect();
    format!("{name}[{}]", inner.join(","))
}

pub fn normal_state(state: &str) -> String {
    let inner = state.split_once('[').map(|(_, rest)| rest.trim_end_matches(']')).unwrap_or_default();
    let props = inner
        .split(',')
        .filter_map(|one| one.split_once('=').map(|(key, value)| (key.trim().to_string(), value.trim().to_string())))
        .collect();
    join_state(state, props)
}

fn entry_name(entry: &fastnbt::Value) -> &str {
    match entry {
        fastnbt::Value::String(name) => name,
        fastnbt::Value::Compound(map) => ["Name", "id", ""]
            .iter()
            .find_map(|key| match map.get(*key) {
                Some(fastnbt::Value::String(name)) => Some(name.as_str()),
                _ => None,
            })
            .unwrap_or_default(),
        _ => "",
    }
}

pub fn bare(state: &str) -> String {
    let name = state.split('[').next().unwrap_or_default().trim();
    if name.is_empty() || name.contains(':') {
        name.to_string()
    } else {
        format!("minecraft:{name}")
    }
}

pub fn region_candidates(level: &str, world: &str) -> Vec<String> {
    let world = world.trim();
    let (space, path) = world.split_once(':').unwrap_or(("minecraft", world));
    let fine = |one: &str| {
        !one.is_empty()
            && !one.contains("..")
            && !one.starts_with(['.', '/'])
            && one.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.' | '-' | '/'))
    };
    if !fine(space) || !fine(path) {
        return Vec::new();
    }
    match (space, path) {
        ("minecraft", "overworld") => vec![format!("{level}/region"), format!("{level}/dimensions/minecraft/overworld/region")],
        ("minecraft", "the_nether") => vec![
            format!("{level}/dimensions/minecraft/the_nether/region"),
            format!("{level}/DIM-1/region"),
            format!("{level}_nether/DIM-1/region"),
        ],
        ("minecraft", "the_end") => vec![
            format!("{level}/dimensions/minecraft/the_end/region"),
            format!("{level}/DIM1/region"),
            format!("{level}_the_end/DIM1/region"),
        ],
        _ => {
            let mut out = vec![format!("{level}/dimensions/{space}/{path}/region")];
            if !path.contains('/') {
                out.push(format!("{path}/region"));
            }
            out
        }
    }
}

fn nibble(data: &fastnbt::ByteArray, local: usize) -> u8 {
    let byte = data.get(local / 2).copied().unwrap_or(0) as u8;
    if local.is_multiple_of(2) {
        byte & 15
    } else {
        byte >> 4
    }
}

fn state_at(data: &[i64], bits: usize, index: usize) -> usize {
    let per = 64 / bits;
    let long = data.get(index / per).copied().unwrap_or(0) as u64;
    ((long >> ((index % per) * bits)) & ((1u64 << bits) - 1)) as usize
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Veil {
    Open,
    Thin,
    Solid,
}

fn veil_of(state: &str) -> Veil {
    let name = bare(state);
    let plain = name.split_once(':').map_or(name.as_str(), |(_, rest)| rest);
    let has = |list: &[&str]| list.iter().any(|one| plain.contains(one));
    if plain == "water"
        || plain == "ice"
        || plain == "bubble_column"
        || has(&["leaves", "kelp", "seagrass"])
        || state.contains("waterlogged=true")
    {
        Veil::Thin
    } else if AIR.contains(&name.as_str())
        || plain == "snow"
        || plain == "short_grass"
        || has(&[
            "tall_",
            "flower",
            "fern",
            "bush",
            "vine",
            "sapling",
            "glass",
            "dandelion",
            "poppy",
            "tulip",
            "litter",
            "petals",
            "reeds",
            "sugar_cane",
        ])
    {
        Veil::Open
    } else {
        Veil::Solid
    }
}

pub fn lands_of(names: &[String]) -> Vec<bool> {
    names.iter().map(|name| veil_of(name) == Veil::Solid).collect()
}

pub struct Reader {
    bounds: Bounds,
    names: Vec<String>,
    lookup: HashMap<String, u16>,
    cells: Vec<u16>,
    light: Vec<u8>,
    missing: bool,
    gaps: Vec<(i32, i32, u32)>,
    biome_names: Vec<String>,
    column_biome: Vec<u8>,
    column_top: Vec<i32>,
    floor: Option<i32>,
    deep: bool,
    packed: bool,
}

impl Reader {
    pub fn new(bounds: Bounds) -> Reader {
        let size = (bounds.width() * bounds.height() * bounds.depth()) as usize;
        let air = AIR[0].to_string();
        let columns = (bounds.width() * bounds.depth()) as usize;
        Reader {
            bounds,
            names: vec![air.clone()],
            lookup: HashMap::from([(air, 0)]),
            cells: vec![0; size],
            light: vec![FULL_SKY; size],
            missing: false,
            gaps: Vec::new(),
            biome_names: Vec::new(),
            column_biome: vec![0; columns],
            column_top: vec![i32::MIN; columns],
            floor: None,
            deep: false,
            packed: false,
        }
    }

    pub fn packed(mut self, packed: bool) -> Reader {
        self.packed = packed;
        self
    }

    fn id(&mut self, name: &str) -> u16 {
        if let Some(found) = self.lookup.get(name) {
            return *found;
        }
        if AIR.contains(&bare(name).as_str()) {
            return 0;
        }
        let name = normal_state(name);
        if let Some(found) = self.lookup.get(&name) {
            return *found;
        }
        let next = self.names.len().min(u16::MAX as usize) as u16;
        self.names.push(name.clone());
        self.lookup.insert(name, next);
        next
    }

    fn biome_id(&mut self, name: &str) -> u8 {
        if let Some(found) = self.biome_names.iter().position(|one| one == name) {
            return found as u8;
        }
        if self.biome_names.len() >= u8::MAX as usize {
            return 0;
        }
        self.biome_names.push(name.to_string());
        (self.biome_names.len() - 1) as u8
    }

    #[cfg(test)]
    pub fn region(&mut self, rx: i32, rz: i32, bytes: Option<&[u8]>) {
        for found in chunks_in(&self.bounds, rx, rz, bytes, &LiveChunks::new()) {
            self.take(found);
        }
    }

    fn take(&mut self, found: Found) {
        if let Some(at) = found.gap {
            self.gaps.push((found.cx, found.cz, at));
        }
        match found.chunk {
            Some(chunk) => self.chunk(found.cx, found.cz, chunk),
            None => self.missing = true,
        }
    }

    fn shine_down(&mut self, xs: (i32, i32), zs: (i32, i32)) {
        let b = self.bounds;
        let (w, d) = (b.width() as usize, b.depth() as usize);
        let kinds: Vec<Veil> = self.names.iter().map(|name| veil_of(name)).collect();
        for z in zs.0..=zs.1 {
            for x in xs.0..=xs.1 {
                let mut sky = 15u8;
                for y in (b.y0..=b.y1).rev() {
                    let at = ((y - b.y0) as usize * d + (z - b.z0) as usize) * w + (x - b.x0) as usize;
                    let kind = kinds.get(self.cells[at] as usize).copied().unwrap_or(Veil::Solid);
                    if kind == Veil::Thin {
                        sky = sky.saturating_sub(1);
                    }
                    self.light[at] = sky << 4 | (self.light[at] & 15);
                    if kind == Veil::Solid {
                        sky = 0;
                    }
                }
            }
        }
    }

    fn flag(&self, spot: [i32; 3], one: &Worn) -> Option<String> {
        let away = super::createdeco::target(one.track.as_ref())?;
        let ahead = one.ahead.as_ref().and_then(fastnbt::Value::as_i64).unwrap_or(1) != 0;
        let b = self.bounds;
        let [x, y, z] = [0, 1, 2].map(|at| spot[at] + away[at]);
        let inside = (b.x0..=b.x1).contains(&x) && (b.y0..=b.y1).contains(&y) && (b.z0..=b.z1).contains(&z);
        let seen = inside.then(|| {
            let at = ((y - b.y0) as usize * b.depth() as usize + (z - b.z0) as usize) * b.width() as usize + (x - b.x0) as usize;
            self.names[self.cells[at] as usize].as_str()
        });
        let guess = if away[0].abs() >= away[2].abs() { "[shape=zo]" } else { "[shape=xo]" };
        super::createdeco::flag(seen.filter(|one| one.contains("track[")).unwrap_or(guess), away, ahead)
    }

    fn chunk(&mut self, cx: i32, cz: i32, chunk: Chunk) {
        let b = self.bounds;
        let (w, d) = (b.width() as usize, b.depth() as usize);
        let (x0, x1) = (b.x0.max(cx * 16), b.x1.min(cx * 16 + 15));
        let (z0, z1) = (b.z0.max(cz * 16), b.z1.min(cz * 16 + 15));
        let lit = chunk.lit;
        let worn = chunk.block_entities;
        let mut sections = chunk.sections;
        let roofed = |one: &Section| one.names().iter().any(|name| name == "minecraft:netherrack" || name == "minecraft:end_stone");
        let dark = !lit && !sections.iter().any(|one| one.sky_light.is_some() || roofed(one));
        sections.sort_by_key(|one| std::cmp::Reverse(one.y));
        let mut above: Option<fastnbt::ByteArray> = None;
        for section in &mut sections {
            let base = i32::from(section.y) * 16;
            let own = section.sky_light.take().filter(|one| one.len() == 2048);
            let (y0, y1) = (b.y0.max(base), b.y1.min(base + 15));
            let glow = section.block_light.as_ref().filter(|one| one.len() == 2048);
            let from = (x0 - cx * 16) as usize;
            let row = (x1 - x0 + 1) as usize;
            let mut shine = [FULL_SKY; 4096];
            match (&own, &above) {
                (Some(own), _) => {
                    for (pair, byte) in shine.as_chunks_mut::<2>().0.iter_mut().zip(own.iter()) {
                        *pair = [(*byte as u8) << 4, *byte as u8 & 0xf0];
                    }
                }
                (None, Some(above)) => {
                    let (first, rest) = shine.split_at_mut(256);
                    for (side, cell) in first.iter_mut().enumerate() {
                        *cell = nibble(above, side) << 4;
                    }
                    rest.as_chunks_mut::<256>().0.iter_mut().for_each(|layer| layer.copy_from_slice(first));
                }
                (None, None) => {}
            }
            if let Some(glow) = glow {
                for (pair, byte) in shine.as_chunks_mut::<2>().0.iter_mut().zip(glow.iter()) {
                    pair[0] |= *byte as u8 & 15;
                    pair[1] |= *byte as u8 >> 4;
                }
            }
            for y in y0..=y1 {
                for z in z0..=z1 {
                    let local = ((y - base) * 256 + (z - cz * 16) * 16) as usize + from;
                    let at = ((y - b.y0) as usize * d + (z - b.z0) as usize) * w + (x0 - b.x0) as usize;
                    self.light[at..at + row].copy_from_slice(&shine[local..local + row]);
                }
            }
            if own.is_some() {
                above = own;
            }
        }
        for section in sections {
            let Some(states) = section.block_states else { continue };
            let base = i32::from(section.y) * 16;
            self.floor = Some(self.floor.map_or(base, |low| low.min(base)));
            let (y0, y1) = (b.y0.max(base), b.y1.min(base + 15));
            if y0 > y1 || states.palette.is_empty() {
                continue;
            }
            let ids: Vec<u16> = states.palette.iter().map(|one| self.id(&entry_state(one))).collect();
            let bits = block_bits(ids.len());
            let data: &[i64] = states.data.as_deref().unwrap_or(&[]);
            let biomes = section.biomes.as_ref();
            let biome_ids: Vec<u8> = biomes.map(|one| one.palette.iter().map(|name| self.biome_id(name)).collect()).unwrap_or_default();
            let biome_bits = if biome_ids.len() > 1 { (usize::BITS - (biome_ids.len() - 1).leading_zeros()) as usize } else { 0 };
            let biome_data: &[i64] = biomes.and_then(|one| one.data.as_deref()).unwrap_or(&[]);
            let mut picks = [0u16; 4096];
            if let Some(per) = 64usize.checked_div(bits) {
                let mask = (1u64 << bits) - 1;
                for (group, long) in picks.chunks_mut(per).zip(data) {
                    let mut long = *long as u64;
                    for cell in group {
                        *cell = ids.get((long & mask) as usize).copied().unwrap_or(0);
                        long >>= bits;
                    }
                }
                let read = (data.len() * per).min(4096);
                picks[read..].fill(ids[0]);
            } else {
                picks.fill(ids[0]);
            }
            let from = (x0 - cx * 16) as usize;
            let row = (x1 - x0 + 1) as usize;
            for y in y0..=y1 {
                for z in z0..=z1 {
                    let local = ((y - base) * 256 + (z - cz * 16) * 16) as usize + from;
                    let at = ((y - b.y0) as usize * d + (z - b.z0) as usize) * w + (x0 - b.x0) as usize;
                    self.cells[at..at + row].copy_from_slice(&picks[local..local + row]);
                }
            }
            if biome_ids.is_empty() {
                continue;
            }
            for z in z0..=z1 {
                for x in x0..=x1 {
                    let column = (z - b.z0) as usize * w + (x - b.x0) as usize;
                    let side = ((z - cz * 16) * 16 + (x - cx * 16)) as usize;
                    let Some(y) = (y0.max(self.column_top[column])..=y1).rev().find(|y| picks[(y - base) as usize * 256 + side] != 0)
                    else {
                        continue;
                    };
                    self.column_top[column] = y;
                    let spot = (((y - base) >> 2) * 16 + ((z - cz * 16) >> 2) * 4 + ((x - cx * 16) >> 2)) as usize;
                    let pick = if biome_bits == 0 { 0 } else { state_at(biome_data, biome_bits, spot) };
                    self.column_biome[column] = biome_ids.get(pick).copied().unwrap_or(0);
                }
            }
        }
        for one in worn {
            let Some([x, y, z]) = one.at().filter(|[x, y, z]| (x0..=x1).contains(x) && (b.y0..=b.y1).contains(y) && (z0..=z1).contains(z))
            else {
                continue;
            };
            let at = ((y - b.y0) as usize * d + (z - b.z0) as usize) * w + (x - b.x0) as usize;
            let state = self.names[self.cells[at] as usize].clone();
            if state.starts_with("create:track_station") {
                if let Some(deco) = self.flag([x, y, z], &one) {
                    self.cells[at] = self.id(&super::deco::with(&state, &deco));
                }
                continue;
            }
            if let Some(deco) = one.deco(&state) {
                self.cells[at] = self.id(&super::deco::with(&state, &deco));
                continue;
            }
            if !state.contains("copycat") {
                continue;
            }
            if let Some(material) = one.state() {
                self.cells[at] = self.id(&dressed(&state, &material));
            }
        }
        if dark {
            self.shine_down((x0, x1), (z0, z1));
        }
    }

    pub fn finish(self, palette: &Palette, extra: &[String]) -> BlockBox {
        let packed = self.packed;
        let Raw { mut view, cells, light, columns } = self.raw(palette, extra);
        view.cells = cells_text(&cells, packed);
        view.light = light_text(&light, packed);
        if !columns.is_empty() {
            view.biomes = base64::engine::general_purpose::STANDARD.encode(&columns);
        }
        view
    }

    pub fn raw(mut self, palette: &Palette, extra: &[String]) -> Raw {
        for one in extra.iter().take(MAX_EXTRA) {
            self.id(one);
        }
        let colors = self
            .names
            .iter()
            .map(|name| {
                let name = bare(&undressed(name).map_or_else(|| name.clone(), |one| one.1));
                palette.known(&name).unwrap_or_else(|| guess(&name))
            })
            .collect();
        let mut b = self.bounds;
        let layer = (b.width() * b.depth()) as usize;
        let floor = self.floor.unwrap_or(b.y0);
        let lands = lands_of(&self.names);
        let mut open = vec![true; layer];
        let mut ground = None;
        for (at, (cells, light)) in self.cells.chunks(layer).zip(self.light.chunks_mut(layer)).enumerate().rev() {
            for ((open, cell), light) in open.iter_mut().zip(cells).zip(light) {
                if !*open {
                    continue;
                }
                if lands[*cell as usize] {
                    *open = false;
                    ground = Some(b.y0 + at as i32);
                } else if *light >> 4 < DIM {
                    *light = DIM << 4 | *light & 15;
                }
            }
        }
        let filled = |y: i32| self.cells[(y - b.y0) as usize * layer..(y - b.y0 + 1) as usize * layer].iter().any(|one| *one != 0);
        let most = MAX_HEIGHT.min((MAX_CELLS / (b.width() * b.depth())).max(32));
        let mut cells = &self.cells[..];
        let mut light = &self.light[..];
        if self.deep {
            let top = (b.y0..=b.y1).rev().find(|y| filled(*y)).unwrap_or(b.y0);
            cells = &cells[..(top - b.y0 + 1) as usize * layer];
            light = &light[..(top - b.y0 + 1) as usize * layer];
            b.y1 = top;
        } else if b.height() > most {
            let top = (b.y0..=b.y1).rev().find(|y| filled(*y)).unwrap_or(b.y0 + most - 1).max(b.y0 + most - 1);
            let ground = ground.unwrap_or(top);
            let tall = (MAX_TALL / (b.width() * b.depth())).max(most);
            let low = (top - tall + 1).max(ground - DIG).min(top - 15).max(b.y0);
            cells = &cells[(low - b.y0) as usize * layer..(top - b.y0 + 1) as usize * layer];
            light = &light[(low - b.y0) as usize * layer..(top - b.y0 + 1) as usize * layer];
            b.y0 = low;
            b.y1 = top;
        }
        let (cells, light) = (cells.to_vec(), light.to_vec());
        let tints = self.biome_names.iter().flat_map(|name| palette.tints(palette.biomes.get(name))).collect();
        let columns = if self.biome_names.is_empty() { Vec::new() } else { self.column_biome };
        let view = BlockBox {
            x: b.x0,
            y: b.y0,
            z: b.z0,
            width: b.width(),
            height: b.height(),
            depth: b.depth(),
            names: self.names,
            colors,
            cells: String::new(),
            light: String::new(),
            missing: self.missing,
            gaps: self.gaps,
            floor,
            tints,
            biomes: String::new(),
        };
        Raw { view, cells, light, columns }
    }
}

fn runs<T: PartialEq + Copy>(list: &[T], most: usize) -> impl Iterator<Item = (usize, T)> + '_ {
    list.chunk_by(|one, other| one == other).flat_map(move |run| run.chunks(most)).map(|run| (run.len(), run[0]))
}

fn text_of(raw: Vec<u8>, short: Option<Vec<u8>>) -> String {
    let engine = base64::engine::general_purpose::STANDARD;
    match short.filter(|one| one.len() < raw.len()) {
        Some(short) => format!("~{}", engine.encode(short)),
        None => engine.encode(raw),
    }
}

fn cells_text(cells: &[u16], packed: bool) -> String {
    let short = packed.then(|| runs(cells, 0xffff).flat_map(|(count, id)| [count as u16, id]).flat_map(u16::to_le_bytes).collect());
    text_of(cells.iter().copied().flat_map(u16::to_le_bytes).collect(), short)
}

fn light_text(light: &[u8], packed: bool) -> String {
    text_of(light.to_vec(), packed.then(|| runs(light, 0xff).flat_map(|(count, one)| [count as u8, one]).collect()))
}

fn guess(name: &str) -> u32 {
    let hash = name.bytes().fold(2_166_136_261u32, |acc, one| (acc ^ u32::from(one)).wrapping_mul(16_777_619));
    let pick = |shift: u32| 0x60 + ((hash >> shift) & 0x3f);
    pick(0) << 16 | pick(8) << 8 | pick(16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puts_old_blocks_back_into_a_chunk() {
        let stone = KeptStates { palette: vec!["minecraft:stone".into()], data: None };
        let one = KeptSection { y: 0, block_states: stone, biomes: None, block_light: None, sky_light: None };
        let raw = whole_chunk(&[(4, fastnbt::to_bytes(&one).unwrap())]).unwrap();
        let cells = [([-15, 64, 18], "minecraft:chest[facing=north]"), ([-15, 90, 18], "minecraft:glass")];
        let raw = with_cells(&raw, &cells).unwrap();
        let chunk = fastnbt::from_bytes::<Chunk>(&raw).unwrap();
        let name = |y: i8, local: usize| {
            let section = chunk.sections.iter().find(|one| one.y == y).unwrap();
            section.names()[section.pick(local)].clone()
        };
        assert_eq!(name(4, 2 * 16 + 1), "minecraft:chest");
        assert_eq!(name(4, 0), "minecraft:stone");
        assert_eq!(name(5, 10 * 256 + 2 * 16 + 1), "minecraft:glass");
        assert_eq!(name(5, 0), "minecraft:air");
    }

    #[test]
    fn lights_the_cells_an_old_wall_leaves_open() {
        let stone = KeptStates { palette: vec!["minecraft:stone".into()], data: None };
        let mut sky = vec![0i8; 2048];
        sky[(3 * 256) / 2] = 15;
        let one = KeptSection { y: 0, block_states: stone, biomes: None, block_light: None, sky_light: Some(fastnbt::ByteArray::new(sky)) };
        let raw = whole_chunk(&[(0, fastnbt::to_bytes(&one).unwrap())]).unwrap();
        let raw = with_cells(
            &raw,
            &[([0, 1, 0], "minecraft:air"), ([0, 2, 0], "minecraft:air"), ([1, 1, 0], "minecraft:air"), ([5, 5, 5], "minecraft:dirt")],
        )
        .unwrap();
        let chunk = fastnbt::from_bytes::<Chunk>(&raw).unwrap();
        let light = chunk.sections[0].sky_light.as_ref().unwrap();
        assert_eq!([light_at(light, 2 * 256), light_at(light, 256), light_at(light, 257)], [15, 15, 14]);
        assert_eq!(light_at(light, 5 * 256 + 5 * 16 + 5), 0);
    }

    #[test]
    fn tells_what_a_copycat_wears() {
        #[derive(Serialize)]
        struct Saved {
            sections: Vec<KeptSection>,
            block_entities: Vec<fastnbt::Value>,
        }
        let map =
            |rows: Vec<(&str, fastnbt::Value)>| fastnbt::Value::Compound(rows.into_iter().map(|(key, one)| (key.into(), one)).collect());
        let text = |one: &str| fastnbt::Value::String(one.into());
        let int = fastnbt::Value::Int;
        let log = map(vec![("Name", text("minecraft:oak_log")), ("Properties", map(vec![("axis", text("y"))]))]);
        let place = |x: i32, rows: Vec<(&str, fastnbt::Value)>| {
            let mut all = vec![("id", text("create:copycat")), ("x", int(x)), ("y", int(1)), ("z", int(0))];
            all.extend(rows);
            map(all)
        };
        let block_entities = vec![
            place(0, vec![("Material", text("minecraft:stone"))]),
            place(1, vec![("Material", text("create:copycat_base"))]),
            place(2, vec![("material_data", map(vec![("bottom", map(vec![("material", log)]))]))]),
        ];
        let states = KeptStates { palette: vec!["create:copycat_panel[facing=up]".into()], data: None };
        let one = KeptSection { y: 0, block_states: states, biomes: None, block_light: None, sky_light: None };
        let raw = fastnbt::to_bytes(&Saved { sections: vec![one], block_entities }).unwrap();
        let mut reader = Reader::new(Bounds::fit(0, 0, 0, 15, 15, 15));
        reader.take(Found { cx: 0, cz: 0, chunk: fastnbt::from_bytes(&raw).ok(), gap: None });
        let name = |x: usize| reader.names[reader.cells[256 + x] as usize].as_str();
        assert_eq!(name(0), "create:copycat_panel[facing=up,wears=minecraft:stone]");
        assert_eq!(name(1), "create:copycat_panel[facing=up]");
        assert_eq!(name(2), "create:copycat_panel[facing=up,wears=minecraft:oak_log..axis.y]");
        assert_eq!(undressed(name(2)), Some(("create:copycat_panel[facing=up]".into(), "minecraft:oak_log[axis=y]".into())));
        assert_eq!(undressed(name(1)), None);
    }

    #[test]
    fn keeps_shape_states_in_one_order() {
        assert_eq!(
            normal_state("oak_stairs[waterlogged=false,shape=straight,half=bottom,facing=east]"),
            "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]"
        );
        assert_eq!(normal_state("minecraft:oak_leaves[distance=3,persistent=false,waterlogged=false]"), "minecraft:oak_leaves");
        assert_eq!(normal_state("minecraft:stone"), "minecraft:stone");
    }

    #[test]
    fn remembers_the_water_inside_a_block() {
        let wet = "minecraft:oak_slab[type=bottom,waterlogged=true]";
        assert_eq!(normal_state("oak_slab[waterlogged=true,type=bottom]"), wet);
        assert_eq!(normal_state(wet), wet);
        assert_eq!(normal_state("oak_slab[type=bottom]"), "minecraft:oak_slab[type=bottom]");
        assert_eq!(normal_state("minecraft:conduit"), "minecraft:conduit[waterlogged=true]");
        let dry = "minecraft:tube_coral_fan[waterlogged=false]";
        assert_eq!(normal_state(&normal_state(dry)), dry);
        assert_eq!(normal_state("minecraft:tube_coral_block"), "minecraft:tube_coral_block");
    }

    #[test]
    fn reads_new_lowercase_properties() {
        let props = std::collections::HashMap::from([("half".to_string(), fastnbt::Value::String("upper".into()))]);
        let new = fastnbt::Value::Compound(std::collections::HashMap::from([
            ("id".to_string(), fastnbt::Value::String("minecraft:lilac".into())),
            ("properties".to_string(), fastnbt::Value::Compound(props.clone())),
        ]));
        let old = fastnbt::Value::Compound(std::collections::HashMap::from([
            ("Name".to_string(), fastnbt::Value::String("minecraft:lilac".into())),
            ("Properties".to_string(), fastnbt::Value::Compound(props)),
        ]));
        assert_eq!(entry_state(&new), "minecraft:lilac[half=upper]");
        assert_eq!(entry_state(&old), "minecraft:lilac[half=upper]");
    }

    #[derive(Serialize)]
    struct OutStates {
        palette: Vec<String>,
        data: fastnbt::LongArray,
    }

    #[derive(Serialize)]
    struct OutSection {
        #[serde(rename = "Y")]
        y: i8,
        block_states: OutStates,
        #[serde(skip_serializing_if = "Option::is_none")]
        biomes: Option<OutStates>,
        #[serde(rename = "SkyLight", skip_serializing_if = "Option::is_none")]
        sky_light: Option<fastnbt::ByteArray>,
        #[serde(rename = "BlockLight", skip_serializing_if = "Option::is_none")]
        block_light: Option<fastnbt::ByteArray>,
    }

    #[derive(Serialize)]
    struct OutChunk {
        sections: Vec<OutSection>,
    }

    fn region_with(chunk_x: usize, chunk_z: usize, chunk: &impl Serialize) -> Vec<u8> {
        let nbt = fastnbt::to_bytes(chunk).unwrap();
        let mut body = ((nbt.len() + 1) as u32).to_be_bytes().to_vec();
        body.push(3);
        body.extend_from_slice(&nbt);
        let sectors = body.len().div_ceil(4096);
        body.resize(sectors * 4096, 0);
        let mut bytes = vec![0u8; 8192];
        let at = (chunk_x + chunk_z * 32) * 4;
        bytes[at..at + 4].copy_from_slice(&[0, 0, 2, sectors as u8]);
        bytes.extend_from_slice(&body);
        bytes
    }

    #[test]
    fn reads_blocks_from_a_section() {
        let mut longs = vec![0i64; 256];
        let local = 3 * 256 + 2 * 16 + 1;
        longs[local / 16] |= 1i64 << ((local % 16) * 4);
        let chunk = OutChunk {
            sections: vec![OutSection {
                y: 4,
                block_states: OutStates {
                    palette: vec!["minecraft:air".into(), "minecraft:stone".into()],
                    data: fastnbt::LongArray::new(longs),
                },
                biomes: Some(OutStates {
                    palette: vec!["minecraft:plains".into(), "minecraft:swamp".into()],
                    data: fastnbt::LongArray::new(vec![1]),
                }),
                sky_light: Some(fastnbt::ByteArray::new(vec![0x7c; 2048])),
                block_light: Some(fastnbt::ByteArray::new(vec![0x52; 2048])),
            }],
        };
        let region = region_with(0, 0, &chunk);
        let bounds = Bounds::fit(0, 66, 0, 3, 68, 3);
        let mut reader = Reader::new(bounds);
        reader.region(0, 0, Some(&region));
        let view = reader.finish(&Palette::empty(), &["minecraft:dirt[snowy=false]".into()]);
        assert_eq!(view.names, vec!["minecraft:air", "minecraft:stone", "minecraft:dirt[snowy=false]"]);
        assert!(!view.missing);
        let raw = base64::engine::general_purpose::STANDARD.decode(view.cells).unwrap();
        let cells: Vec<u16> = raw.chunks(2).map(|two| u16::from_le_bytes([two[0], two[1]])).collect();
        let at = |x: i32, y: i32, z: i32| (((y - 66) * 4 + z) * 4 + x) as usize;
        assert_eq!(cells[at(1, 67, 2)], 1);
        assert_eq!(cells.iter().filter(|one| **one != 0).count(), 1);
        let light = base64::engine::general_purpose::STANDARD.decode(view.light).unwrap();
        assert_eq!(light.len(), cells.len());
        assert_eq!(light[at(0, 67, 2)], 0xc2);
        assert_eq!(light[at(1, 67, 2)], 0x75);
        assert_eq!(view.tints.len(), 6);
        let biomes = base64::engine::general_purpose::STANDARD.decode(view.biomes).unwrap();
        assert_eq!(biomes.len(), 16);
        assert_eq!(biomes[2 * 4 + 1], 1);
    }

    #[test]
    fn reads_whole_columns_of_any_height() {
        let layer = |y: i8, name: &str| OutSection {
            y,
            block_states: OutStates { palette: vec![name.into()], data: fastnbt::LongArray::new(Vec::new()) },
            biomes: None,
            sky_light: None,
            block_light: None,
        };
        let chunk = OutChunk {
            sections: vec![
                layer(-8, "minecraft:deepslate"),
                layer(-7, "minecraft:stone"),
                layer(20, "minecraft:dirt"),
                layer(21, "minecraft:air"),
            ],
        };
        let regions = [((0, 0), Some(region_with(0, 0, &chunk)))];
        let bounds = Bounds::fit(0, -64, 0, 1, 319, 1);
        let view = read_box(bounds, &regions, true).finish(&Palette::empty(), &[]);
        assert_eq!((view.y, view.height, view.floor), (-128, 128 + 336, -128));
        assert_eq!(view.names, ["minecraft:air", "minecraft:dirt", "minecraft:stone", "minecraft:deepslate"].map(String::from));
        let raw = base64::engine::general_purpose::STANDARD.decode(view.cells).unwrap();
        assert_eq!([raw[0], raw[16 * 8], raw[40 * 8], raw[raw.len() - 2]], [3, 2, 0, 1]);
        let flat = read_box(bounds, &regions, false).finish(&Palette::empty(), &[]);
        assert!(flat.height <= MAX_HEIGHT);
        assert_eq!(flat.floor, -128);
        let empty = read_box(bounds, &[((0, 0), None)], true).finish(&Palette::empty(), &[]);
        assert!(empty.missing);
        assert_eq!(empty.height, 1);
    }

    #[test]
    fn fills_unsaved_chunks_from_the_add_on() {
        let raw = base64::engine::general_purpose::STANDARD.decode(include_str!("../../../addon/tests/ground.txt").trim()).unwrap();
        let live = LiveChunks::from([((1, 0), std::sync::Arc::new(raw))]);
        let view = read_live_box(Bounds::fit(16, 0, 0, 47, 31, 15), &[((0, 0), None)], false, &live).finish(&Palette::empty(), &[]);
        assert_eq!(view.gaps, [(2, 0, 0)]);
        assert!(view.missing);
        assert!(view.names.contains(&"minecraft:oak_stairs[facing=east,half=bottom]".to_string()), "{:?}", view.names);
        let cells = base64::engine::general_purpose::STANDARD.decode(view.cells).unwrap();
        let at = |x: usize, y: usize, z: usize| {
            let spot = ((y * view.depth as usize + z) * view.width as usize + x) * 2;
            view.names[u16::from_le_bytes([cells[spot], cells[spot + 1]]) as usize].as_str()
        };
        assert_eq!((at(0, 0, 0), at(1, 0, 0)), ("minecraft:stone", "minecraft:oak_stairs[facing=east,half=bottom]"));
        assert_eq!((at(0, 1, 0), at(0, 16, 0)), ("minecraft:dirt", "minecraft:air"));
        let light = base64::engine::general_purpose::STANDARD.decode(view.light).unwrap();
        assert_eq!((light[0], light[1]), (0x0e, 0x00));
    }

    #[test]
    fn marks_missing_chunks_and_clamps() {
        let bounds = Bounds::fit(10, 0, 10, 500, 400, 12);
        assert_eq!(bounds.width(), MAX_SIDE);
        assert_eq!(bounds.height(), MAX_SCAN);
        let mut reader = Reader::new(Bounds::fit(-2, 0, -2, 1, 1, 1));
        assert_eq!(Bounds::fit(-2, 0, -2, 1, 1, 1).regions().len(), 4);
        reader.region(0, 0, None);
        assert!(reader.finish(&Palette::empty(), &[]).missing);
    }

    #[test]
    fn packs_long_runs_only_when_shorter() {
        let read = |text: &str| base64::engine::general_purpose::STANDARD.decode(text).unwrap();
        assert_eq!(read(cells_text(&[0, 0, 0, 7], true).strip_prefix('~').unwrap_or("")), Vec::<u8>::new());
        assert_eq!(read(cells_text(&[0, 0, 0, 0, 0, 7], true).strip_prefix('~').unwrap()), [5, 0, 0, 0, 1, 0, 7, 0]);
        assert_eq!(read(&cells_text(&[1, 2], true)), [1, 0, 2, 0]);
        assert_eq!(read(light_text(&[9; 300], true).strip_prefix('~').unwrap()), [255, 9, 45, 9]);
        assert!(!light_text(&[9; 300], false).starts_with('~'));
    }

    #[test]
    fn keeps_the_ground_under_a_tower() {
        let mut reader = Reader::new(Bounds::fit(0, -64, 0, 9, 319, 9));
        let stone = reader.id("minecraft:stone");
        for column in 0..100 {
            reader.cells[(63 + 64) * 100 + column] = stone;
        }
        for y in 64..240 {
            reader.cells[(y + 64) as usize * 100 + 55] = stone;
        }
        let view = reader.finish(&Palette::empty(), &[]);
        assert_eq!((view.y, view.y + view.height - 1), (63 - DIG, 239));
    }

    #[test]
    fn keeps_the_sea_floor() {
        let mut reader = Reader::new(Bounds::fit(0, -64, 0, 9, 319, 9));
        let (stone, water, kelp) = (reader.id("minecraft:stone"), reader.id("minecraft:water[level=0]"), reader.id("minecraft:kelp_plant"));
        for column in 0..100 {
            for y in 21..63 {
                reader.cells[(y + 64) as usize * 100 + column] = if column % 7 == 0 { kelp } else { water };
            }
            reader.cells[(20 + 64) * 100 + column] = stone;
        }
        let view = reader.finish(&Palette::empty(), &[]);
        assert_eq!((view.y, view.y + view.height - 1), (20 - DIG, 62));
    }

    #[test]
    fn darkens_the_water_of_chunks_without_light() {
        let layer = |y: i8, name: &str| KeptSection {
            y,
            block_states: KeptStates { palette: vec![name.into()], data: None },
            biomes: None,
            block_light: None,
            sky_light: None,
        };
        let read = |name: &str| {
            let chunk = KeptChunk { sections: vec![layer(0, name), layer(1, "minecraft:water"), layer(2, "minecraft:air")] };
            let view = read_box(Bounds::fit(0, 0, 0, 0, 47, 0), &[((0, 0), Some(region_with(0, 0, &chunk)))], false);
            [32, 31, 28, 16].map(|y| view.light[y] >> 4)
        };
        assert_eq!(read("minecraft:stone"), [15, 14, 11, 0]);
        assert_eq!(read("minecraft:netherrack"), [15; 4]);
    }

    #[test]
    fn trims_tall_boxes_to_the_top() {
        let mut reader = Reader::new(Bounds::fit(0, -64, 0, 0, 319, 0));
        let stone = reader.id("minecraft:stone");
        reader.cells[(70 + 64) as usize] = stone;
        let view = reader.finish(&Palette::empty(), &[]);
        assert_eq!(view.y + view.height - 1, 70);
        assert_eq!(view.y, 70 - 15);
    }

    #[test]
    fn names_every_palette_shape() {
        let compound = |key: &str| {
            fastnbt::Value::Compound(std::collections::HashMap::from([(key.to_string(), fastnbt::Value::String("minecraft:dirt".into()))]))
        };
        assert_eq!(entry_name(&fastnbt::Value::String("minecraft:stone".into())), "minecraft:stone");
        assert_eq!(entry_name(&compound("Name")), "minecraft:dirt");
        assert_eq!(entry_name(&compound("id")), "minecraft:dirt");
        assert_eq!(entry_name(&compound("")), "minecraft:dirt");
    }

    #[test]
    fn finds_region_folders() {
        assert_eq!(region_candidates("world", "minecraft:overworld")[0], "world/region");
        assert_eq!(region_candidates("world", "minecraft:the_nether")[2], "world_nether/DIM-1/region");
        assert_eq!(region_candidates("world", "minecraft:mines"), vec!["world/dimensions/minecraft/mines/region", "mines/region"]);
        assert!(region_candidates("world", "minecraft:../x").is_empty());
        assert_eq!(bare("dirt"), "minecraft:dirt");
    }
}
