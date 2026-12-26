use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

const SIDE: usize = 18;
const MOST_TOPS: usize = 4;
const MOST_MADE: usize = 6;
const MADE: [&str; 46] = [
    "planks",
    "bricks",
    "glass",
    "door",
    "trapdoor",
    "torch",
    "lantern",
    "stairs",
    "slab",
    "fence",
    "gate",
    "wool",
    "carpet",
    "concrete",
    "bed",
    "chest",
    "barrel",
    "furnace",
    "smoker",
    "crafting",
    "anvil",
    "ladder",
    "rail",
    "redstone",
    "repeater",
    "comparator",
    "piston",
    "hopper",
    "dispenser",
    "dropper",
    "observer",
    "bookshelf",
    "sign",
    "banner",
    "beacon",
    "terracotta",
    "polished",
    "cut",
    "farmland",
    "table",
    "casing",
    "machine",
    "shaft",
    "cogwheel",
    "pipe",
    "cable",
];
const STORES: [&str; 5] = ["chest", "barrel", "shulker", "vault", "crate"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Digest {
    pub low: i32,
    pub high: i32,
    pub mean: i32,
    pub water: u32,
    pub tops: Vec<(String, u32)>,
    pub made: Vec<(String, u32)>,
    pub stores: u32,
}

fn plain(name: &str) -> &str {
    name.split('[').next().unwrap_or(name)
}

fn has(name: &str, words: &[&str]) -> bool {
    let base = name.split_once(':').map_or(name, |one| one.1);
    base.split(['_', '/']).any(|one| words.contains(&one))
}

fn most(counts: HashMap<&str, u32>, few: usize) -> Vec<(String, u32)> {
    let mut list: Vec<(String, u32)> = counts.into_iter().map(|(name, count)| (name.to_string(), count)).collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    list.truncate(few);
    list
}

pub fn digest(y: i32, height: usize, names: &[String], cells: &[u16]) -> Digest {
    let layer = SIDE * SIDE;
    let kinds: Vec<(bool, bool)> = names.iter().map(|one| (has(plain(one), &MADE), has(plain(one), &STORES))).collect();
    let mut out = Digest { low: i32::MAX, high: i32::MIN, ..Digest::default() };
    let mut tops: HashMap<&str, u32> = HashMap::new();
    let mut made: HashMap<&str, u32> = HashMap::new();
    let (mut sum, mut count) = (0i64, 0i64);
    for z in 1..SIDE - 1 {
        for x in 1..SIDE - 1 {
            let column = z * SIDE + x;
            for level in 0..height {
                let id = cells.get(level * layer + column).copied().unwrap_or(0) as usize;
                let Some((built, store)) = kinds.get(id).filter(|_| id != 0) else { continue };
                if *built {
                    *made.entry(plain(&names[id])).or_default() += 1;
                }
                out.stores += u32::from(*store);
            }
            let top = (0..height).rev().find_map(|level| {
                let id = cells.get(level * layer + column).copied().filter(|one| *one != 0)? as usize;
                Some((level, plain(names.get(id)?)))
            });
            let Some((level, name)) = top else { continue };
            let level = y + level as i32;
            out.low = out.low.min(level);
            out.high = out.high.max(level);
            sum += i64::from(level);
            count += 1;
            out.water += u32::from(name.ends_with(":water"));
            *tops.entry(name).or_default() += 1;
        }
    }
    if count == 0 {
        return Digest::default();
    }
    out.mean = (sum / count) as i32;
    out.water = out.water * 100 / 256;
    out.tops = most(tops, MOST_TOPS);
    out.made = most(made, MOST_MADE);
    out
}

fn list(rows: &[(String, u32)]) -> String {
    let rows: Vec<String> =
        rows.iter().map(|(name, count)| format!("{} {count}", name.strip_prefix("minecraft:").unwrap_or(name))).collect();
    rows.join(", ")
}

pub fn overview(found: &BTreeMap<(i32, i32), Digest>, step: i32) -> String {
    let step = step.max(1);
    let mut areas: BTreeMap<(i32, i32), Vec<&Digest>> = BTreeMap::new();
    for (spot, one) in found.iter().filter(|(_, one)| !one.tops.is_empty()) {
        areas.entry((spot.1.div_euclid(step), spot.0.div_euclid(step))).or_default().push(one);
    }
    let mut out = Vec::new();
    for ((z, x), list_of) in &areas {
        let mut tops: HashMap<&str, u32> = HashMap::new();
        for (name, count) in list_of.iter().flat_map(|one| &one.tops) {
            *tops.entry(name).or_default() += count;
        }
        let low = list_of.iter().map(|one| one.low).min().unwrap_or(0);
        let high = list_of.iter().map(|one| one.high).max().unwrap_or(0);
        let mean = list_of.iter().map(|one| one.mean).sum::<i32>() / list_of.len() as i32;
        let water = list_of.iter().map(|one| one.water).sum::<u32>() / list_of.len() as u32;
        out.push(format!(
            "x {}..{}, z {}..{}: ground y {low}..{high} (average {mean}), water {water}%, surface: {}",
            x * step * 16,
            (x + 1) * step * 16 - 1,
            z * step * 16,
            (z + 1) * step * 16 - 1,
            list(&most(tops, MOST_TOPS)),
        ));
    }
    let mut built: Vec<(&(i32, i32), &Digest, u32)> =
        found.iter().map(|(spot, one)| (spot, one, one.made.iter().map(|row| row.1).sum())).collect();
    built.retain(|one| one.2 >= 12 || one.1.stores > 0);
    built.sort_by_key(|one| std::cmp::Reverse(one.2));
    out.push(String::new());
    if built.is_empty() {
        out.push("No chunk here holds many crafted blocks.".to_string());
        return out.join("\n");
    }
    out.push("Chunks with crafted blocks (player builds or generated structures), most first:".to_string());
    for (spot, one, _) in built.iter().take(60) {
        let stores = if one.stores > 0 { format!("; {} chests or barrels", one.stores) } else { String::new() };
        out.push(format!("x {}..{}, z {}..{}: {}{stores}", spot.0 * 16, spot.0 * 16 + 15, spot.1 * 16, spot.1 * 16 + 15, list(&one.made)));
    }
    if built.len() > 60 {
        out.push(format!("and {} more chunks", built.len() - 60));
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_what_stands_in_a_chunk() {
        let names: Vec<String> =
            ["minecraft:air", "minecraft:grass_block[snowy=false]", "minecraft:oak_planks", "minecraft:chest[facing=north]"]
                .map(String::from)
                .to_vec();
        let layer = SIDE * SIDE;
        let mut cells = vec![0u16; layer * 3];
        cells[..layer].fill(1);
        for at in 0..16 {
            cells[layer + SIDE + 1 + at] = 2;
        }
        cells[layer * 2 + SIDE * 2 + 2] = 3;
        let found = digest(60, 3, &names, &cells);
        assert_eq!((found.low, found.high, found.mean, found.water, found.stores), (60, 62, 60, 0, 1));
        assert_eq!(found.tops[0], ("minecraft:grass_block".to_string(), 239));
        assert_eq!(found.made, [("minecraft:oak_planks".to_string(), 16), ("minecraft:chest".to_string(), 1)]);
        let text = overview(&BTreeMap::from([((-1, 2), found), ((0, 0), Digest::default())]), 4);
        assert!(text.contains("x -64..-1, z 0..63: ground y 60..62 (average 60), water 0%, surface: grass_block 239"));
        assert!(text.contains("x -16..-1, z 32..47: oak_planks 16, chest 1; 1 chests or barrels"));
    }

    #[test]
    fn an_empty_chunk_says_nothing() {
        assert_eq!(digest(0, 1, &["minecraft:air".to_string()], &[0; SIDE * SIDE]), Digest::default());
        assert!(overview(&BTreeMap::new(), 4).contains("No chunk here"));
    }
}
