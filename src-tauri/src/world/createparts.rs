use std::collections::HashMap;

use super::{createdeco, rails};

pub struct Part {
    pub model: String,
    pub steps: (usize, usize),
    pub shift: [f32; 3],
    pub turn: Option<[f32; 3]>,
    pub moves: Vec<Move>,
    pub tint: Option<u32>,
    pub links: Option<[f32; 2]>,
    pub extra: Option<createdeco::Extra>,
}

impl Part {
    pub fn of(model: String, moves: Vec<Move>) -> Self {
        Self { model, steps: (0, 0), shift: [0.0; 3], turn: None, moves, tint: None, links: None, extra: None }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Move {
    Shift([f32; 3]),
    Spin(usize, f32, [f32; 3]),
    Stretch([f32; 3]),
}

impl Move {
    pub fn put(&self, point: [f32; 3]) -> [f32; 3] {
        match self {
            Self::Shift(by) => [0, 1, 2].map(|at| point[at] + by[at]),
            Self::Stretch(by) => [0, 1, 2].map(|at| point[at] * by[at]),
            Self::Spin(axis, degrees, pivot) => {
                let (sin, cos) = degrees.to_radians().sin_cos();
                let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
                let (first, second) = (point[a] - pivot[a], point[b] - pivot[b]);
                let mut out = point;
                out[a] = first * cos - second * sin + pivot[a];
                out[b] = first * sin + second * cos + pivot[b];
                out
            }
        }
    }
}

pub struct Joined {
    pub up: usize,
    pub right: usize,
    pub open: bool,
    pub sheets: Vec<String>,
}

const EAST: usize = 0;
const UP: usize = 2;
const DOWN: usize = 3;
const SOUTH: usize = 4;
const NORTH: usize = 5;
const WHOLE: [usize; 15] = [2, 10, 14, 6, 3, 11, 15, 7, 1, 9, 13, 5, 8, 12, 4];
const NO_SINGLE: [usize; 9] = [10, 14, 6, 11, 15, 7, 9, 13, 5];
const NO_FLAT_SINGLE: [usize; 12] = [10, 14, 6, 11, 15, 7, 9, 13, 5, 8, 12, 4];
const NO_MIDDLE: [usize; 11] = [2, 10, 6, 3, 11, 7, 1, 9, 5, 8, 4];
const SQUARE: [usize; 4] = [10, 6, 9, 5];
const WIDE: [usize; 46] = [
    1, 2, 3, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 21, 24, 25, 26, 27, 28, 29, 30, 32, 33, 34, 35, 36, 37, 38, 40, 41, 42, 43, 44, 45,
    46, 48, 49, 50, 51, 52, 53, 54, 56, 57, 58,
];
const WIDE_ROOM: usize = 64;
const MIDDLE: [f32; 3] = [8.0; 3];
const START: [f32; 3] = [0.0; 3];

fn dir_named(name: &str) -> usize {
    ["east", "west", "up", "down", "south", "north"].iter().position(|one| *one == name).unwrap_or(NORTH)
}

fn axis_of(dir: usize) -> &'static str {
    ["x", "y", "z"][dir / 2]
}

fn from_south(dir: usize) -> (usize, usize) {
    [(0, 3), (0, 1), (1, 0), (3, 0), (0, 0), (0, 2)][dir]
}

fn from_up(dir: usize) -> (usize, usize) {
    [(1, 1), (1, 3), (0, 0), (2, 0), (1, 2), (1, 0)][dir]
}

pub fn along(axis: &str) -> (usize, usize) {
    match axis {
        "x" => (1, 1),
        "z" => (1, 0),
        _ => (0, 0),
    }
}

fn part(model: &str, steps: (usize, usize)) -> Part {
    moved(model, steps, [0.0; 3])
}

fn moved(model: &str, steps: (usize, usize), shift: [f32; 3]) -> Part {
    Part { steps, shift, ..Part::of(format!("create:block/{model}"), Vec::new()) }
}

fn posed(model: &str, moves: Vec<Move>) -> Part {
    Part { moves, ..part(model, (0, 0)) }
}

fn upward(dir: usize) -> Vec<Move> {
    let tilt = [90.0, 90.0, 0.0, 180.0, 90.0, 90.0][dir];
    vec![Move::Spin(1, heading(dir), MIDDLE), Move::Spin(0, tilt, MIDDLE)]
}

fn with(mut moves: Vec<Move>, then: Move) -> Vec<Move> {
    moves.push(then);
    moves
}

fn glowing(part: Part, share: f32) -> Part {
    let blend = |low: u32, high: u32| (low as f32 + (high as f32 - low as f32) * share.clamp(0.0, 1.0)) as u32;
    Part { tint: Some(blend(0x2c, 0xcd) << 16 | blend(0x03, 0x00) << 8), ..part }
}

fn heading(dir: usize) -> f32 {
    [90.0, -90.0, 0.0, 0.0, 0.0, 180.0][dir]
}

fn beside(dir: usize) -> usize {
    [SOUTH, NORTH, UP, DOWN, EAST ^ 1, EAST][dir]
}

fn turning_axis(facing: usize, first: bool) -> &'static str {
    match (axis_of(facing), first) {
        ("x", true) | ("z", false) => "y",
        ("x", false) => "z",
        ("y", false) => "z",
        _ => "x",
    }
}

fn gauge(kind: &str, facing: usize, first: bool) -> Vec<Part> {
    let axis = turning_axis(facing, first);
    let shows = |dir: usize| axis_of(dir) != "y" && dir != facing ^ 1 && axis_of(dir) != axis && (axis != "y" || dir == facing);
    let mut out = vec![part("shaft", along(axis))];
    for dir in (0..6).filter(|dir| shows(*dir)) {
        let turn = vec![Move::Spin(1, heading(dir) - 90.0, MIDDLE)];
        out.push(posed("gauge/dial", turn.clone()));
        out.push(posed(&format!("gauge/{kind}/head"), turn));
    }
    out
}

fn deployer(facing: usize, first: bool) -> Vec<Part> {
    let tilt = [0.0, 0.0, 270.0, 90.0, 0.0, 0.0][facing];
    let towards = vec![Move::Spin(1, heading(facing), MIDDLE), Move::Spin(0, tilt, MIDDLE)];
    let mut pole = towards.clone();
    if first != (axis_of(facing) == "z") {
        pole.push(Move::Spin(2, 90.0, MIDDLE));
    }
    vec![part("shaft", along(turning_axis(facing, first))), posed("deployer/pole", pole), posed("deployer/hand_pointing", towards)]
}

fn arm(ceiling: bool) -> Vec<Part> {
    let mut at = vec![Move::Shift(MIDDLE)];
    if ceiling {
        at.push(Move::Spin(0, 180.0, START));
    }
    let mut out = vec![part("mechanical_arm/cog", (0, 0))];
    let joints: [(&str, [f32; 3], f32); 4] = [
        ("base", [0.0, 4.0, 0.0], 0.0),
        ("lower_body", [0.0, 2.0, 0.0], 135.0),
        ("upper_body", [0.0, 0.0, -14.0], -135.0),
        ("claw_base", [0.0, 0.0, -15.0], -45.0),
    ];
    for (name, reach, bend) in joints {
        at.push(Move::Shift(reach));
        if bend != 0.0 {
            at.push(Move::Spin(0, bend, START));
        }
        out.push(posed(&format!("mechanical_arm/{name}"), at.clone()));
    }
    for (name, side) in [("lower_claw_grip", -1.0), ("upper_claw_grip", 1.0)] {
        let mut grip = at.clone();
        grip.push(Move::Shift([0.0, side, -6.0]));
        out.push(posed(&format!("mechanical_arm/{name}"), grip));
    }
    out
}

fn engine(props: &HashMap<String, String>) -> Vec<Part> {
    let facing = match props.get("face").map(String::as_str) {
        Some("ceiling") => DOWN,
        Some("floor") => UP,
        _ => dir_named(props.get("facing").map_or("north", String::as_str)),
    };
    let rod = with(upward(facing), Move::Shift([0.0, 16.0, 0.0]));
    vec![posed("steam_engine/piston", upward(facing)), posed("steam_engine/linkage", rod)]
}

fn blaze(props: &HashMap<String, String>, facing: usize) -> Vec<Part> {
    let heat = props.get("blaze").map_or("none", String::as_str);
    let (body, rods) = match heat {
        "none" => return Vec::new(),
        "seething" => ("super", "superheated_rods"),
        "fading" | "kindled" => ("idle", "rods"),
        _ => ("inert", ""),
    };
    let mut out = vec![part(&format!("blaze_burner/blaze/{body}"), from_south(facing ^ 1))];
    if !rods.is_empty() {
        out.push(moved(&format!("blaze_burner/{rods}_small"), (0, 0), [0.0, 2.0, 0.0]));
        out.push(moved(&format!("blaze_burner/{rods}_large"), (0, 0), [0.0, -3.0, 0.0]));
    }
    out
}

fn flaps(model: &str, dir: usize) -> impl Iterator<Item = Part> + '_ {
    (0..4).map(move |at| moved(model, from_south(dir ^ 1), [-3.0 * at as f32, 0.0, 0.0]))
}

fn tunnel(props: &HashMap<String, String>) -> Vec<Part> {
    let axis = props.get("axis").map_or("x", String::as_str);
    let shape = props.get("shape").map_or("straight", String::as_str);
    let open = |dir: usize| {
        if axis_of(dir) == axis {
            return true;
        }
        let positive = dir.is_multiple_of(2) != (axis_of(dir) == "z");
        match shape {
            "cross" => true,
            "t_left" => !positive,
            "t_right" => positive,
            _ => false,
        }
    };
    [EAST, EAST ^ 1, SOUTH, NORTH].into_iter().filter(|dir| open(*dir)).flat_map(|dir| flaps("belt_tunnel/flap", dir)).collect()
}

fn belt(props: &HashMap<String, String>) -> Vec<Part> {
    let text = |key: &str, usual: &'static str| props.get(key).map_or(usual, String::as_str);
    let facing = dir_named(text("facing", "north"));
    let (slope, place) = (text("slope", "horizontal"), text("part", "start"));
    let diagonal = matches!(slope, "upward" | "downward");
    let sideways = slope == "sideways";
    let swap = slope == "downward" || (slope == "vertical" && facing.is_multiple_of(2));
    let shape = match place {
        "start" if swap => "end",
        "end" if swap => "start",
        "start" => "start",
        "end" => "end",
        _ => "middle",
    };
    let turn = [
        if !diagonal && slope != "horizontal" { 90.0 } else { 0.0 },
        heading(facing) + if slope == "upward" { 180.0 } else { 0.0 } + if sideways { 270.0 } else { 0.0 },
        if sideways { 90.0 } else { 0.0 },
    ];
    let mut strip = part(&format!("belt/{}{shape}", if diagonal { "diagonal_" } else { "" }), (0, 0));
    strip.turn = Some(turn);
    let mut out = vec![strip];
    if place != "middle" {
        let axis = match (sideways, axis_of(facing)) {
            (true, _) => "y",
            (_, "x") => "z",
            _ => "x",
        };
        out.push(part("belt/pulley", along(axis)));
    }
    out
}

fn clock(facing: usize) -> Vec<Part> {
    let turned = || vec![Move::Spin(1, heading(beside(facing) ^ 1), MIDDLE)];
    let mut out = vec![part("shaft_half", from_south(facing ^ 1))];
    out.extend(["hour_hand", "minute_hand", "left_door", "right_door"].map(|one| posed(&format!("cuckoo_clock/{one}"), turned())));
    out
}

fn valve(facing: usize, first: bool, open: bool) -> Vec<Part> {
    let axis = turning_axis(facing, first);
    let pipe = ["x", "y", "z"].into_iter().find(|one| *one != axis && *one != axis_of(facing)).unwrap_or("y");
    let offset = if pipe == "y" || axis == "x" { 90.0 } else { 0.0 };
    let pointer = with(upward(facing), Move::Spin(1, offset - if open { 90.0 } else { 0.0 }, MIDDLE));
    vec![part("shaft", along(axis)), posed("fluid_valve/pointer", pointer)]
}

fn roller(facing: usize) -> Vec<Part> {
    let mut away = [0.0, -4.0, 0.0];
    away[facing / 2] += if facing.is_multiple_of(2) { 17.0 } else { -17.0 };
    let wheel = vec![Move::Shift(away), Move::Spin(1, heading(facing), MIDDLE), Move::Shift([0.0, -8.0, 8.0]), Move::Spin(1, 90.0, START)];
    vec![part("mechanical_roller/frame", from_south(facing ^ 1)), posed("mechanical_roller/wheel", wheel)]
}

fn cannon(yaw: f32) -> Vec<Part> {
    let base = [8.0, 15.0, 8.0];
    let turn = Move::Spin(1, yaw + 90.0, base);
    vec![posed("schematicannon/connector", vec![turn]), posed("schematicannon/pipe", vec![turn, Move::Spin(2, 40.0, base)])]
}

fn bogey(large: bool, axis: &str) -> Vec<Part> {
    let mut base = vec![Move::Shift(MIDDLE)];
    if axis == "x" {
        base.push(Move::Spin(1, 90.0, START));
    }
    base.push(Move::Shift([0.0, -24.125, 0.0]));
    let at = |by: [f32; 3]| with(base.clone(), Move::Shift(by));
    let shaft = |axis: &str, by: [f32; 3]| Part { steps: along(axis), ..posed("shaft", at(by)) };
    let mut out = vec![shaft("z", [-8.0, 4.0, 0.0]), shaft("z", [-8.0, 4.0, -16.0])];
    if large {
        out.extend([shaft("x", [-8.0, 4.0, 8.0]), shaft("x", [-8.0, 4.0, -24.0])]);
        out.extend(["", "_belt", "_piston"].map(|one| posed(&format!("track/bogey/bogey_drive{one}"), base.clone())));
        out.push(posed("track/bogey/bogey_drive_wheel", at([0.0, 16.0, 0.0])));
        out.push(posed("track/bogey/bogey_drive_wheel_pin", at([0.0, 20.0, 0.0])));
    } else {
        out.push(posed("track/bogey/bogey_frame", base.clone()));
        out.extend([16.0, -16.0].map(|side| posed("track/bogey/bogey_wheel", at([0.0, 12.0, side]))));
    }
    out
}

fn panels(props: &HashMap<String, String>, deco: &str) -> Vec<Part> {
    let facing = dir_named(props.get("facing").map_or("south", String::as_str));
    let (tilt, turn) = match props.get("face").map(String::as_str) {
        Some("ceiling") => (180.0, 180.0),
        Some("wall") => (90.0, 0.0),
        _ => (0.0, 0.0),
    };
    let base = vec![Move::Spin(1, turn + heading(facing), MIDDLE), Move::Spin(0, tilt, MIDDLE), Move::Spin(1, 180.0, MIDDLE)];
    let mut codes = deco.strip_prefix("panels.").unwrap_or("n0001").chars();
    let kind = if codes.next() == Some('r') { "_restocker" } else { "" };
    codes
        .zip([[8.0, 0.0, 8.0], [0.0, 0.0, 8.0], [8.0, 0.0, 0.0], START])
        .filter(|(code, _)| *code != '0')
        .map(|(code, slot)| {
            let lamp = if code == '2' { "_with_bulb" } else { "" };
            posed(&format!("factory_gauge/panel{kind}{lamp}"), with(base.clone(), Move::Shift(slot)))
        })
        .collect()
}

fn connected(name: &str, props: &HashMap<String, String>) -> Option<Vec<Part>> {
    let facing = props.get("facing").map(|one| dir_named(one));
    let axis = props.get("axis").map_or("y", String::as_str);
    let half = |dir: usize| part("shaft_half", from_south(dir));
    Some(match name {
        "inverted_clutch" | "inverted_gearshift" | "overstress_clutch" | "brake" => vec![part("shaft", along(axis))],
        "freewheel_clutch" | "centrifugal_clutch" => vec![part("shaft", along(axis_of(facing?)))],
        "parallel_gearbox" | "brass_gearbox" => (0..6).filter(|dir| axis_of(*dir) != axis).map(half).collect(),
        "six_way_gearbox" => (0..6).map(half).collect(),
        "crank_wheel" | "large_crank_wheel" => {
            let handle = Part::of(format!("create_connected:block/{name}/handle"), Vec::new());
            vec![Part { steps: from_south(facing? ^ 1), ..handle }]
        }
        _ => return None,
    })
}

pub fn parts(block: &str, props: &HashMap<String, String>) -> Option<Vec<Part>> {
    let deco = props.get("deco").map_or("", String::as_str);
    if let Some(found) = rails::parts(deco) {
        let mut out = own_parts(block, props).unwrap_or_default();
        out.extend(found);
        return Some(out);
    }
    own_parts(block, props)
}

fn own_parts(block: &str, props: &HashMap<String, String>) -> Option<Vec<Part>> {
    if let Some(name) = block.strip_prefix("create_connected:") {
        return connected(name, props);
    }
    let name = block.strip_prefix("create:")?;
    let deco = props.get("deco").map_or("", String::as_str);
    let told = |key: &str| deco.strip_prefix(key).and_then(|one| one.parse::<f32>().ok());
    let facing = dir_named(props.get("facing").map_or("north", String::as_str));
    let axis = props.get("axis").map_or("y", String::as_str);
    let yes = |key: &str| props.get(key).is_some_and(|one| one == "true");
    let first = props.get("axis_along_first").is_none_or(|one| one == "true");
    let half = |dir: usize| part("shaft_half", from_south(dir));
    let plain = name.strip_prefix("andesite_").or_else(|| name.strip_prefix("brass_")).unwrap_or(name);
    Some(match plain {
        "belt" => {
            let mut out = belt(props);
            out.extend(createdeco::covers(props, deco));
            out
        }
        "fluid_tank" | "creative_fluid_tank" => createdeco::filled(deco),
        "track_station" => createdeco::raised(props, deco),
        _ if name.ends_with("nixie_tube") => createdeco::tubes(name, props, deco),
        "encased_fan" => vec![half(facing ^ 1), part("encased_fan/propeller", from_south(facing ^ 1))],
        "mechanical_drill" => vec![part("mechanical_drill/head", from_south(facing))],
        "gearbox" => (0..6).filter(|dir| axis_of(*dir) != axis).map(half).collect(),
        "clutch" | "gearshift" | "encased_shaft" | "encased_chain_drive" | "adjustable_chain_gearshift" => vec![part("shaft", along(axis))],
        "encased_cogwheel" | "encased_large_cogwheel" => {
            let wheel = if plain == "encased_cogwheel" { "cogwheel/shaftless" } else { "large_cogwheel/shaftless" };
            let base = ["x", "y", "z"].iter().position(|one| *one == axis).unwrap_or(1) * 2;
            let mut out = vec![part(wheel, along(axis))];
            out.extend(yes("top_shaft").then(|| half(base)));
            out.extend(yes("bottom_shaft").then(|| half(base + 1)));
            out
        }
        "millstone" => vec![part("millstone/inner", (0, 0))],
        "mechanical_press" => vec![part("shaft", along(axis_of(facing))), part("mechanical_press/head", from_south(facing))],
        "mechanical_mixer" => vec![
            part("cogwheel/shaftless", (0, 0)),
            moved("mechanical_mixer/pole", (0, 0), [0.0, -7.0, 0.0]),
            moved("mechanical_mixer/head", (0, 0), [0.0, -7.0, 0.0]),
        ],
        "mechanical_crafter" => vec![part("cogwheel/shaftless", along(axis_of(facing)))],
        "mechanical_pump" => vec![part("mechanical_pump/cog", from_south(facing))],
        "water_wheel" => vec![part("water_wheel/wheel", from_up(facing))],
        "chain_conveyor" => vec![part("chain_conveyor/shaft", (0, 0))],
        "package_frogport" => vec![part("package_frogport/body", (0, 0)), part("package_frogport/head", (0, 0))],
        "packager" | "repackager" => {
            let tray = heading(facing ^ 1) + if axis_of(facing) == "x" { 180.0 } else { 0.0 };
            vec![
                moved("packager/hatch_closed", from_south(facing ^ 1), [0.0, 0.0, 8.0]),
                posed(&format!("{plain}/tray"), vec![Move::Spin(1, tray, MIDDLE)]),
            ]
        }
        "mechanical_bearing" | "clockwork_bearing" => vec![half(facing ^ 1), part("bearing/top", from_up(facing))],
        "windmill_bearing" => vec![part("bearing/top_wooden", from_up(facing))],
        "mechanical_saw" => {
            let blade = if axis_of(facing) == "y" { "vertical" } else { "horizontal" };
            vec![part(&format!("mechanical_saw/blade_{blade}_inactive"), from_south(facing))]
        }
        "funnel" | "belt_funnel" if axis_of(facing) != "y" && props.get("shape").is_none_or(|one| one != "retracted") => {
            flaps(&format!("{plain}/flap"), facing).collect()
        }
        "tunnel" => tunnel(props),
        "speedometer" | "stressometer" => gauge(plain, facing, first),
        "deployer" => deployer(facing, first),
        "mechanical_piston" | "sticky_mechanical_piston" => vec![part("shaft", along(turning_axis(facing, first)))],
        "mechanical_arm" => arm(yes("ceiling")),
        "steam_engine" => engine(props),
        "blaze_burner" => blaze(props, facing),
        "rope_pulley" => {
            let across = props.get("axis").map_or("x", String::as_str);
            let coil = if across == "z" { SOUTH } else { EAST };
            vec![
                part("shaft", along(across)),
                part("rope_pulley/rope_coil", from_south(coil)),
                part("rope_pulley/rope_half_magnet", (0, 0)),
            ]
        }
        "hose_pulley" => {
            let side = beside(facing);
            vec![half(side), part("hose_pulley/hose_coil", from_south(side & !1)), part("hose_pulley/rope_half_magnet", (0, 0))]
        }
        "elevator_pulley" => vec![
            part("shaft", along(axis_of(beside(facing)))),
            part("elevator_pulley/rope_coil", from_south(facing)),
            part("elevator_pulley/pulley_magnet", from_south(facing ^ 1)),
        ],
        "mechanical_harvester" => vec![part("mechanical_harvester/blade", from_south(facing))],
        "hand_crank" => vec![part("hand_crank/handle", from_south(facing ^ 1))],
        "weighted_ejector" => {
            vec![part("shaft", along(axis_of(beside(facing)))), part("weighted_ejector/top", from_south(facing ^ 1))]
        }
        "creative_motor" => vec![half(facing)],
        "rotation_speed_controller" | "metal_girder_encased_shaft" => vec![part("shaft", along(axis))],
        "sequenced_gearshift" => vec![part("shaft", along(if yes("vertical") { "y" } else { axis }))],
        "display_board" => vec![part("cogwheel/shaftless", from_up(facing))],
        "cuckoo_clock" | "mysterious_cuckoo_clock" => clock(facing),
        "fluid_valve" => valve(facing, first, yes("enabled")),
        "gantry_carriage" => {
            let turn = if first == (axis_of(facing) == "x") { 90.0 } else { 0.0 };
            let wheels = with(upward(facing), Move::Spin(1, turn, MIDDLE));
            vec![part("shaft", along(turning_axis(facing, first))), posed("gantry_carriage/wheels", wheels)]
        }
        "mechanical_roller" => roller(facing),
        "schematicannon" => cannon(told("yaw.").unwrap_or(0.0)),
        "sticker" => {
            let out = if yes("extended") { 4.0 } else { 0.0 };
            vec![posed("sticker/head", with(upward(facing), Move::Shift([0.0, out, 0.0])))]
        }
        "portable_storage_interface" | "portable_fluid_interface" => vec![
            posed(&format!("{plain}/block_middle"), with(upward(facing), Move::Shift([0.0, 6.0, 0.0]))),
            posed(&format!("{plain}/block_top"), upward(facing)),
        ],
        "contraption_controls" => {
            ["button", "indicator_0"].map(|one| part(&format!("contraption_controls/{one}"), from_south(facing ^ 1))).into()
        }
        "copper_backtank" | "netherite_backtank" => {
            vec![part(&format!("{plain}/block_shaft_input"), (0, 0)), part(&format!("{plain}/block_cogs"), from_south(facing ^ 1))]
        }
        "desk_bell" => ["plunger", "bell"].map(|one| posed(&format!("desk_bell/{one}"), upward(facing))).into(),
        "steam_whistle" => {
            let size = props.get("size").map_or("medium", String::as_str);
            vec![part(&format!("steam_whistle/{size}_mouth"), from_south(facing))]
        }
        "analog_lever" => {
            let power = told("power.").unwrap_or(0.0).clamp(0.0, 15.0);
            let tilt = match props.get("face").map(String::as_str) {
                Some("floor") => 0.0,
                Some("ceiling") => 180.0,
                _ => 90.0,
            };
            let base = vec![Move::Spin(1, heading(facing), MIDDLE), Move::Spin(0, tilt, MIDDLE)];
            let handle = with(base.clone(), Move::Spin(0, power * 6.0, [8.0, 1.0, 8.0]));
            vec![posed("analog_lever/handle", handle), glowing(posed("analog_lever/indicator", base), power / 15.0)]
        }
        "pulse_repeater" | "pulse_extender" | "pulse_timer" => {
            vec![glowing(part("diodes/indicator", (0, 0)), f32::from(u8::from(yes("powering"))))]
        }
        "track_signal" => vec![part("track_signal/indicator_off", (0, 0))],
        "small_bogey" | "large_bogey" => bogey(plain == "large_bogey", axis),
        "factory_gauge" => panels(props, deco),
        _ if name.ends_with("_postbox") => vec![part("package_postbox/flag", from_south(facing ^ 1))],
        "spout" => ["top", "middle", "bottom"].map(|one| part(&format!("spout/{one}"), (0, 0))).into(),
        _ => {
            let color = name.strip_suffix("_toolbox")?;
            let steps = from_south(facing ^ 1);
            vec![
                part(&format!("toolbox/lid/{color}"), steps),
                part("toolbox/drawer", steps),
                moved("toolbox/drawer", steps, [0.0, 2.0, 0.0]),
            ]
        }
    })
}

pub fn alone(block: &str, props: &HashMap<String, String>) -> bool {
    match block {
        "create:belt" => props.get("casing").is_none_or(|one| one != "true"),
        _ => block == "create:factory_gauge",
    }
}

fn rows(masks: &[usize], room: usize, folder: &str) -> Vec<String> {
    let mut sheets = vec![String::new(); room];
    for (at, mask) in masks.iter().enumerate() {
        sheets[*mask] = format!("create:block/{folder}/{}", at + 1);
    }
    sheets
}

fn pairs(folder: &str, first: usize, second: usize, order: [usize; 4]) -> Vec<String> {
    let name = |mask: usize| match order[usize::from(mask & first != 0) + 2 * usize::from(mask & second != 0)] {
        0 => String::new(),
        at => format!("create:block/{folder}/{at}"),
    };
    (0..16).map(name).collect()
}

fn family(name: &str, short: &str) -> Option<Vec<String>> {
    let folder = format!("{short}_connected");
    let glass = name.strip_suffix("_pane").unwrap_or(name);
    let file = short.rsplit('/').next().unwrap_or(short);
    if short.starts_with("scaffold/") && name.ends_with("_scaffolding") {
        return Some(pairs(&folder, 8, 4, [0, 1, 2, 3]));
    }
    if name == "creative_casing" {
        return Some(rows(&WHOLE, 16, &folder));
    }
    if name.ends_with("_casing") || (name.ends_with("_scaffolding") && file.ends_with("_casing")) {
        return Some(rows(&WIDE, WIDE_ROOM, &folder));
    }
    if short.starts_with("palettes/stone_types/") {
        if short.contains("/cap/") {
            return Some(rows(&WIDE, WIDE_ROOM, &folder));
        }
        if short.contains("/layered/") {
            return Some(pairs(&folder, 8, 4, [0, 2, 3, 1]));
        }
        return short.contains("/pillar/").then(|| rows(&WHOLE, 16, &folder));
    }
    if short == "palettes/framed_glass" {
        return Some(match glass {
            "framed_glass" => rows(&WIDE, WIDE_ROOM, &folder),
            "horizontal_framed_glass" => pairs("palettes/horizontal_framed_glass_connected", 8, 4, [0, 2, 3, 1]),
            "vertical_framed_glass" => pairs("palettes/vertical_framed_glass_connected", 1, 2, [0, 1, 2, 3]),
            _ => return None,
        });
    }
    (glass.ends_with("_window") && file == glass).then(|| pairs(&folder, 1, 2, [0, 1, 2, 3]))
}

pub fn cut_from(sheets: &[String], mask: usize) -> Option<(String, String)> {
    let (folder, number) = sheets.get(mask)?.rsplit_once('/')?;
    let number: usize = number.parse().ok()?;
    let few = sheets.iter().filter_map(|one| one.rsplit_once('/')?.1.parse::<usize>().ok()).all(|one| one <= 3);
    let (side, cell) = if sheets.len() == WIDE_ROOM {
        (8, mask)
    } else if few {
        let turned = folder.contains("/layered/") || folder.contains("horizontal_framed_glass");
        (2, if turned { [2, 3, 1][number.checked_sub(1)?] } else { number })
    } else {
        let across = [0, 3, 1, 2][mask >> 2 & 3];
        let along = [3, 2, 0, 1][mask & 3];
        (4, across + along * 4)
    };
    Some((folder.to_string(), format!("{folder}+{side}.{cell}")))
}

pub fn joined(block: &str, props: &HashMap<String, String>, dir: usize, texture: &str) -> Option<Joined> {
    let name = block.strip_prefix("create:")?;
    let short = texture.strip_prefix("create:block/")?;
    let positive = dir.is_multiple_of(2);
    let mut up = if dir / 2 == 1 { NORTH } else { UP };
    let mut right = if dir / 2 == 0 { SOUTH } else { EAST ^ 1 };
    let mut open = false;
    let sheets = match name {
        "item_vault" => {
            let axis = props.get("axis").map_or("x", String::as_str);
            let large = props.get("large").is_some_and(|one| one == "true");
            let front = axis_of(dir) == axis;
            if dir / 2 == 1 && axis == "x" {
                (up, right) = (EAST, NORTH);
            } else if dir / 2 != 1 && !front {
                up = if axis == "x" { EAST } else { NORTH };
                right = if positive { UP } else { DOWN };
            }
            let masks: &[usize] = match (front, large) {
                (true, true) => &NO_SINGLE,
                (true, false) => &SQUARE,
                (false, true) => &NO_FLAT_SINGLE,
                (false, false) => &NO_MIDDLE,
            };
            rows(masks, 16, &format!("{}_{}", short.strip_suffix("_small")?, if large { "large" } else { "medium" }))
        }
        "fluid_tank" | "creative_fluid_tank" => match short {
            "fluid_tank" | "creative_fluid_tank" => rows(&WHOLE, 16, &format!("{short}_connected")),
            "fluid_tank_top" | "fluid_tank_inner" => rows(&NO_SINGLE, 16, &format!("{short}_connected")),
            _ => return None,
        },
        _ => {
            let axis = props.get("axis").map_or("y", String::as_str);
            if short.contains("/pillar/") && axis != "y" {
                if dir / 2 == 1 && axis == "x" {
                    (up, right) = (EAST, NORTH);
                } else if dir / 2 != 1 && axis_of(dir) != axis {
                    up = if axis == "x" { EAST } else { NORTH };
                    right = if positive { UP } else { DOWN };
                }
            }
            open = true;
            family(name, short)?
        }
    };
    if positive {
        right ^= 1;
    }
    if dir == DOWN {
        up ^= 1;
        right ^= 1;
    }
    Some(Joined { up, right, open, sheets })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(list: &[(&str, &str)]) -> HashMap<String, String> {
        list.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect()
    }

    #[test]
    fn cuts_the_same_piece_from_one_big_sheet() {
        let cell = |sheets: &[String], number: usize| {
            let mask = sheets.iter().position(|one| one.ends_with(&format!("/{number}"))).unwrap();
            cut_from(sheets, mask).unwrap().1
        };
        let whole = rows(&WHOLE, 16, "a_connected");
        assert_eq!([1, 5, 12, 13, 15].map(|at| cell(&whole, at)), [0, 4, 11, 13, 15].map(|at| format!("create:block/a_connected+4.{at}")));
        assert_eq!(cell(&rows(&NO_SINGLE, 16, "a"), 9), "create:block/a+4.11");
        assert_eq!(cell(&rows(&NO_FLAT_SINGLE, 16, "a"), 10), "create:block/a+4.13");
        assert_eq!(cell(&rows(&WIDE, WIDE_ROOM, "a"), 46), "create:block/a+8.58");
        assert_eq!(cell(&pairs("a", 1, 2, [0, 1, 2, 3]), 2), "create:block/a+2.2");
        assert_eq!(cell(&pairs("x/layered/a", 8, 4, [0, 2, 3, 1]), 1), "create:block/x/layered/a+2.2");
        assert!(cut_from(&whole, 0).is_none());
    }

    #[test]
    fn puts_shafts_where_the_block_opens() {
        let found = parts("create:gearbox", &props(&[("axis", "z")])).unwrap();
        assert_eq!(found.len(), 4);
        let fan = parts("create:encased_fan", &props(&[("facing", "north")])).unwrap();
        assert_eq!(fan[0].steps, (0, 0));
        assert!(parts("minecraft:stone", &props(&[])).is_none());
    }

    #[test]
    fn belts_follow_their_slope() {
        let flat = parts("create:belt", &props(&[("slope", "horizontal"), ("part", "middle"), ("facing", "east")])).unwrap();
        assert_eq!(flat.len(), 1);
        assert_eq!(flat[0].model, "create:block/belt/middle");
        let down = parts("create:belt", &props(&[("slope", "downward"), ("part", "end"), ("facing", "north")])).unwrap();
        assert_eq!(down[0].model, "create:block/belt/diagonal_start");
        assert_eq!(down.len(), 2);
    }

    #[test]
    fn joins_the_front_of_a_vault() {
        let vault = props(&[("axis", "z"), ("large", "false")]);
        let front = joined("create:item_vault", &vault, SOUTH, "create:block/vault/vault_front_small").unwrap();
        assert_eq!((front.up, front.right), (UP, EAST));
        assert_eq!(front.sheets[10], "create:block/vault/vault_front_medium/1");
        assert_eq!(front.sheets[0], "");
        let side = joined("create:item_vault", &vault, EAST, "create:block/vault/vault_side_small").unwrap();
        assert_eq!((side.up, side.right), (NORTH, DOWN));
    }

    fn models(block: &str, list: &[(&str, &str)]) -> Vec<String> {
        let found = parts(block, &props(list)).unwrap();
        found.into_iter().map(|one| one.model.trim_start_matches("create:block/").to_string()).collect()
    }

    #[test]
    fn gauges_show_a_dial_on_the_open_sides() {
        let flat = [("facing", "up"), ("axis_along_first", "true")];
        assert_eq!(models("create:speedometer", &flat).iter().filter(|one| *one == "gauge/dial").count(), 2);
        assert!(models("create:stressometer", &flat).contains(&"gauge/stressometer/head".to_string()));
        let wall = parts("create:speedometer", &props(&[("facing", "east"), ("axis_along_first", "true")])).unwrap();
        assert_eq!(wall.len(), 3);
        assert_eq!(wall[1].moves, [Move::Spin(1, 0.0, MIDDLE)]);
        let side = parts("create:speedometer", &props(&[("facing", "north"), ("axis_along_first", "true")])).unwrap();
        assert_eq!(side.len(), 3);
    }

    #[test]
    fn blazes_follow_the_heat() {
        assert!(models("create:blaze_burner", &[("blaze", "none")]).is_empty());
        assert_eq!(models("create:blaze_burner", &[("blaze", "smouldering")]), ["blaze_burner/blaze/inert"]);
        assert_eq!(models("create:blaze_burner", &[("blaze", "seething")])[1], "blaze_burner/superheated_rods_small");
        let north = parts("create:blaze_burner", &props(&[("blaze", "kindled"), ("facing", "north")])).unwrap();
        assert_eq!(north[0].steps, (0, 0));
    }

    #[test]
    fn tunnels_hang_flaps_where_belts_pass() {
        assert_eq!(models("create:andesite_tunnel", &[("axis", "x"), ("shape", "straight")]).len(), 8);
        assert_eq!(models("create:brass_tunnel", &[("axis", "z"), ("shape", "cross")]).len(), 16);
        let left = parts("create:brass_tunnel", &props(&[("axis", "z"), ("shape", "t_left")])).unwrap();
        assert_eq!(left.len(), 12);
        assert_eq!(left[0].steps, from_south(EAST));
    }

    #[test]
    fn arms_hang_from_ceilings() {
        let stands = arm(false);
        assert_eq!(stands.len(), 7);
        assert_eq!(stands[1].moves, [Move::Shift(MIDDLE), Move::Shift([0.0, 4.0, 0.0])]);
        assert_eq!(arm(true)[1].moves[1], Move::Spin(0, 180.0, START));
    }

    #[test]
    fn engines_deployers_and_pulleys_have_their_parts() {
        let engine = parts("create:steam_engine", &props(&[("face", "floor"), ("facing", "north")])).unwrap();
        assert_eq!(engine[0].moves, [Move::Spin(1, 0.0, MIDDLE), Move::Spin(0, 0.0, MIDDLE)]);
        assert_eq!(engine[1].model, "create:block/steam_engine/linkage");
        let deployer = parts("create:deployer", &props(&[("facing", "south"), ("axis_along_first", "false")])).unwrap();
        assert_eq!(deployer[1].moves.len(), 3);
        assert_eq!(deployer[2].moves.len(), 2);
        assert_eq!(models("create:rope_pulley", &[("axis", "z")]).len(), 3);
        assert_eq!(parts("create:hose_pulley", &props(&[("facing", "north")])).unwrap()[0].steps, from_south(EAST));
        assert_eq!(models("create:elevator_pulley", &[("facing", "east")])[1], "elevator_pulley/rope_coil");
    }

    #[test]
    fn casings_look_at_eight_neighbours() {
        let casing = joined("create:andesite_casing", &props(&[]), EAST, "create:block/andesite_casing").unwrap();
        assert!(casing.open);
        assert_eq!(casing.sheets.len(), WIDE_ROOM);
        assert_eq!(casing.sheets[1], "create:block/andesite_casing_connected/1");
        assert_eq!(casing.sheets[58], "create:block/andesite_casing_connected/46");
        assert_eq!(casing.sheets.iter().filter(|one| !one.is_empty()).count(), 46);
        assert!(joined("create:andesite_encased_shaft", &props(&[]), EAST, "create:block/andesite_casing").is_none());
    }

    #[test]
    fn windows_scaffolds_and_stone_join_one_way() {
        let sheet = |block: &str, texture: &str, mask: usize| {
            let found = joined(block, &props(&[]), SOUTH, &format!("create:block/{texture}")).unwrap();
            found.sheets[mask].trim_start_matches("create:block/").to_string()
        };
        assert_eq!(sheet("create:oak_window", "palettes/oak_window", 3 | 8), "palettes/oak_window_connected/3");
        assert_eq!(sheet("create:oak_window_pane", "palettes/oak_window", 4 | 8), "");
        assert_eq!(sheet("create:andesite_scaffolding", "scaffold/andesite_scaffold", 8), "scaffold/andesite_scaffold_connected/1");
        let layered = "palettes/stone_types/layered/calcite_cut_layered";
        assert_eq!(sheet("create:layered_calcite", layered, 12), format!("{layered}_connected/1"));
        assert_eq!(sheet("create:layered_calcite", layered, 8), format!("{layered}_connected/2"));
        assert_eq!(sheet("create:vertical_framed_glass", "palettes/framed_glass", 1), "palettes/vertical_framed_glass_connected/1");
        let lying =
            joined("create:calcite_pillar", &props(&[("axis", "x")]), UP, "create:block/palettes/stone_types/pillar/calcite_cut_pillar");
        assert_eq!(lying.map(|one| (one.up, one.right, one.sheets.len())), Some((EAST, SOUTH, 16)));
    }
}
