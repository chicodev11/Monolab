use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::block_log::BlockChange;

pub const MOST_DAYS: usize = 14;
pub const MOST_ROWS: usize = 100_000;
const MOST_FINDS: usize = 200;
const SAME_VEIN: u32 = 5;
const SAME_VEIN_MS: u64 = 120_000;
const TUNNEL: u32 = 8;
const ENOUGH: usize = 4;
const HIGH: u32 = 40;
const WATCH: u32 = 80;

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OreFind {
    pub at: u64,
    pub world: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub ore: String,
    pub blocks: u32,
    pub dug: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MiningLevel {
    High,
    Watch,
    Usual,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Miner {
    pub player: String,
    pub uuid: String,
    pub stone: u32,
    pub veins: u32,
    pub typical: Option<u32>,
    pub level: MiningLevel,
    pub finds: Vec<OreFind>,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MiningReport {
    pub days: Vec<String>,
    pub miners: Vec<Miner>,
    pub more: bool,
}

fn plain(state: &str) -> &str {
    let id = state.split('[').next().unwrap_or_default();
    id.strip_prefix("minecraft:").unwrap_or(id)
}

fn rare(state: &str) -> Option<&'static str> {
    match plain(state) {
        "diamond_ore" | "deepslate_diamond_ore" => Some("diamond"),
        "emerald_ore" | "deepslate_emerald_ore" => Some("emerald"),
        "ancient_debris" => Some("debris"),
        _ => None,
    }
}

fn dug(state: &str) -> bool {
    let id = plain(state);
    id.ends_with("_ore")
        || matches!(
            id,
            "stone"
                | "deepslate"
                | "tuff"
                | "granite"
                | "diorite"
                | "andesite"
                | "calcite"
                | "dripstone_block"
                | "gravel"
                | "netherrack"
                | "blackstone"
                | "basalt"
                | "magma_block"
        )
}

#[derive(Default)]
struct Digger {
    uuid: String,
    stone: u32,
    since: u32,
    finds: Vec<OreFind>,
    last: Option<(u64, String, [i32; 3])>,
}

fn typical(finds: &[OreFind]) -> (Option<u32>, usize) {
    let mut tunnels: Vec<u32> = finds.iter().map(|one| one.dug).filter(|dug| *dug >= TUNNEL).collect();
    tunnels.sort_unstable();
    (tunnels.get(tunnels.len() / 2).copied(), tunnels.len())
}

pub fn miners(mut changes: Vec<BlockChange>) -> Vec<Miner> {
    changes.sort_by_key(|one| one.at);
    let mut placed: HashSet<(String, i32, i32, i32)> = HashSet::new();
    let mut all: HashMap<String, Digger> = HashMap::new();
    for one in changes {
        if one.action == "place" {
            if rare(&one.to).is_some() {
                placed.insert((one.world, one.x, one.y, one.z));
            }
            continue;
        }
        if one.action != "break" || one.player.is_empty() || one.player.starts_with('#') {
            continue;
        }
        let digger = all.entry(one.player.clone()).or_default();
        digger.uuid.clone_from(&one.uuid);
        let Some(ore) = rare(&one.from) else {
            if dug(&one.from) {
                digger.stone += 1;
                digger.since += 1;
            }
            continue;
        };
        if placed.remove(&(one.world.clone(), one.x, one.y, one.z)) {
            continue;
        }
        let spot = [one.x, one.y, one.z];
        let same = digger.last.as_ref().is_some_and(|(at, world, was)| {
            *world == one.world
                && one.at.saturating_sub(*at) <= SAME_VEIN_MS
                && was.iter().zip(spot).all(|(a, b)| a.abs_diff(b) <= SAME_VEIN)
        });
        digger.last = Some((one.at, one.world.clone(), spot));
        match digger.finds.last_mut().filter(|_| same) {
            Some(vein) => vein.blocks += 1,
            None => digger.finds.push(OreFind {
                at: one.at,
                world: one.world,
                x: one.x,
                y: one.y,
                z: one.z,
                ore: ore.to_string(),
                blocks: 1,
                dug: digger.since,
            }),
        }
        digger.since = 0;
    }
    let mut out: Vec<Miner> = all
        .into_iter()
        .filter(|(_, one)| !one.finds.is_empty())
        .map(|(player, mut one)| {
            let (typical, tunnels) = typical(&one.finds);
            let level = match typical {
                Some(blocks) if tunnels >= ENOUGH && blocks <= HIGH => MiningLevel::High,
                Some(blocks) if tunnels >= ENOUGH && blocks <= WATCH => MiningLevel::Watch,
                _ => MiningLevel::Usual,
            };
            let veins = one.finds.len() as u32;
            one.finds.reverse();
            one.finds.truncate(MOST_FINDS);
            Miner { player, uuid: one.uuid, stone: one.stone, veins, typical, level, finds: one.finds }
        })
        .collect();
    out.sort_by(|a, b| a.level.cmp(&b.level).then(b.veins.cmp(&a.veins)).then(a.player.cmp(&b.player)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(at: u64, player: &str, x: i32, action: &str, from: &str, to: &str) -> BlockChange {
        BlockChange {
            at,
            player: player.into(),
            uuid: String::new(),
            world: "minecraft:overworld".into(),
            x,
            y: -58,
            z: 0,
            action: action.into(),
            from: format!("minecraft:{from}"),
            to: format!("minecraft:{to}"),
        }
    }

    fn tunnels(player: &str, every: i32, veins: i32) -> Vec<BlockChange> {
        let mut out = Vec::new();
        let mut at = 0;
        for vein in 0..veins {
            for step in 0..every {
                at += 500;
                out.push(change(at, player, vein * 1000 + step, "break", "deepslate", "air"));
            }
            for side in 0..2 {
                at += 500;
                out.push(change(at, player, vein * 1000 + every + side, "break", "deepslate_diamond_ore", "air"));
            }
        }
        out
    }

    #[test]
    fn tells_straight_digging_from_usual_mining() {
        let mut all = tunnels("Alex", 20, 5);
        all.extend(tunnels("Steve", 300, 5));
        all.extend(tunnels("Kai", 60, 5));
        let found = miners(all);
        let seen: Vec<_> = found.iter().map(|one| (one.player.as_str(), one.level, one.veins, one.typical)).collect();
        assert_eq!(
            seen,
            [
                ("Alex", MiningLevel::High, 5, Some(20)),
                ("Kai", MiningLevel::Watch, 5, Some(60)),
                ("Steve", MiningLevel::Usual, 5, Some(300)),
            ]
        );
        assert_eq!((found[0].finds[0].blocks, found[0].stone), (2, 100));
    }

    #[test]
    fn does_not_blame_caves_or_few_finds() {
        let cave = miners(tunnels("Alex", 2, 12));
        assert_eq!((cave[0].level, cave[0].typical), (MiningLevel::Usual, None));
        assert_eq!(miners(tunnels("Alex", 20, 3))[0].level, MiningLevel::Usual);
    }

    #[test]
    fn skips_ores_a_player_put_there() {
        let all = vec![
            change(1, "Alex", 5, "place", "air", "diamond_ore"),
            change(2, "Steve", 5, "break", "diamond_ore", "air"),
            change(3, "#tnt", 6, "break", "diamond_ore", "air"),
        ];
        assert!(miners(all).is_empty());
    }
}
