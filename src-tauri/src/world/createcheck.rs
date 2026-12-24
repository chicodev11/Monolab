use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use fastnbt::Value;

use super::nbt::{as_f64, as_i64, compound};
use super::structure::{number, Map, Structure};

type Spot = [i32; 3];

const DIRS: [Spot; 6] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const AXES: [&str; 3] = ["x", "y", "z"];
const MOST_LINES: usize = 40;
const MOST_SPOTS: usize = 6;
const PUMP_RANGE: usize = 16;
const MEDIUM: f64 = 30.0;
const MOST_LEVEL: i64 = 18;
const BLOCKS_PER_LEVEL: i64 = 4;
const GAP: i32 = 3;
const TOLD_FULL: f64 = 0.9;

const SOURCES: [&str; 6] = ["hand_crank", "water_wheel", "large_water_wheel", "windmill_bearing", "creative_motor", "powered_shaft"];
const RELAYS: [&str; 17] = [
    "shaft",
    "powered_shaft",
    "cogwheel",
    "large_cogwheel",
    "gearbox",
    "clutch",
    "gearshift",
    "sequenced_gearshift",
    "encased_chain_drive",
    "adjustable_chain_gearshift",
    "flywheel",
    "speedometer",
    "stressometer",
    "rotation_speed_controller",
    "gantry_shaft",
    "metal_girder_encased_shaft",
    "chain_conveyor",
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Cog {
    None,
    Small,
    Large,
}

#[derive(Clone, Copy, Debug)]
struct Turner {
    axis: usize,
    shafts: [bool; 6],
    cog: Cog,
}

struct Block<'a> {
    path: &'a str,
    props: HashMap<&'a str, &'a str>,
}

impl<'a> Block<'a> {
    fn of(state: &'a str) -> Option<Block<'a>> {
        let (name, inner) = state.split_once('[').map_or((state, ""), |(name, rest)| (name, rest.trim_end_matches(']')));
        let (space, path) = name.split_once(':')?;
        (space != "minecraft").then(|| Block { path, props: inner.split(',').filter_map(|one| one.split_once('=')).collect() })
    }

    fn get(&self, key: &str, usual: &'a str) -> &'a str {
        self.props.get(key).copied().unwrap_or(usual)
    }

    fn axis(&self, usual: &'a str) -> usize {
        AXES.iter().position(|one| *one == self.get("axis", usual)).unwrap_or(1)
    }

    fn facing(&self) -> usize {
        dir_named(self.get("facing", "north"))
    }
}

struct Node<'a> {
    at: Spot,
    block: Block<'a>,
    turn: Option<Turner>,
    data: &'a Map,
    speed: f64,
    net: Option<i64>,
}

struct Edge {
    to: usize,
    ratio: Option<f64>,
}

struct Shown {
    problems: Vec<String>,
    notes: Vec<String>,
}

fn dir_named(name: &str) -> usize {
    match name {
        "east" => 0,
        "west" => 1,
        "up" => 2,
        "down" => 3,
        "south" => 4,
        _ => 5,
    }
}

fn clockwise(dir: usize) -> usize {
    match dir {
        5 => 0,
        0 => 4,
        4 => 1,
        _ => 5,
    }
}

fn step(at: Spot, dir: usize, far: i32) -> Spot {
    [0, 1, 2].map(|axis| at[axis] + DIRS[dir][axis] * far)
}

fn between(from: Spot, to: Spot) -> Spot {
    [0, 1, 2].map(|axis| to[axis] - from[axis])
}

fn place(at: Spot) -> String {
    format!("{} {} {}", at[0], at[1], at[2])
}

fn places(spots: &[Spot]) -> String {
    let shown: Vec<String> = spots.iter().take(MOST_SPOTS).map(|at| place(*at)).collect();
    let more = if spots.len() > MOST_SPOTS { format!(" and {} more", spots.len() - MOST_SPOTS) } else { String::new() };
    format!("{}{more}", shown.join("; "))
}

fn spot_in(value: Option<&Value>) -> Option<Spot> {
    match value? {
        Value::IntArray(list) => <[i32; 3]>::try_from(&list[..]).ok(),
        Value::List(list) if list.len() == 3 => Some([0, 1, 2].map(|at| as_i64(list.get(at)) as i32)),
        Value::Compound(map) => {
            let get = |upper: &str, lower: &str| as_i64(map.get(upper).or_else(|| map.get(lower))) as i32;
            Some([get("X", "x"), get("Y", "y"), get("Z", "z")])
        }
        _ => None,
    }
}

fn turning_axis(block: &Block) -> usize {
    let first = block.get("axis_along_first", "true") == "true";
    match (block.facing() / 2, first) {
        (0, true) | (2, false) => 1,
        (0, false) | (1, false) => 2,
        _ => 0,
    }
}

fn turner(block: &Block) -> Option<Turner> {
    let both = |axis: usize| [0, 1, 2, 3, 4, 5].map(|dir| dir / 2 == axis);
    let one = |dir: usize| [0, 1, 2, 3, 4, 5].map(|at| at == dir);
    let none = [false; 6];
    let make = |axis: usize, shafts: [bool; 6], cog: Cog| Some(Turner { axis, shafts, cog });
    let path = block.path;
    let facing = block.facing();
    let back = facing ^ 1;
    if path == "cogwheel" || path == "large_cogwheel" {
        let axis = block.axis("y");
        return make(axis, both(axis), if path == "cogwheel" { Cog::Small } else { Cog::Large });
    }
    if path.ends_with("_encased_cogwheel") || path.ends_with("_encased_large_cogwheel") {
        let axis = block.axis("y");
        let mut shafts = none;
        shafts[axis * 2] = block.get("top_shaft", "false") == "true";
        shafts[axis * 2 + 1] = block.get("bottom_shaft", "false") == "true";
        return make(axis, shafts, if path.ends_with("_large_cogwheel") { Cog::Large } else { Cog::Small });
    }
    if path == "metal_girder_encased_shaft" {
        return make(block.axis("x"), both(block.axis("x")), Cog::None);
    }
    if path.ends_with("_encased_shaft") {
        return make(block.axis("y"), both(block.axis("y")), Cog::None);
    }
    if path.ends_with("_valve_handle") {
        return make(facing / 2, one(back), Cog::None);
    }
    match path {
        "shaft"
        | "powered_shaft"
        | "flywheel"
        | "crushing_wheel"
        | "large_water_wheel"
        | "encased_chain_drive"
        | "adjustable_chain_gearshift"
        | "clutch"
        | "gearshift" => make(block.axis("y"), both(block.axis("y")), Cog::None),
        "rotation_speed_controller" | "rope_pulley" => make(block.axis("x"), both(block.axis("x")), Cog::None),
        "gearbox" => {
            let axis = block.axis("y");
            make(axis, both(axis).map(|along| !along), Cog::None)
        }
        "sequenced_gearshift" => {
            let axis = if block.get("vertical", "true") == "true" { 1 } else { block.axis("x") };
            make(axis, both(axis), Cog::None)
        }
        "mechanical_bearing"
        | "windmill_bearing"
        | "clockwork_bearing"
        | "hand_crank"
        | "mechanical_drill"
        | "encased_fan"
        | "cuckoo_clock"
        | "mysterious_cuckoo_clock" => make(facing / 2, one(back), Cog::None),
        "deployer" | "mechanical_piston" | "sticky_mechanical_piston" | "speedometer" | "stressometer" | "gantry_carriage" => {
            make(turning_axis(block), both(turning_axis(block)), Cog::None)
        }
        "mechanical_saw" if facing / 2 == 1 => make(turning_axis(block), both(turning_axis(block)), Cog::None),
        "mechanical_saw" => make(facing / 2, one(back), Cog::None),
        "gantry_shaft" | "water_wheel" | "mechanical_press" => make(facing / 2, both(facing / 2), Cog::None),
        "creative_motor" => make(facing / 2, one(facing), Cog::None),
        "copper_backtank" | "netherite_backtank" => make(1, one(2), Cog::None),
        "hose_pulley" => make(clockwise(facing) / 2, one(clockwise(facing)), Cog::None),
        "elevator_pulley" | "weighted_ejector" => make(clockwise(facing) / 2, both(clockwise(facing) / 2), Cog::None),
        "belt" => {
            let axis = if block.get("slope", "horizontal") == "sideways" { 1 } else { clockwise(facing) / 2 };
            make(axis, if block.get("part", "start") == "middle" { none } else { both(axis) }, Cog::None)
        }
        "chain_conveyor" => make(1, both(1), Cog::None),
        "mechanical_crafter" | "display_board" | "mechanical_pump" => make(facing / 2, none, Cog::Small),
        "millstone" => make(1, one(3), Cog::Small),
        "turntable" => make(1, one(3), Cog::None),
        "mechanical_mixer" | "mechanical_arm" => make(1, none, Cog::Small),
        _ => None,
    }
}

fn is_chain(path: &str) -> bool {
    matches!(path, "encased_chain_drive" | "adjustable_chain_gearshift")
}

fn chain_axis(block: &Block) -> usize {
    match (block.axis("y"), block.get("axis_along_first", "true") == "true") {
        (0, true) | (2, false) => 1,
        (_, true) => 0,
        (_, false) => 2,
    }
}

fn face_factor(node: &Node, axis: usize, dir: usize) -> Option<f64> {
    let way = if dir.is_multiple_of(2) { 1.0 } else { -1.0 };
    match node.block.path {
        "sequenced_gearshift" => None,
        "gearshift" if node.block.get("powered", "false") == "true" => Some(way),
        "gearbox" => {
            let first = (0..3).find(|one| *one != axis).unwrap_or_default();
            Some(if dir / 2 == first { way } else { -way })
        }
        _ => Some(1.0),
    }
}

fn cut_off(node: &Node) -> bool {
    node.block.path == "clutch" && node.block.get("powered", "false") == "true"
}

fn joined_shafts(from: &Node, to: &Node, dir: usize) -> bool {
    from.turn.is_some_and(|one| one.shafts[dir]) && to.turn.is_some_and(|one| one.shafts[dir ^ 1])
}

fn link(from: &Node, to: &Node) -> Option<Option<f64>> {
    let gap = between(from.at, to.at);
    let dir = DIRS.iter().position(|one| *one == gap);
    let (Some(a), Some(b)) = (from.turn, to.turn) else {
        let dir = dir?;
        let known = from.turn.or(to.turn);
        let toward = if from.turn.is_some() { dir } else { dir ^ 1 };
        return known.is_none_or(|one| one.shafts[toward]).then_some(None);
    };
    if let Some(dir) = dir {
        if joined_shafts(from, to, dir) {
            if cut_off(from) || cut_off(to) {
                return None;
            }
            return Some(face_factor(from, a.axis, dir).zip(face_factor(to, b.axis, dir ^ 1)).map(|(from, to)| from / to));
        }
        if is_chain(from.block.path) && is_chain(to.block.path) {
            let along = chain_axis(&from.block);
            let part = from.block.get("part", "none");
            let toward = if dir.is_multiple_of(2) { "start" } else { "end" };
            let plain = from.block.path == to.block.path && from.block.path == "encased_chain_drive";
            return (along == dir / 2 && along == chain_axis(&to.block) && (part == "middle" || part == toward))
                .then_some(plain.then_some(1.0));
        }
        if a.cog == Cog::Small && b.cog == Cog::Small {
            return (a.axis == b.axis && dir / 2 != a.axis).then_some(Some(-1.0));
        }
        let controls = |cog: &Node, under: &Node, down: usize| {
            under.block.path == "rotation_speed_controller"
                && down == 3
                && cog.turn.is_some_and(|one| one.cog == Cog::Large && one.axis != 1 && Some(one.axis) != under.turn.map(|two| two.axis))
        };
        return (controls(from, to, dir) || controls(to, from, dir ^ 1)).then_some(None);
    }
    let size: i32 = gap.iter().map(|one| one * one).sum();
    if size != 2 || gap.iter().any(|one| one.abs() > 1) {
        return None;
    }
    let flat = (0..3).find(|axis| gap[*axis] == 0)?;
    match (a.cog, b.cog) {
        (Cog::Large, Cog::Small) if a.axis == b.axis && a.axis == flat => Some(Some(-2.0)),
        (Cog::Small, Cog::Large) if a.axis == b.axis && a.axis == flat => Some(Some(-0.5)),
        (Cog::Large, Cog::Large) if a.axis != b.axis && a.axis != flat && b.axis != flat => {
            Some(Some(if (gap[a.axis] > 0) == (gap[b.axis] > 0) { 1.0 } else { -1.0 }))
        }
        _ => None,
    }
}

fn nodes_of(build: &Structure) -> Vec<Node<'_>> {
    let mut out = Vec::new();
    for one in &build.holders {
        let Some(block) = build.state(one.at).and_then(Block::of).filter(|one| one.path != "crushing_wheel_controller") else { continue };
        let turn = turner(&block);
        if turn.is_none() && !one.data.contains_key("Speed") {
            continue;
        }
        let net = one.data.get("Network").and_then(compound).map(|net| as_i64(net.get("Id")));
        out.push(Node { at: one.at, block, turn, data: &one.data, speed: as_f64(one.data.get("Speed")), net });
    }
    out.sort_by_key(|one| (one.at[1], one.at[2], one.at[0]));
    out
}

fn edges_of(nodes: &[Node], seats: &HashMap<Spot, usize>) -> Vec<Vec<Edge>> {
    let mut out: Vec<Vec<Edge>> = nodes.iter().map(|_| Vec::new()).collect();
    let mut known: BTreeSet<(usize, usize)> = BTreeSet::new();
    let mut join = |a: usize, b: usize, ratio: Option<f64>| {
        if a != b && known.insert((a.min(b), a.max(b))) {
            out[a].push(Edge { to: b, ratio });
            out[b].push(Edge { to: a, ratio: ratio.map(|one| 1.0 / one) });
        }
    };
    let mut belts: HashMap<Spot, usize> = HashMap::new();
    for (at, node) in nodes.iter().enumerate() {
        for x in -1..=1 {
            for y in -1..=1 {
                for z in -1..=1 {
                    let Some(other) = seats.get(&[node.at[0] + x, node.at[1] + y, node.at[2] + z]).filter(|other| **other > at) else {
                        continue;
                    };
                    if let Some(ratio) = link(node, &nodes[*other]) {
                        join(at, *other, ratio);
                    }
                }
            }
        }
        if node.block.path == "belt" {
            let first = *belts.entry(spot_in(node.data.get("Controller")).unwrap_or(node.at)).or_insert(at);
            join(first, at, Some(1.0));
        }
        if let Some(Value::List(all)) = node.data.get("Connections") {
            for gap in all.iter().filter_map(|one| spot_in(Some(one))) {
                if let Some(other) = seats.get(&[0, 1, 2].map(|axis| node.at[axis] + gap[axis])) {
                    join(at, *other, Some(1.0));
                }
            }
        }
        if let Some(source) = spot_in(node.data.get("Source")).and_then(|source| seats.get(&source)) {
            if !cut_off(node) && !cut_off(&nodes[*source]) {
                join(at, *source, None);
            }
        }
    }
    out
}

fn groups(nodes: usize, edges: &[Vec<Edge>], takes: &dyn Fn(usize) -> bool) -> Vec<Vec<usize>> {
    let mut seen = vec![false; nodes];
    let mut out = Vec::new();
    for start in 0..nodes {
        if seen[start] || !takes(start) {
            continue;
        }
        seen[start] = true;
        let mut group = vec![start];
        let mut at = 0;
        while at < group.len() {
            for edge in &edges[group[at]] {
                if !seen[edge.to] && takes(edge.to) {
                    seen[edge.to] = true;
                    group.push(edge.to);
                }
            }
            at += 1;
        }
        out.push(group);
    }
    out
}

fn counted(names: impl Iterator<Item = String>) -> String {
    let mut all: BTreeMap<String, usize> = BTreeMap::new();
    for name in names {
        *all.entry(name).or_default() += 1;
    }
    let mut rows: Vec<(String, usize)> = all.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    rows.iter()
        .take(8)
        .map(|(name, count)| if *count == 1 { name.clone() } else { format!("{name} x{count}") })
        .collect::<Vec<_>>()
        .join(", ")
}

fn is_relay(path: &str) -> bool {
    RELAYS.contains(&path)
        || path.ends_with("_encased_shaft")
        || path.ends_with("_encased_cogwheel")
        || path.ends_with("_encased_large_cogwheel")
}

fn is_source(path: &str) -> bool {
    SOURCES.contains(&path) || path.ends_with("_valve_handle")
}

fn stress(nodes: &[Node], out: &mut Shown) -> BTreeSet<i64> {
    let mut nets: BTreeMap<i64, Vec<&Node>> = BTreeMap::new();
    for node in nodes {
        if let Some(net) = node.net {
            nets.entry(net).or_default().push(node);
        }
    }
    let mut stuck = BTreeSet::new();
    for (id, all) in nets {
        let read = |node: &Node, key: &str| as_f64(node.data.get("Network").and_then(compound).and_then(|net| net.get(key)));
        let most = |key: &str| all.iter().map(|node| read(node, key)).fold(0.0, f64::max);
        let (used, given, size) = (most("Stress"), most("Capacity"), most("Size") as usize);
        let mut uses: BTreeMap<&str, (usize, f64)> = BTreeMap::new();
        let mut gives: BTreeMap<&str, (usize, f64)> = BTreeMap::new();
        for node in &all {
            for (key, rows) in [("AddedStress", &mut uses), ("AddedCapacity", &mut gives)] {
                let value = read(node, key) * node.speed.abs();
                if value > 0.0 {
                    let row = rows.entry(node.block.path).or_default();
                    row.0 += 1;
                    row.1 += value;
                }
            }
        }
        let list = |rows: BTreeMap<&str, (usize, f64)>| {
            let mut rows: Vec<_> = rows.into_iter().collect();
            rows.sort_by(|a, b| b.1 .1.total_cmp(&a.1 .1));
            let said: Vec<String> =
                rows.iter().take(6).map(|(name, (count, sum))| format!("{name} x{count} = {} SU", number(*sum))).collect();
            if said.is_empty() {
                "none in this area".to_string()
            } else {
                said.join(", ")
            }
        };
        let part = if size > all.len() { format!(" Only {} of its {size} blocks are in this area.", all.len()) } else { String::new() };
        let near = place(all[0].at);
        if used > given {
            stuck.insert(id);
            out.problems.push(format!(
                "Overstressed: network {id} (near {near}) needs {} SU but gets {} SU, so all of it stands still. It lacks {} SU. Uses: {}. Gives: {}. Add power, or slow down or remove machines (half the RPM is half the stress).{part}",
                number(used), number(given), number(used - given), list(uses), list(gives)
            ));
        } else if given > 0.0 && used > given * TOLD_FULL {
            out.notes.push(format!("Network {id} (near {near}) is nearly full: {} of {} SU used.{part}", number(used), number(given)));
        } else if given > 0.0 {
            out.notes.push(format!("Network {id} (near {near}): {} of {} SU used, fine.{part}", number(used), number(given)));
        }
    }
    stuck
}

fn conflicts(nodes: &[Node], edges: &[Vec<Edge>], out: &mut Shown) {
    for group in groups(nodes.len(), edges, &|_| true) {
        if group.iter().any(|at| nodes[*at].speed != 0.0) {
            continue;
        }
        let mut speeds: HashMap<usize, f64> = HashMap::new();
        let mut found = None;
        for start in &group {
            if speeds.contains_key(start) {
                continue;
            }
            speeds.insert(*start, 1.0);
            let mut line = VecDeque::from([*start]);
            while let Some(at) = line.pop_front() {
                let speed = speeds[&at];
                for edge in &edges[at] {
                    let Some(ratio) = edge.ratio else { continue };
                    let next = speed * ratio;
                    match speeds.get(&edge.to) {
                        None => {
                            speeds.insert(edge.to, next);
                            line.push_back(edge.to);
                        }
                        Some(was) if (was - next).abs() > 1e-4 * was.abs().max(1.0) => {
                            found.get_or_insert((at, edge.to, was * next < 0.0));
                        }
                        Some(_) => {}
                    }
                }
            }
        }
        if let Some((a, b, opposite)) = found {
            let how = if opposite { "opposite ways" } else { "different speeds" };
            out.problems.push(format!(
                "Rotation conflict: two paths meet between {} at {} and {} at {} and turn them {how}. Create breaks a block there as soon as this gets power. Take one of the two paths apart{}.",
                nodes[a].block.path, place(nodes[a].at), nodes[b].block.path, place(nodes[b].at),
                if opposite { ", or add one more cogwheel or a gearshift to one of them" } else { " or use the same gear ratio in both" }
            ));
        }
    }
}

fn seen_name(build: &Structure, at: Spot) -> String {
    match build.state(at) {
        None => "outside this area".into(),
        Some(state) => state.split('[').next().unwrap_or(state).to_string(),
    }
}

fn hint(build: &Structure, nodes: &[Node], seats: &HashMap<Spot, usize>, group: &[usize]) -> Vec<String> {
    let mut gaps = Vec::new();
    let mut turned = Vec::new();
    let mut other = Vec::new();
    for at in group {
        let node = &nodes[*at];
        let Some(turn) = node.turn else { continue };
        for dir in 0..6 {
            let next = seats.get(&step(node.at, dir, 1)).map(|one| &nodes[*one]);
            if turn.shafts[dir] {
                match next {
                    Some(near) if cut_off(near) && joined_shafts(node, near, dir) => other.push(format!(
                        "the clutch at {} is powered by redstone, which cuts the rotation off",
                        place(near.at)
                    )),
                    Some(near) if near.speed != 0.0 && joined_shafts(node, near, dir) => other.push(format!(
                        "{} at {} turns but {} at {} next to it doesn't; it may wait for its redstone or sequence, or needs to be broken and placed again",
                        near.block.path, place(near.at), node.block.path, place(node.at)
                    )),
                    Some(near) if near.speed != 0.0 && near.turn.is_some() => turned.push(format!(
                        "{} at {} points its shaft at the turning {} at {}, which has no shaft on that side",
                        node.block.path, place(node.at), near.block.path, place(near.at)
                    )),
                    Some(_) => {}
                    None => {
                        let far = (2..=GAP + 1).find(|far| seats.contains_key(&step(node.at, dir, *far)));
                        let Some(far) = far else { continue };
                        let end = &nodes[seats[&step(node.at, dir, far)]];
                        if end.speed == 0.0 || !joined_shafts(node, end, dir) {
                            continue;
                        }
                        let missing: Vec<Spot> = (1..far).map(|one| step(node.at, dir, one)).collect();
                        gaps.push(format!(
                            "a shaft (axis {}) is missing at {} (now {}) between {} at {} and the turning {} at {}",
                            AXES[dir / 2], places(&missing), seen_name(build, missing[0]), node.block.path, place(node.at), end.block.path, place(end.at)
                        ));
                    }
                }
            }
            let Some((near, two)) = next.and_then(|near| Some((near, near.turn?))) else { continue };
            if near.speed == 0.0 || dir / 2 == turn.axis || turn.cog == Cog::None || two.cog == Cog::None {
                continue;
            }
            let said = match (turn.cog, two.cog) {
                (Cog::Small, Cog::Small) if turn.axis != two.axis => "small cogwheels only mesh when both have the same axis",
                (Cog::Large, Cog::Large) if turn.axis == two.axis => "large cogwheels don't mesh side by side",
                (Cog::Small, Cog::Large) | (Cog::Large, Cog::Small) => "a small and a large cogwheel only mesh diagonally",
                _ => continue,
            };
            turned.push(format!(
                "{} at {} is next to the turning {} at {}, but {said}",
                node.block.path,
                place(node.at),
                near.block.path,
                place(near.at)
            ));
        }
    }
    let mut out = if !gaps.is_empty() {
        gaps
    } else if !other.is_empty() {
        other
    } else {
        turned
    };
    out.dedup();
    out.truncate(3);
    out
}

fn source_hint(path: &str) -> &'static str {
    match path {
        "water_wheel" | "large_water_wheel" => "needs water flowing past its blades, all pushing the same way",
        "windmill_bearing" => "needs at least 8 sails or wool blocks and has to be started by hand",
        "powered_shaft" => "needs its steam engine to run",
        "creative_motor" => "is set to 0 RPM or was just placed",
        _ => "only turns while someone holds it",
    }
}

fn at_edge(build: &Structure, at: Spot) -> bool {
    DIRS.iter().any(|dir| build.state([0, 1, 2].map(|axis| at[axis] + dir[axis])).is_none_or(|one| one == "unsaved"))
}

fn idle(build: &Structure, nodes: &[Node], edges: &[Vec<Edge>], seats: &HashMap<Spot, usize>, out: &mut Shown) {
    let mut spare = 0;
    let mut sorted: [BTreeMap<&str, Vec<Spot>>; 3] = Default::default();
    for group in groups(nodes.len(), edges, &|at| nodes[at].speed == 0.0) {
        let machines: Vec<&Node> =
            group.iter().map(|at| &nodes[*at]).filter(|one| !is_relay(one.block.path) && !is_source(one.block.path)).collect();
        let sources: Vec<&Node> = group.iter().map(|at| &nodes[*at]).filter(|one| is_source(one.block.path)).collect();
        let hints = hint(build, nodes, seats, &group);
        if hints.is_empty() && (machines.is_empty() || sources.is_empty()) {
            if machines.is_empty() && sources.is_empty() {
                spare += 1;
            }
            let outside = group.iter().any(|at| at_edge(build, nodes[*at].at));
            for one in &sources {
                sorted[2].entry(one.block.path).or_default().push(one.at);
            }
            for one in &machines {
                sorted[usize::from(outside)].entry(one.block.path).or_default().push(one.at);
            }
            continue;
        }
        let first = machines.first().or(sources.first()).map_or(nodes[group[0]].at, |one| one.at);
        let what = if machines.is_empty() {
            "shafts and gears".to_string()
        } else {
            counted(machines.iter().map(|one| one.block.path.to_string()))
        };
        let why = match sources.first() {
            Some(source) if hints.is_empty() => {
                format!("Its {} at {} isn't turning: it {}.", source.block.path, place(source.at), source_hint(source.block.path))
            }
            _ => format!("Likely cause: {}.", hints.join("; ")),
        };
        out.problems.push(format!("Not turning: {what} near {} ({} joined blocks). {why}", place(first), group.len()));
    }
    let [alone, outside, sources] = sorted;
    for (path, spots) in sources {
        out.problems.push(format!("Power source without rotation: {path} at {}. It {}.", places(&spots), source_hint(path)));
    }
    let list = |all: &BTreeMap<&str, Vec<Spot>>| {
        all.iter().map(|(path, spots)| format!("{path} at {}", places(spots))).collect::<Vec<_>>().join(", ")
    };
    if !alone.is_empty() {
        out.problems
            .push(format!("Not turning, because nothing that gives rotation is connected (fine if it is decoration): {}.", list(&alone)));
    }
    if !outside.is_empty() {
        out.notes
            .push(format!("These stand still but reach the edge of the area, so check a bigger one before judging: {}.", list(&outside)));
    }
    if spare > 0 {
        out.notes.push(format!("{spare} separate shafts or cogwheels stand still with no machine on them (decoration or spare)."));
    }
}

fn speeds(nodes: &[Node], stuck: &BTreeSet<i64>, out: &mut Shown) {
    let mut slow: BTreeMap<(&str, String), Vec<Spot>> = BTreeMap::new();
    for node in nodes {
        let turns = node.speed != 0.0 && node.net.is_none_or(|net| !stuck.contains(&net));
        if turns && node.speed.abs() < MEDIUM && matches!(node.block.path, "mechanical_mixer" | "display_board") {
            slow.entry((node.block.path, number(node.speed.abs()))).or_default().push(node.at);
        }
    }
    for ((path, speed), spots) in slow {
        out.problems.push(format!("Too slow: {path} at {} turns at {speed} RPM but only works from {MEDIUM} RPM.", places(&spots)));
    }
}

fn wheels(nodes: &[Node], seats: &HashMap<Spot, usize>, out: &mut Shown) {
    for node in nodes.iter().filter(|one| one.block.path == "crushing_wheel" && one.speed != 0.0) {
        for dir in [0, 2, 4] {
            let Some(other) = seats.get(&step(node.at, dir, 2)).map(|one| &nodes[*one]) else { continue };
            let axis = |one: &Node| one.turn.map(|turn| turn.axis);
            if other.block.path == "crushing_wheel"
                && axis(node) == axis(other)
                && axis(node) != Some(dir / 2)
                && node.speed * other.speed > 0.0
            {
                out.problems.push(format!(
                    "Crushing wheels at {} and {} turn the same way, so they crush nothing. One of them has to turn the other way.",
                    place(node.at),
                    place(other.at)
                ));
            }
        }
    }
}

fn engine_way(block: &Block) -> usize {
    match block.get("face", "floor") {
        "floor" => 2,
        "ceiling" => 3,
        _ => block.facing(),
    }
}

fn boilers(build: &Structure, water_per_level: f64, out: &mut Shown) {
    for one in &build.holders {
        let Some(block) = build.state(one.at).and_then(Block::of) else { continue };
        if block.path == "steam_engine" {
            let way = engine_way(&block);
            let shaft = step(one.at, way, 2);
            if let Some(state) = build.state(shaft) {
                if !state.contains("powered_shaft") {
                    out.problems.push(format!(
                        "Steam engine at {} drives nothing: it needs a shaft exactly two blocks in front of it, at {} (now {}).",
                        place(one.at),
                        place(shaft),
                        seen_name(build, shaft)
                    ));
                }
            }
            let tank = step(one.at, way ^ 1, 1);
            if build.state(tank).is_some_and(|state| !state.contains("fluid_tank")) {
                out.problems.push(format!(
                    "Steam engine at {} isn't on a fluid tank (behind it at {} is {}).",
                    place(one.at),
                    place(tank),
                    seen_name(build, tank)
                ));
            }
        }
        let Some(boiler) = one.data.get("Boiler").and_then(compound) else { continue };
        let engines = as_i64(boiler.get("Engines"));
        let wide = as_i64(one.data.get("Size"));
        if engines == 0 || wide == 0 {
            continue;
        }
        let blocks = wide * wide * as_i64(one.data.get("Height")).max(1);
        let size = (blocks / BLOCKS_PER_LEVEL).min(MOST_LEVEL);
        let supply = as_f64(boiler.get("Supply"));
        let water = ((supply.ceil() / water_per_level) as i64).min(MOST_LEVEL);
        let heat = as_i64(boiler.get("ActiveHeat"));
        let passive = as_i64(boiler.get("PassiveHeat")) != 0 && heat == 0;
        let level = size.min(water).min(heat);
        let wanted = engines.min(MOST_LEVEL);
        let mut cold: Vec<Spot> = Vec::new();
        let mut empty: Vec<Spot> = Vec::new();
        for x in 0..wide as i32 {
            for z in 0..wide as i32 {
                let under = [one.at[0] + x, one.at[1] - 1, one.at[2] + z];
                let Some(state) = build.state(under) else { continue };
                if !state.contains("blaze_burner") {
                    empty.push(under);
                } else if !["fading", "kindled", "seething"].iter().any(|hot| state.contains(hot)) {
                    cold.push(under);
                }
            }
        }
        let rate = |level: i64| number(level as f64 * 10.0);
        let head = format!(
            "Boiler at {} ({wide}x{wide}, {blocks} tanks, {engines} engines): size level {size}, water level {water}, heat level {heat}",
            place(one.at)
        );
        if level >= wanted {
            out.notes.push(format!("{head}. All engines run at full power."));
            continue;
        }
        let mut fixes = Vec::new();
        if size < wanted {
            fixes.push(format!("it is too small: level {wanted} needs {} tank blocks", wanted * BLOCKS_PER_LEVEL));
        }
        if water < wanted {
            fixes.push(format!(
                "too little water comes in: level {wanted} needs {} mB per tick, it gets {}",
                rate(wanted),
                number(supply / water_per_level * 10.0)
            ));
        }
        if heat < wanted {
            let mut said =
                format!("too little heat: level {wanted} needs {wanted} burning blaze burners under it (a super-heated one counts as 2)");
            if !cold.is_empty() {
                said.push_str(&format!("; burners without fuel: {}", places(&cold)));
            }
            if !empty.is_empty() {
                said.push_str(&format!("; places under it without a burner: {}", places(&empty)));
            }
            fixes.push(said);
        }
        let now = if passive && size > 0 && water > 0 {
            "It is only heated passively, so all engines together give an eighth of one engine".to_string()
        } else if level == 0 {
            "The engines don't run".to_string()
        } else {
            format!("It reaches level {level}, so each engine gives {}% power", number(level as f64 * 100.0 / engines as f64))
        };
        let extra = if engines > MOST_LEVEL { " More than 18 engines never pay off on one boiler." } else { "" };
        out.problems.push(format!("{head}. {now}: {}.{extra}", fixes.join("; ")));
    }
}

fn pipe_faces(block: &Block) -> Option<[bool; 6]> {
    let along = |axis: usize| [0, 1, 2, 3, 4, 5].map(|dir| dir / 2 == axis);
    let sides = |usual: &'static str| {
        ["east", "west", "up", "down", "south", "north"].map(|side| block.props.get(side).copied().unwrap_or(usual) == "true")
    };
    match block.path {
        "fluid_pipe" => Some(sides("true")),
        "encased_fluid_pipe" => Some(sides("false")),
        "glass_fluid_pipe" => Some(along(block.axis("y"))),
        "smart_fluid_pipe" => Some(along(if block.get("face", "floor") == "wall" { 1 } else { block.facing() / 2 })),
        "fluid_valve" => {
            let shaft = turning_axis(block);
            Some(along((0..3).find(|axis| *axis != shaft && *axis != block.facing() / 2)?))
        }
        _ => None,
    }
}

fn pipes(build: &Structure, nodes: &[Node], seats: &HashMap<Spot, usize>, out: &mut Shown) {
    let all: BTreeMap<Spot, (Block, [bool; 6])> = build
        .holders
        .iter()
        .filter_map(|one| {
            let block = Block::of(build.state(one.at)?)?;
            let faces = pipe_faces(&block)?;
            Some((one.at, (block, faces)))
        })
        .collect();
    let pump_at = |at: Spot, dir: usize| {
        let node = &nodes[*seats.get(&at)?];
        (node.block.path == "mechanical_pump" && node.block.facing() / 2 == dir / 2).then_some(node)
    };
    let mut seen: BTreeSet<Spot> = BTreeSet::new();
    let mut idle_pumps: BTreeSet<Spot> = BTreeSet::new();
    for start in all.keys() {
        if seen.contains(start) {
            continue;
        }
        seen.insert(*start);
        let mut net = vec![*start];
        let mut at = 0;
        let (mut pumps, mut ends, mut holes, mut gaps, mut closed) = (BTreeMap::new(), 0, Vec::new(), Vec::new(), Vec::new());
        let mut open = false;
        while at < net.len() {
            let here = net[at];
            at += 1;
            let (block, faces) = &all[&here];
            if block.path == "fluid_valve" && block.get("enabled", "false") != "true" {
                closed.push(here);
            }
            for dir in (0..6).filter(|dir| faces[*dir]) {
                let next = step(here, dir, 1);
                if let Some((_, back)) = all.get(&next).filter(|(_, back)| back[dir ^ 1]) {
                    debug_assert!(back[dir ^ 1]);
                    if seen.insert(next) {
                        net.push(next);
                    }
                    continue;
                }
                if let Some(pump) = pump_at(next, dir) {
                    pumps.insert(pump.at, (here, pump.speed));
                    continue;
                }
                match build.state(next) {
                    None | Some("unsaved") => open = true,
                    Some("air") => {
                        let far = step(here, dir, 2);
                        let meets = all.get(&far).is_some_and(|(_, back)| back[dir ^ 1]) || pump_at(far, dir).is_some();
                        if meets {
                            gaps.push(next);
                        } else {
                            holes.push(next);
                        }
                    }
                    Some(_) => ends += 1,
                }
            }
        }
        let head = format!("Pipes near {} ({} blocks)", place(*start), net.len());
        gaps.sort_unstable();
        gaps.dedup();
        if !gaps.is_empty() {
            out.problems.push(format!("{head}: a pipe is missing at {}, between two pipe ends that face each other.", places(&gaps)));
        }
        if !holes.is_empty() {
            out.problems.push(format!("{head}: open to the air at {}. Fluid pours out (or air is drawn in) there; close it with a window or connect it, unless that is meant.", places(&holes)));
        }
        if !closed.is_empty() {
            out.problems.push(format!("{head}: the valve at {} is closed, so nothing passes.", places(&closed)));
        }
        if pumps.is_empty() {
            if !open && ends + holes.len() > 1 {
                out.problems.push(format!("{head}: no mechanical pump is on them, so no fluid moves."));
            }
            continue;
        }
        idle_pumps.extend(pumps.iter().filter(|(_, (_, speed))| *speed == 0.0).map(|(at, _)| *at));
        let mut far: HashMap<Spot, usize> = pumps.values().map(|(at, _)| (*at, 1)).collect();
        let mut line: VecDeque<Spot> = far.keys().copied().collect();
        while let Some(here) = line.pop_front() {
            for dir in (0..6).filter(|dir| all[&here].1[*dir]) {
                let next = step(here, dir, 1);
                if all.get(&next).is_some_and(|(_, back)| back[dir ^ 1]) && !far.contains_key(&next) {
                    far.insert(next, far[&here] + 1);
                    line.push_back(next);
                }
            }
        }
        let mut beyond: Vec<Spot> = far.iter().filter(|(_, steps)| **steps >= PUMP_RANGE).map(|(at, _)| *at).collect();
        beyond.sort_unstable();
        if !beyond.is_empty() && !open {
            out.problems.push(format!("{head}: {} of them are out of reach of every pump (a pump reaches {PUMP_RANGE} blocks), e.g. {}. Add another pump on the way.", beyond.len(), place(beyond[0])));
        }
    }
    if !idle_pumps.is_empty() {
        out.problems.push(format!(
            "Pumps that stand still move nothing: {}. They are cogwheels and need rotation.",
            places(&idle_pumps.into_iter().collect::<Vec<_>>())
        ));
    }
}

impl Structure {
    pub fn check_create(&self, water_per_level: f64) -> String {
        let nodes = nodes_of(self);
        let seats: HashMap<Spot, usize> = nodes.iter().enumerate().map(|(at, one)| (one.at, at)).collect();
        let edges = edges_of(&nodes, &seats);
        let mut out = Shown { problems: Vec::new(), notes: Vec::new() };
        let stuck = stress(&nodes, &mut out);
        conflicts(&nodes, &edges, &mut out);
        boilers(self, water_per_level, &mut out);
        idle(self, &nodes, &edges, &seats, &mut out);
        speeds(&nodes, &stuck, &mut out);
        wheels(&nodes, &seats, &mut out);
        pipes(self, &nodes, &seats, &mut out);
        let mut text = format!(
            "{} rotating Create blocks, {} of them turning.\n",
            nodes.len(),
            nodes.iter().filter(|one| one.speed != 0.0 && one.net.is_none_or(|net| !stuck.contains(&net))).count()
        );
        let unsaved = self.cells.iter().filter(|cell| self.names[usize::from(**cell)] == "unsaved").count();
        if unsaved > 0 {
            text.push_str(&format!("{unsaved} cells are in chunks that aren't saved yet and were not checked.\n"));
        }
        let mut other: BTreeSet<&str> = nodes.iter().filter(|one| one.turn.is_none()).map(|one| one.block.path).collect();
        if !other.is_empty() {
            let more = other.len().saturating_sub(10);
            while other.len() > 10 {
                other.pop_last();
            }
            out.notes.push(format!(
                "How these add-on blocks connect isn't known, so what touches them is less sure: {}{}.",
                other.into_iter().collect::<Vec<_>>().join(", "),
                if more > 0 { format!(" and {more} more") } else { String::new() }
            ));
        }
        if out.problems.is_empty() {
            text.push_str("\nNo problems found by these rules.\n");
        } else {
            text.push_str("\nProblems:\n");
        }
        for (at, one) in out.problems.iter().take(MOST_LINES).enumerate() {
            text.push_str(&format!("{}. {one}\n", at + 1));
        }
        if out.problems.len() > MOST_LINES {
            text.push_str(&format!("{} more problems not listed; check a smaller area.\n", out.problems.len() - MOST_LINES));
        }
        if !out.notes.is_empty() {
            text.push_str("\nAlso seen:\n");
            for one in out.notes.iter().take(MOST_LINES) {
                text.push_str(&format!("- {one}\n"));
            }
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::blockview::Bounds;
    use crate::world::structure::Holder;

    fn map(rows: &[(&str, Value)]) -> Map {
        rows.iter().map(|(key, value)| (key.to_string(), value.clone())).collect()
    }

    fn turning(speed: f32, stress: f32, capacity: f32, added: f32) -> Map {
        let net = map(&[
            ("Id", Value::Long(5)),
            ("Stress", Value::Float(stress)),
            ("Capacity", Value::Float(capacity)),
            ("Size", Value::Int(2)),
            ("AddedStress", Value::Float(added)),
        ]);
        map(&[("Speed", Value::Float(speed)), ("Network", Value::Compound(net))])
    }

    fn still() -> Map {
        map(&[("Speed", Value::Float(0.0))])
    }

    fn build(blocks: Vec<(Spot, &str, Map)>) -> Structure {
        let bounds = Bounds::fit(-2, -2, -2, 30, 10, 10);
        let size = (bounds.width() * bounds.height() * bounds.depth()) as usize;
        let mut out = Structure { bounds, names: vec!["air".into(), "unsaved".into()], cells: vec![0; size], holders: Vec::new() };
        for (at, state, data) in blocks {
            out.names.push(format!("create:{state}"));
            let cell = out.index(at[0], at[1], at[2]);
            out.cells[cell] = (out.names.len() - 1) as u16;
            out.holders.push(Holder { id: String::new(), at, data });
        }
        out
    }

    fn check(blocks: Vec<(Spot, &str, Map)>) -> String {
        build(blocks).check_create(10.0)
    }

    #[test]
    fn finds_the_missing_shaft() {
        let said = check(vec![
            ([0, 0, 0], "creative_motor[facing=east]", turning(16.0, 0.0, 16384.0, 0.0)),
            ([1, 0, 0], "shaft[axis=x]", turning(16.0, 0.0, 16384.0, 0.0)),
            ([3, 0, 0], "shaft[axis=x]", still()),
            ([4, 0, 0], "mechanical_press[facing=east]", still()),
        ]);
        assert!(
            said.contains(
                "Not turning: mechanical_press near 4 0 0 (2 joined blocks). Likely cause: a shaft (axis x) is missing at 2 0 0 (now air)"
            ),
            "{said}"
        );
    }

    #[test]
    fn tells_a_shaft_turned_the_wrong_way() {
        let said = check(vec![
            ([1, 0, 0], "shaft[axis=z]", turning(16.0, 0.0, 256.0, 0.0)),
            ([2, 0, 0], "mechanical_drill[facing=east]", still()),
        ]);
        assert!(
            said.contains("mechanical_drill at 2 0 0 points its shaft at the turning shaft at 1 0 0, which has no shaft on that side"),
            "{said}"
        );
    }

    #[test]
    fn a_powered_clutch_is_the_cause() {
        let said = check(vec![
            ([1, 0, 0], "clutch[axis=x,powered=true]", turning(16.0, 0.0, 256.0, 0.0)),
            ([2, 0, 0], "mechanical_press[facing=east]", still()),
        ]);
        assert!(said.contains("the clutch at 1 0 0 is powered by redstone"), "{said}");
    }

    #[test]
    fn counts_the_missing_stress() {
        let said = check(vec![
            ([0, 0, 0], "crushing_wheel[axis=x]", turning(-32.0, 512.0, 256.0, 8.0)),
            ([1, 0, 0], "shaft[axis=x]", turning(-32.0, 512.0, 256.0, 0.0)),
        ]);
        assert!(
            said.contains("needs 512 SU but gets 256 SU")
                && said.contains("It lacks 256 SU")
                && said.contains("crushing_wheel x1 = 256 SU"),
            "{said}"
        );
        assert!(said.contains("0 of them turning"), "{said}");
    }

    #[test]
    fn a_ring_of_three_gears_fights_itself() {
        let odd = check(vec![
            ([0, 0, 0], "cogwheel[axis=y]", still()),
            ([1, 0, 0], "cogwheel[axis=y]", still()),
            ([1, 0, 1], "large_cogwheel[axis=y]", still()),
            ([0, 0, 0], "cogwheel[axis=y]", still()),
        ]);
        assert!(!odd.contains("Rotation conflict"), "{odd}");
        let ring = check(vec![
            ([0, 0, 0], "gearbox[axis=y]", still()),
            ([1, 0, 0], "shaft[axis=x]", still()),
            ([2, 0, 0], "gearbox[axis=y]", still()),
            ([2, 0, 1], "shaft[axis=z]", still()),
            ([2, 0, 2], "gearbox[axis=y]", still()),
            ([1, 0, 2], "shaft[axis=x]", still()),
            ([0, 0, 2], "gearbox[axis=y]", still()),
            ([0, 0, 1], "shaft[axis=z]", still()),
        ]);
        assert!(!ring.contains("Rotation conflict"), "{ring}");
        let fight = check(vec![
            ([0, 0, 0], "cogwheel[axis=x]", still()),
            ([1, 0, 0], "shaft[axis=x]", still()),
            ([2, 0, 0], "cogwheel[axis=x]", still()),
            ([0, 1, 0], "cogwheel[axis=x]", still()),
            ([1, 1, 0], "gearshift[axis=x,powered=true]", still()),
            ([2, 1, 0], "cogwheel[axis=x]", still()),
        ]);
        assert!(fight.contains("Rotation conflict") && fight.contains("opposite ways"), "{fight}");
    }

    #[test]
    fn small_and_large_cogwheels_mesh_diagonally() {
        let node = |state: &'static str, at: Spot, data: &'static Map| {
            let block = Block::of(state).unwrap();
            Node { at, turn: turner(&block), block, data, speed: 0.0, net: None }
        };
        let none: &'static Map = Box::leak(Box::default());
        let large = node("create:large_cogwheel[axis=y]", [0, 0, 0], none);
        assert_eq!(link(&large, &node("create:cogwheel[axis=y]", [1, 0, 1], none)), Some(Some(-2.0)));
        assert_eq!(link(&large, &node("create:cogwheel[axis=y]", [1, 0, 0], none)), None);
        assert_eq!(link(&large, &node("create:large_cogwheel[axis=x]", [1, 1, 0], none)), Some(Some(1.0)));
        assert_eq!(link(&large, &node("create:large_cogwheel[axis=x]", [1, -1, 0], none)), Some(Some(-1.0)));
        assert_eq!(link(&large, &node("create:large_cogwheel[axis=y]", [1, 0, 0], none)), None);
    }

    #[test]
    fn slow_mixers_and_crushing_wheels() {
        let said = check(vec![
            ([0, 0, 0], "mechanical_mixer", turning(16.0, 1.0, 256.0, 4.0)),
            ([5, 0, 0], "crushing_wheel[axis=z]", turning(16.0, 1.0, 256.0, 8.0)),
            ([7, 0, 0], "crushing_wheel[axis=z]", turning(32.0, 1.0, 256.0, 8.0)),
        ]);
        assert!(said.contains("Too slow: mechanical_mixer at 0 0 0 turns at 16 RPM"), "{said}");
        assert!(said.contains("Crushing wheels at 5 0 0 and 7 0 0 turn the same way"), "{said}");
    }

    fn boiler(engines: i32, supply: f32, heat: i32) -> Map {
        let boiler = map(&[
            ("Engines", Value::Int(engines)),
            ("Supply", Value::Float(supply)),
            ("ActiveHeat", Value::Int(heat)),
            ("PassiveHeat", Value::Byte(0)),
        ]);
        map(&[("Boiler", Value::Compound(boiler)), ("Size", Value::Int(2)), ("Height", Value::Int(4))])
    }

    #[test]
    fn says_what_holds_a_boiler_back() {
        let said = check(vec![([0, 0, 0], "fluid_tank", boiler(4, 20.0, 4)), ([0, -1, 0], "blaze_burner[blaze=smouldering]", Map::new())]);
        assert!(
            said.contains(
                "(2x2, 16 tanks, 4 engines): size level 4, water level 2, heat level 4. It reaches level 2, so each engine gives 50% power"
            ),
            "{said}"
        );
        assert!(
            said.contains("level 4 needs 40 mB per tick, it gets 20") && !said.contains("too small") && !said.contains("too little heat"),
            "{said}"
        );
        let cold = check(vec![([0, 0, 0], "fluid_tank", boiler(4, 40.0, 0)), ([0, -1, 0], "blaze_burner[blaze=smouldering]", Map::new())]);
        assert!(cold.contains("The engines don't run") && cold.contains("burners without fuel: 0 -1 0"), "{cold}");
        assert!(build(vec![([0, 0, 0], "fluid_tank", boiler(4, 3240.0, 4))]).check_create(810.0).contains("All engines run at full power"));
    }

    #[test]
    fn follows_pipes_to_gaps_and_pumps() {
        let pipe = |x: i32| ([x, 0, 0], "glass_fluid_pipe[axis=x]", Map::new());
        let tank = |x: i32| ([x, 0, 0], "fluid_tank", Map::new());
        let gap = check(vec![tank(0), pipe(1), pipe(3), tank(4)]);
        assert!(gap.contains("a pipe is missing at 2 0 0"), "{gap}");
        let dry = check(vec![tank(0), pipe(1), pipe(2), tank(3)]);
        assert!(dry.contains("no mechanical pump is on them"), "{dry}");
        let mut long = vec![tank(0), ([1, 0, 0], "mechanical_pump[facing=east]", turning(32.0, 1.0, 256.0, 4.0))];
        long.extend((2..22).map(pipe));
        long.push(tank(22));
        let long = check(long);
        assert!(long.contains("out of reach of every pump") && !long.contains("stand still"), "{long}");
        let stopped = check(vec![tank(0), pipe(1), ([2, 0, 0], "mechanical_pump[facing=east]", still()), pipe(3), tank(4)]);
        assert!(stopped.contains("Pumps that stand still move nothing: 2 0 0"), "{stopped}");
    }

    #[test]
    #[ignore]
    fn checks_real_regions() {
        let folder = std::env::var("CREATE_REGIONS").unwrap();
        let (mut right, mut wrong, mut lone) = (0, 0, 0);
        for file in std::fs::read_dir(folder).unwrap().flatten() {
            let name = file.file_name().to_string_lossy().into_owned();
            let parts: Vec<i32> = name.split('.').filter_map(|one| one.parse().ok()).collect();
            let [rx, rz] = parts[..] else { continue };
            let Ok(bytes) = std::fs::read(file.path()) else { continue };
            for tile in 0..16 {
                let (x, z) = (rx * 512 + (tile % 4) * 128, rz * 512 + (tile / 4) * 128);
                let bounds = Bounds::fit(x, -64, z, x + 127, 319, z + 127);
                let area = Structure::read(bounds, &[((rx, rz), Some(bytes.clone()))]);
                let nodes = nodes_of(&area);
                if nodes.len() < 5 {
                    continue;
                }
                let seats: HashMap<Spot, usize> = nodes.iter().enumerate().map(|(at, one)| (one.at, at)).collect();
                let edges = edges_of(&nodes, &seats);
                for (at, node) in nodes.iter().enumerate().filter(|(_, node)| node.speed != 0.0) {
                    if edges[at].is_empty() {
                        lone += 1;
                        println!("LONE {} {:?}", node.block.path, node.at);
                    }
                    for edge in &edges[at] {
                        let other = &nodes[edge.to];
                        let Some(ratio) = edge.ratio.filter(|_| node.net == other.net) else { continue };
                        if (other.speed.abs() - (node.speed * ratio).abs()).abs() < 0.01 {
                            right += 1;
                        } else {
                            wrong += 1;
                            println!(
                                "WRONG {} {:?} {} -> {} {:?} {} by {ratio}",
                                node.block.path, node.at, node.speed, other.block.path, other.at, other.speed
                            );
                        }
                    }
                }
                println!("== {x} {z}\n{}", area.check_create(810.0));
            }
        }
        println!("right {right} wrong {wrong} lone {lone}");
    }
}
