use std::collections::HashMap;

use serde::Serialize;
use tauri::AppHandle;

use super::blockview::{bare, chunk_at, region_candidates};
use super::things::ThingArea;
use crate::{instance_by_id, level_name_any, off_runtime};

const MOST: usize = 20_000;
const MOST_NAMES: usize = 64;

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundBlocks {
    pub spots: Vec<[i32; 4]>,
    pub more: bool,
}

pub fn read_region(bytes: &[u8], rx: i32, rz: i32, area: &ThingArea, wanted: &HashMap<String, i32>) -> Vec<[i32; 4]> {
    let (x0, z0, x1, z1) = area.chunks();
    let mut out = Vec::new();
    for cz in z0.max(rz * 32)..=z1.min(rz * 32 + 31) {
        for cx in x0.max(rx * 32)..=x1.min(rx * 32 + 31) {
            let Some(chunk) = chunk_at(bytes, cx, cz) else { continue };
            for section in &chunk.sections {
                let picks: Vec<Option<i32>> = section.names().iter().map(|name| wanted.get(name).copied()).collect();
                if picks.iter().all(Option::is_none) {
                    continue;
                }
                for local in 0..4096usize {
                    let Some(Some(kind)) = picks.get(section.pick(local)) else { continue };
                    let at = local as i32;
                    out.push([cx * 16 + (at & 15), i32::from(section.y) * 16 + (at >> 8), cz * 16 + ((at >> 4) & 15), *kind]);
                }
            }
        }
    }
    out
}

pub fn nearest(mut spots: Vec<[i32; 4]>, area: &ThingArea, high: i32, most: usize) -> FoundBlocks {
    let more = spots.len() > most;
    if more {
        let (x, z) = (i64::from(area.x0) + i64::from(area.x1), i64::from(area.z0) + i64::from(area.z1));
        let far = |one: &[i32; 4]| {
            let (a, b, c) = (i64::from(one[0]) * 2 - x, (i64::from(one[1]) - i64::from(high)) * 2, i64::from(one[2]) * 2 - z);
            a * a + b * b + c * c
        };
        spots.select_nth_unstable_by_key(most, far);
        spots.truncate(most);
    }
    FoundBlocks { spots, more }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn find_blocks(app: AppHandle, id: String, area: ThingArea, high: i32, names: Vec<String>) -> Result<FoundBlocks, String> {
    let instance = instance_by_id(&app, &id)?;
    let level = level_name_any(&app, &instance).await;
    let folders = region_candidates(&level, &area.world);
    if folders.is_empty() {
        return Err("This world name can't be read.".into());
    }
    let wanted: HashMap<String, i32> = names.iter().take(MOST_NAMES).zip(0..).map(|(name, at)| (bare(name), at)).collect();
    let past = super::past::find(&app, &instance, &area.world, &area.past).await?;
    let (folder, stamps) = super::keep::regions(&app, &instance, &folders).await;
    let mut files = Vec::new();
    for (rx, rz) in area.regions() {
        if let Some(past) = &past {
            files.extend(past.region(&app, &instance, rx, rz).await?.map(|bytes| (rx, rz, bytes)));
            continue;
        }
        let Some(stamp) = stamps.get(&(rx, rz)) else { continue };
        if let Some(bytes) = super::keep::region_file(&app, &instance, &folder, rx, rz, Some(*stamp)).await? {
            files.push((rx, rz, bytes));
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let found = files.iter().flat_map(|(rx, rz, bytes)| read_region(bytes, *rx, *rz, &area, &wanted)).collect();
            nearest(found, &area, high, MOST)
        })
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use fastnbt::{LongArray, Value};
    use std::io::Write;

    fn area(x0: i32, z0: i32, x1: i32, z1: i32) -> ThingArea {
        ThingArea { world: "minecraft:overworld".into(), x0, z0, x1, z1, past: String::new() }
    }

    fn map(rows: Vec<(&str, Value)>) -> Value {
        Value::Compound(rows.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    fn region(cx: usize, cz: usize) -> Vec<u8> {
        let mut data = vec![0i64; 256];
        data[(2 * 256 + 3 * 16 + 5) / 16] |= 1 << (5 * 4);
        let palette = Value::List(vec![
            map(vec![("Name", Value::String("minecraft:stone".into()))]),
            map(vec![("Name", Value::String("minecraft:diamond_ore".into()))]),
        ]);
        let states = map(vec![("palette", palette), ("data", Value::LongArray(LongArray::new(data)))]);
        let section = map(vec![("Y", Value::Byte(-4)), ("block_states", states)]);
        let raw = fastnbt::to_bytes(&map(vec![("sections", Value::List(vec![section]))])).unwrap();
        let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        packed.write_all(&raw).unwrap();
        let body = packed.finish().unwrap();
        let mut out = vec![0u8; 8192];
        let at = (cx + cz * 32) * 4;
        out[at..at + 4].copy_from_slice(&[0, 0, 2, 1]);
        out.extend(((body.len() + 1) as u32).to_be_bytes());
        out.push(2);
        out.extend(body);
        out.resize(8192 + 4096, 0);
        out
    }

    #[test]
    fn finds_a_wanted_block_at_its_place() {
        let wanted = HashMap::from([("minecraft:diamond_ore".to_string(), 3)]);
        let bytes = region(1, 2);
        assert_eq!(read_region(&bytes, 0, 0, &area(0, 0, 63, 63), &wanted), vec![[21, -62, 35, 3]]);
        assert!(read_region(&bytes, 0, 0, &area(64, 64, 127, 127), &wanted).is_empty());
        assert!(read_region(&bytes, 0, 0, &area(0, 0, 63, 63), &HashMap::new()).is_empty());
    }

    #[test]
    fn keeps_the_nearest_when_there_are_too_many() {
        let spots = vec![[100, 0, 0, 0], [1, 5, 1, 0], [0, 200, 0, 0], [3, 0, 3, 1]];
        let found = nearest(spots, &area(-10, -10, 10, 10), 0, 2);
        assert!(found.more);
        let mut kept = found.spots;
        kept.sort_unstable();
        assert_eq!(kept, vec![[1, 5, 1, 0], [3, 0, 3, 1]]);
    }
}
