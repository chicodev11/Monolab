use std::collections::{HashMap, HashSet};

use fastnbt::Value;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::chunkstats::{location, payload};
use super::nbt::{as_f64, as_i64, compound};
use crate::{instance_by_id, level_name_any, off_runtime};

const MOST: usize = 400;
const MOST_CHUNKS: i32 = 40;
pub(crate) const HIDDEN: &[&str] = &[
    "minecraft:marker",
    "minecraft:interaction",
    "minecraft:block_display",
    "minecraft:item_display",
    "minecraft:text_display",
    "minecraft:area_effect_cloud",
    "minecraft:painting",
    "minecraft:leash_knot",
    "minecraft:experience_orb",
    "minecraft:player",
    "create:super_glue",
    "create:seat",
];

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedThing {
    pub uuid: String,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub yaw: f64,
    pub size: f64,
    pub item: Option<String>,
    pub name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThingArea {
    pub world: String,
    pub x0: i32,
    pub z0: i32,
    pub x1: i32,
    pub z1: i32,
    #[serde(default)]
    pub past: String,
}

type Map = HashMap<String, Value>;

#[derive(Deserialize)]
struct EntityChunk {
    #[serde(rename = "Entities", default)]
    entities: Vec<Value>,
}

fn uuid_of(value: Option<&Value>) -> String {
    let Some(Value::IntArray(parts)) = value else { return String::new() };
    if parts.len() != 4 {
        return String::new();
    }
    let hex: String = parts.iter().map(|one| format!("{:08x}", *one as u32)).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

fn numbers(value: Option<&Value>) -> Vec<f64> {
    match value {
        Some(Value::List(items)) => items.iter().map(|one| as_f64(Some(one))).collect(),
        _ => Vec::new(),
    }
}

fn size_of(kind: &str, map: &Map) -> f64 {
    if matches!(kind, "minecraft:slime" | "minecraft:magma_cube") {
        return (as_i64(map.get("Size")) + 1).clamp(1, 16) as f64;
    }
    let baby = as_i64(map.get("Age")) < 0 || as_i64(map.get("IsBaby")) != 0 || as_i64(map.get("Small")) != 0;
    if baby && kind != "minecraft:item" {
        0.5
    } else {
        1.0
    }
}

fn read_one(value: &Value, out: &mut Vec<SavedThing>, depth: u8) {
    let Some(map) = compound(value) else { return };
    let Some(Value::String(kind)) = map.get("id") else { return };
    if let (Some(Value::List(riders)), true) = (map.get("Passengers"), depth < 8) {
        for one in riders {
            read_one(one, out, depth + 1);
        }
    }
    let kind = super::blockview::bare(kind);
    let spot = numbers(map.get("Pos"));
    if spot.len() < 3 || spot.iter().any(|one| !one.is_finite()) || HIDDEN.contains(&kind.as_str()) || as_i64(map.get("Invisible")) != 0 {
        return;
    }
    let item = map.get("Item").and_then(compound).and_then(|one| match one.get("id") {
        Some(Value::String(id)) => Some(super::blockview::bare(id)),
        _ => None,
    });
    out.push(SavedThing {
        uuid: uuid_of(map.get("UUID")),
        size: size_of(&kind, map),
        item: item.filter(|_| kind == "minecraft:item"),
        name: map.get("CustomName").map(super::nbt::text_of).filter(|one| !one.trim().is_empty()),
        yaw: numbers(map.get("Rotation")).first().copied().filter(|one| one.is_finite()).unwrap_or(0.0),
        x: spot[0],
        y: spot[1],
        z: spot[2],
        kind,
    });
}

impl ThingArea {
    pub(super) fn chunks(&self) -> (i32, i32, i32, i32) {
        let (x0, z0) = (self.x0.min(self.x1) >> 4, self.z0.min(self.z1) >> 4);
        let (x1, z1) = (self.x0.max(self.x1) >> 4, self.z0.max(self.z1) >> 4);
        (x0, z0, x1.min(x0.saturating_add(MOST_CHUNKS - 1)), z1.min(z0.saturating_add(MOST_CHUNKS - 1)))
    }

    pub(super) fn regions(&self) -> Vec<(i32, i32)> {
        let (x0, z0, x1, z1) = self.chunks();
        (z0 >> 5..=z1 >> 5).flat_map(|rz| (x0 >> 5..=x1 >> 5).map(move |rx| (rx, rz))).collect()
    }
}

pub fn read_region(bytes: &[u8], rx: i32, rz: i32, area: &ThingArea) -> Vec<SavedThing> {
    let (x0, z0, x1, z1) = area.chunks();
    let mut out = Vec::new();
    for cz in z0.max(rz * 32)..=z1.min(rz * 32 + 31) {
        for cx in x0.max(rx * 32)..=x1.min(rx * 32 + 31) {
            let index = (cx.rem_euclid(32) + cz.rem_euclid(32) * 32) as usize;
            let Some(raw) = location(bytes, index).and_then(|(offset, _)| payload(bytes, offset)) else { continue };
            let Ok(chunk) = fastnbt::from_bytes::<EntityChunk>(&raw) else { continue };
            for one in &chunk.entities {
                read_one(one, &mut out, 0);
            }
        }
    }
    out
}

pub fn nearest(mut found: Vec<SavedThing>, area: &ThingArea, most: usize) -> Vec<SavedThing> {
    let mut seen = HashSet::new();
    found.retain(|one| one.uuid.is_empty() || seen.insert(one.uuid.clone()));
    let (x, z) = ((f64::from(area.x0) + f64::from(area.x1)) / 2.0, (f64::from(area.z0) + f64::from(area.z1)) / 2.0);
    let far = |one: &SavedThing| (one.x - x).powi(2) + (one.z - z).powi(2);
    found.sort_by(|a, b| far(a).total_cmp(&far(b)));
    found.truncate(most);
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn saved_things(app: AppHandle, id: String, area: ThingArea) -> Result<Vec<SavedThing>, String> {
    let instance = instance_by_id(&app, &id)?;
    let level = level_name_any(&app, &instance).await;
    let folders: Vec<String> = super::blockview::region_candidates(&level, &area.world)
        .iter()
        .filter_map(|one| one.strip_suffix("/region").map(|start| format!("{start}/entities")))
        .collect();
    if folders.is_empty() {
        return Err("This world name can't be read.".into());
    }
    let (folder, stamps) = super::keep::regions(&app, &instance, &folders).await;
    let mut files = Vec::new();
    for (rx, rz) in area.regions() {
        let Some(stamp) = stamps.get(&(rx, rz)) else { continue };
        if let Some(bytes) = super::keep::region_file(&app, &instance, &folder, rx, rz, Some(*stamp)).await? {
            files.push((rx, rz, bytes));
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let found = files.iter().flat_map(|(rx, rz, bytes)| read_region(bytes, *rx, *rz, &area)).collect();
            nearest(found, &area, MOST)
        })
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn doubles(list: &[f64]) -> Value {
        Value::List(list.iter().map(|one| Value::Double(*one)).collect())
    }

    fn entity(id: &str, at: [f64; 3], more: Vec<(&str, Value)>) -> Value {
        let mut map: Map = more.into_iter().map(|(key, value)| (key.to_string(), value)).collect();
        map.insert("id".into(), Value::String(id.into()));
        map.insert("Pos".into(), doubles(&at));
        map.insert("Rotation".into(), Value::List(vec![Value::Float(90.0), Value::Float(0.0)]));
        Value::Compound(map)
    }

    fn uuid(last: i32) -> (&'static str, Value) {
        ("UUID", Value::IntArray(fastnbt::IntArray::new(vec![1, -1, 0x1234_5678, last])))
    }

    fn region(cx: usize, cz: usize, entities: Vec<Value>) -> Vec<u8> {
        let root = Value::Compound(HashMap::from([("Entities".to_string(), Value::List(entities))]));
        let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        packed.write_all(&fastnbt::to_bytes(&root).unwrap()).unwrap();
        let packed = packed.finish().unwrap();
        let mut out = vec![0u8; 8192];
        let at = (cx + cz * 32) * 4;
        out[at + 2] = 2;
        out[at + 3] = 1;
        out.extend(((packed.len() + 1) as u32).to_be_bytes());
        out.push(2);
        out.extend(packed);
        out.resize(12_288, 0);
        out
    }

    fn area() -> ThingArea {
        ThingArea { world: "minecraft:overworld".into(), x0: -32, z0: 0, x1: 31, z1: 31, past: String::new() }
    }

    #[test]
    fn reads_saved_entities_from_a_region_file() {
        let bytes = region(
            31,
            0,
            vec![
                entity(
                    "minecraft:cow",
                    [-3.5, 64.0, 2.0],
                    vec![uuid(5), ("Age", Value::Int(-200)), ("CustomName", Value::String("\"Bess\"".into()))],
                ),
                entity("minecraft:slime", [-4.0, 40.0, 2.0], vec![uuid(6), ("Size", Value::Int(3))]),
                entity(
                    "minecraft:item",
                    [-5.0, 64.0, 2.0],
                    vec![uuid(7), ("Item", Value::Compound(HashMap::from([("id".to_string(), Value::String("minecraft:dirt".into()))])))],
                ),
                entity("minecraft:marker", [-5.0, 64.0, 2.0], vec![uuid(8)]),
                entity(
                    "minecraft:oak_boat",
                    [-6.0, 63.0, 2.0],
                    vec![uuid(9), ("Passengers", Value::List(vec![entity("minecraft:pig", [-6.0, 63.5, 2.0], vec![uuid(10)])]))],
                ),
            ],
        );
        let found = read_region(&bytes, -1, 0, &area());
        assert_eq!(
            found.iter().map(|one| one.kind.as_str()).collect::<Vec<_>>(),
            ["minecraft:cow", "minecraft:slime", "minecraft:item", "minecraft:pig", "minecraft:oak_boat"]
        );
        assert_eq!(found[0].uuid, "00000001-ffff-ffff-1234-567800000005");
        assert_eq!(found[0].name.as_deref(), Some("Bess"));
        assert_eq!((found[0].size, found[0].yaw, found[0].x), (0.5, 90.0, -3.5));
        assert_eq!(found[1].size, 4.0);
        assert_eq!(found[2].item.as_deref(), Some("minecraft:dirt"));
        assert!(read_region(&bytes, 0, 0, &area()).is_empty());
        assert!(read_region(&[1, 2, 3], -1, 0, &area()).is_empty());
    }

    #[test]
    fn keeps_the_nearest_and_only_one_of_each() {
        let one = |uuid: &str, x: f64| SavedThing {
            uuid: uuid.into(),
            kind: "minecraft:pig".into(),
            x,
            y: 0.0,
            z: 15.5,
            yaw: 0.0,
            size: 1.0,
            item: None,
            name: None,
        };
        let found = nearest(vec![one("c", 20.0), one("a", 1.0), one("b", -4.0), one("a", 1.0)], &area(), 2);
        assert_eq!(found.iter().map(|one| one.uuid.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    }

    #[test]
    fn covers_the_regions_an_area_touches() {
        assert_eq!(area().regions(), [(-1, 0), (0, 0)]);
        let huge = ThingArea { world: String::new(), x0: 0, z0: 0, x1: i32::MAX, z1: i32::MAX, past: String::new() };
        assert_eq!(huge.regions().len(), 4);
    }
}
