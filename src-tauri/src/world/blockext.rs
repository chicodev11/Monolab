use std::collections::HashMap;

use serde::Deserialize;

use super::createparts::{Move, Part};

pub const ABOUT: &str = "monolab.json";
const FOLDER: &str = "/monolab/blocks/";
const MOST_PARTS: usize = 64;
const MOST_MOVES: usize = 16;
const FARTHEST: f32 = 512.0;
const MIDDLE: [f32; 3] = [8.0; 3];

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct About {
    pub name: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub main: String,
    pub permissions: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Shape {
    pub replace: bool,
    pub like: Option<String>,
    parts: Vec<Piece>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Piece {
    model: String,
    #[serde(default)]
    when: HashMap<String, String>,
    turn: Option<Turn>,
    #[serde(default)]
    moves: Vec<Step>,
    tint: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Turn {
    Facing,
    Axis,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Axis {
    X,
    Y,
    Z,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase", deny_unknown_fields)]
enum Step {
    Shift([f32; 3]),
    Stretch([f32; 3]),
    Spin { axis: Axis, degrees: f32, around: Option<[f32; 3]> },
}

impl Step {
    fn put(&self) -> Move {
        match self {
            Self::Shift(by) => Move::Shift(*by),
            Self::Stretch(by) => Move::Stretch(*by),
            Self::Spin { axis, degrees, around } => Move::Spin(*axis as usize, *degrees, around.unwrap_or(MIDDLE)),
        }
    }

    fn sound(&self) -> bool {
        let near = |all: &[f32]| all.iter().all(|one| one.is_finite() && one.abs() <= FARTHEST);
        match self {
            Self::Shift(by) | Self::Stretch(by) => near(by),
            Self::Spin { degrees, around, .. } => near(&[*degrees]) && around.is_none_or(|one| near(&one)),
        }
    }
}

fn plain(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && name.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || matches!(one, b'_' | b'-' | b'/' | b'.' | b':'))
}

fn color(text: &str) -> Option<u32> {
    let hex = text.strip_prefix('#').filter(|one| one.len() == 6)?;
    u32::from_str_radix(hex, 16).ok()
}

pub fn path_of(block: &str) -> Option<String> {
    let (space, name) = block.split_once(':')?;
    (plain(space) && plain(name)).then(|| format!("assets/{space}{FOLDER}{name}.json"))
}

pub fn is_shape(name: &str) -> bool {
    name.contains("assets/") && name.contains(FOLDER) && name.ends_with(".json")
}

pub fn read(bytes: &[u8]) -> Result<Shape, String> {
    let shape: Shape =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes)).map_err(|error| error.to_string())?;
    if shape.parts.len() > MOST_PARTS {
        return Err(format!("at most {MOST_PARTS} parts"));
    }
    if shape.like.as_ref().is_some_and(|one| !one.contains(':') || !plain(one.split('[').next().unwrap_or_default())) {
        return Err("\"like\" must be a block name such as minecraft:stone".into());
    }
    for one in &shape.parts {
        let bare: String = one.model.chars().filter(|letter| !matches!(letter, '{' | '}')).collect();
        if !plain(&bare) {
            return Err(format!("\"{}\" is not a model name", one.model));
        }
        if one.moves.len() > MOST_MOVES || !one.moves.iter().all(Step::sound) {
            return Err(format!("the moves of \"{}\" are out of range", one.model));
        }
        if one.tint.as_ref().is_some_and(|text| color(text).is_none()) {
            return Err(format!("the tint of \"{}\" must look like #ffaa00", one.model));
        }
    }
    Ok(shape)
}

fn turned(turn: Turn, props: &HashMap<String, String>) -> Option<Move> {
    Some(match turn {
        Turn::Facing => match props.get("facing")?.as_str() {
            "east" => Move::Spin(1, -90.0, MIDDLE),
            "south" => Move::Spin(1, 180.0, MIDDLE),
            "west" => Move::Spin(1, 90.0, MIDDLE),
            "up" => Move::Spin(0, 90.0, MIDDLE),
            "down" => Move::Spin(0, -90.0, MIDDLE),
            _ => return None,
        },
        Turn::Axis => match props.get("axis")?.as_str() {
            "x" => Move::Spin(2, 90.0, MIDDLE),
            "z" => Move::Spin(0, 90.0, MIDDLE),
            _ => return None,
        },
    })
}

fn filled(model: &str, props: &HashMap<String, String>) -> Option<String> {
    let mut out = String::new();
    let mut rest = model;
    while let Some((before, after)) = rest.split_once('{') {
        let (key, tail) = after.split_once('}')?;
        out.push_str(before);
        out.push_str(props.get(key).filter(|one| plain(one))?);
        rest = tail;
    }
    out.push_str(rest);
    Some(out)
}

impl Shape {
    pub fn parts(&self, props: &HashMap<String, String>) -> Vec<Part> {
        let fits = |one: &&Piece| {
            one.when.iter().all(|(key, wanted)| props.get(key).is_some_and(|value| wanted.split('|').any(|some| some == value)))
        };
        self.parts
            .iter()
            .filter(fits)
            .filter_map(|one| {
                let mut moves: Vec<Move> = one.turn.and_then(|turn| turned(turn, props)).into_iter().collect();
                moves.extend(one.moves.iter().map(Step::put));
                Some(Part { tint: one.tint.as_deref().and_then(color), ..Part::of(filled(&one.model, props)?, moves) })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(list: &[(&str, &str)]) -> HashMap<String, String> {
        list.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect()
    }

    #[test]
    fn builds_parts_from_the_state() {
        let text = br##"{"parts":[
            {"model":"lamp:block/bulb_{color}","when":{"lit":"true"},"turn":"facing","tint":"#ff8800","moves":[{"shift":[0,2,0]},{"spin":{"axis":"y","degrees":45}}]},
            {"model":"lamp:block/pole"}]}"##;
        let shape = read(text).unwrap();
        let lit = shape.parts(&props(&[("lit", "true"), ("color", "red"), ("facing", "east")]));
        assert_eq!(lit.iter().map(|one| one.model.as_str()).collect::<Vec<_>>(), ["lamp:block/bulb_red", "lamp:block/pole"]);
        assert_eq!(lit[0].tint, Some(0xff8800));
        assert_eq!(lit[0].moves, [Move::Spin(1, -90.0, MIDDLE), Move::Shift([0.0, 2.0, 0.0]), Move::Spin(1, 45.0, MIDDLE)]);
        assert_eq!(shape.parts(&props(&[("lit", "false")])).len(), 1);
        assert_eq!(shape.parts(&props(&[("lit", "true"), ("color", "../x")])).len(), 1);
    }

    #[test]
    fn a_north_model_points_where_the_block_faces() {
        let north = [8.0, 8.0, 0.0];
        for (facing, wanted) in
            [("east", [16.0, 8.0, 8.0]), ("south", [8.0, 8.0, 16.0]), ("west", [0.0, 8.0, 8.0]), ("up", [8.0, 16.0, 8.0])]
        {
            let spot = turned(Turn::Facing, &props(&[("facing", facing)])).unwrap().put(north);
            assert!(spot.iter().zip(wanted).all(|(one, other)| (one - other).abs() < 0.001), "{facing} {spot:?}");
        }
        assert!(turned(Turn::Facing, &props(&[("facing", "north")])).is_none());
    }

    #[test]
    fn says_what_is_wrong() {
        for bad in [
            r#"{"part":[]}"#,
            r#"{"parts":[{"model":"../x"}]}"#,
            r#"{"parts":[{"model":"a:b","moves":[{"shift":[0,9999,0]}]}]}"#,
            r#"{"parts":[{"model":"a:b","tint":"red"}]}"#,
            r#"{"like":"stone"}"#,
        ] {
            assert!(read(bad.as_bytes()).is_err(), "{bad}");
        }
        assert_eq!(path_of("lamp:floor/tall").as_deref(), Some("assets/lamp/monolab/blocks/floor/tall.json"));
        assert_eq!(path_of("lamp:../x"), None);
    }
}
