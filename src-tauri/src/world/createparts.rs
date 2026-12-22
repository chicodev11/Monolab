use std::collections::HashMap;

pub struct Part {
    pub model: String,
    pub steps: (usize, usize),
    pub shift: [f32; 3],
    pub turn: Option<[f32; 3]>,
}

pub struct Joined {
    pub up: usize,
    pub right: usize,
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
    Part { model: format!("create:block/{model}"), steps, shift, turn: None }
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
    let heading = [90.0, -90.0, 0.0, 0.0, 0.0, 180.0][facing];
    let turn = [
        if !diagonal && slope != "horizontal" { 90.0 } else { 0.0 },
        heading + if slope == "upward" { 180.0 } else { 0.0 } + if sideways { 270.0 } else { 0.0 },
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

pub fn parts(block: &str, props: &HashMap<String, String>) -> Option<Vec<Part>> {
    let name = block.strip_prefix("create:")?;
    let facing = dir_named(props.get("facing").map_or("north", String::as_str));
    let axis = props.get("axis").map_or("y", String::as_str);
    let yes = |key: &str| props.get(key).is_some_and(|one| one == "true");
    let half = |dir: usize| part("shaft_half", from_south(dir));
    let plain = name.strip_prefix("andesite_").or_else(|| name.strip_prefix("brass_")).unwrap_or(name);
    Some(match plain {
        "belt" => belt(props),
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
        "packager" | "repackager" => vec![moved("packager/hatch_closed", from_south(facing ^ 1), [0.0, 0.0, 8.0])],
        "mechanical_bearing" => vec![half(facing ^ 1), part("bearing/top", from_up(facing))],
        "windmill_bearing" => vec![part("bearing/top_wooden", from_up(facing))],
        "mechanical_saw" => {
            let blade = if axis_of(facing) == "y" { "vertical" } else { "horizontal" };
            vec![part(&format!("mechanical_saw/blade_{blade}_inactive"), from_south(facing))]
        }
        "funnel" | "belt_funnel" if axis_of(facing) != "y" && props.get("shape").is_none_or(|one| one != "retracted") => {
            (0..4).map(|at| moved(&format!("{plain}/flap"), from_south(facing ^ 1), [-3.0 * at as f32, 0.0, 0.0])).collect()
        }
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

pub fn alone(block: &str) -> bool {
    block == "create:belt"
}

pub fn joined(block: &str, props: &HashMap<String, String>, dir: usize, texture: &str) -> Option<Joined> {
    let name = block.strip_prefix("create:")?;
    let short = texture.strip_prefix("create:block/")?;
    let positive = dir.is_multiple_of(2);
    let mut up = if dir / 2 == 1 { NORTH } else { UP };
    let mut right = if dir / 2 == 0 { SOUTH } else { EAST ^ 1 };
    let (folder, masks): (String, &[usize]) = match name {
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
            (format!("{}_{}", short.strip_suffix("_small")?, if large { "large" } else { "medium" }), masks)
        }
        "fluid_tank" | "creative_fluid_tank" => match short {
            "fluid_tank" | "creative_fluid_tank" => (format!("{short}_connected"), &WHOLE),
            "fluid_tank_top" | "fluid_tank_inner" => (format!("{short}_connected"), &NO_SINGLE),
            _ => return None,
        },
        _ => return None,
    };
    if positive {
        right ^= 1;
    }
    if dir == DOWN {
        up ^= 1;
        right ^= 1;
    }
    let mut sheets = vec![String::new(); 16];
    for (at, mask) in masks.iter().enumerate() {
        sheets[*mask] = format!("create:block/{folder}/{}", at + 1);
    }
    Some(Joined { up, right, sheets })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(list: &[(&str, &str)]) -> HashMap<String, String> {
        list.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect()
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
}
