use serde_json::{json, Value};

const MOST_BONES: usize = 2000;
const DEEPEST: u32 = 40;

struct Bone<'a> {
    name: &'a str,
    parent: Option<&'a str>,
    at: [f32; 3],
    raw: &'a Value,
}

fn number(value: &Value) -> f32 {
    value.as_f64().or_else(|| value.as_str()?.trim().parse().ok()).unwrap_or(0.0) as f32
}

fn three(value: Option<&Value>) -> [f32; 3] {
    let at = |one: usize| value.and_then(|list| list.get(one)).map_or(0.0, number);
    [at(0), at(1), at(2)]
}

fn pivot(value: Option<&Value>) -> [f32; 3] {
    let [x, y, z] = three(value);
    [x, 24.0 - y, z]
}

fn turn(value: Option<&Value>) -> [f32; 3] {
    three(value).map(f32::to_radians)
}

fn less(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn face(uv: &Value, name: &str, flat: bool) -> [f32; 4] {
    let Some(own) = uv.get(name) else { return [0.0; 4] };
    let two = |key: &str| [own.pointer(&format!("/{key}/0")), own.pointer(&format!("/{key}/1"))].map(|one| one.map_or(0.0, number));
    let ([u, v], [w, h]) = (two("uv"), two("uv_size"));
    if flat {
        [u + w, v + h, u, v]
    } else {
        [u, v, u + w, v + h]
    }
}

fn add_cube(cube: &Value, bone: &Bone, cubes: &mut Vec<Value>, sides: &mut Vec<Value>, kids: &mut Vec<Value>) {
    let turned = turn(cube.get("rotation"));
    let about = if turned == [0.0; 3] { bone.at } else { pivot(cube.get("pivot")) };
    let [ox, oy, oz] = three(cube.get("origin"));
    let [w, h, d] = three(cube.get("size"));
    let [x, y, z] = less([ox, 24.0 - oy - h, oz], about);
    let own = |key: &str| cube.get(key).or_else(|| bone.raw.get(key));
    let grow = own("inflate").map_or(0.0, number);
    let mirror = own("mirror").and_then(Value::as_bool).unwrap_or(false);
    let mut made = json!({});
    if let Some(uv) = cube.get("uv").filter(|one| one.is_object()) {
        let mut row = vec![x, y, z, w, h, d, grow];
        for (name, flat) in [("up", true), ("down", true), ("east", false), ("north", false), ("west", false), ("south", false)] {
            row.extend(face(uv, name, flat));
        }
        made["sides"] = json!([row]);
    } else {
        let uv = three(cube.get("uv"));
        made["cubes"] = json!([[uv[0], uv[1], x, y, z, w, h, d, grow, u8::from(mirror)]]);
    }
    if turned == [0.0; 3] {
        let take = |key: &str, to: &mut Vec<Value>| to.extend(made.get(key).and_then(Value::as_array).into_iter().flatten().cloned());
        take("cubes", cubes);
        take("sides", sides);
        return;
    }
    made["at"] = json!(less(about, bone.at));
    made["turn"] = json!(turned);
    kids.push(made);
}

fn node(bones: &[Bone], at: usize, above: [f32; 3], moving: bool, depth: u32, swing_of: &dyn Fn(&str, f32) -> i32) -> Option<Value> {
    if depth > DEEPEST {
        return None;
    }
    let bone = &bones[at];
    let swing = if moving { 0 } else { swing_of(bone.name, bone.at[0]) };
    let (mut cubes, mut sides, mut kids) = (Vec::new(), Vec::new(), Vec::new());
    for cube in bone.raw.get("cubes").and_then(Value::as_array).into_iter().flatten() {
        add_cube(cube, bone, &mut cubes, &mut sides, &mut kids);
    }
    let own = bones.iter().enumerate().filter(|(kid, one)| *kid != at && one.parent == Some(bone.name));
    kids.extend(own.filter_map(|(kid, _)| node(bones, kid, bone.at, moving || swing != 0, depth + 1, swing_of)));
    if cubes.is_empty() && sides.is_empty() && kids.is_empty() {
        return None;
    }
    let mut out =
        json!({ "at": less(bone.at, above), "turn": turn(bone.raw.get("rotation")), "cubes": cubes, "sides": sides, "kids": kids });
    if swing != 0 {
        out["swing"] = swing.into();
    }
    Some(out)
}

pub fn shape(bytes: &[u8], swing_of: &dyn Fn(&str, f32) -> i32) -> Option<Value> {
    let file: Value = serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes)).ok()?;
    let geometry = file.get("minecraft:geometry")?.get(0)?;
    let wide = geometry.pointer("/description/texture_width").map_or(64.0, number);
    let bones: Vec<Bone> = geometry
        .get("bones")?
        .as_array()?
        .iter()
        .take(MOST_BONES)
        .filter_map(|raw| {
            let parent = raw.get("parent").and_then(Value::as_str);
            Some(Bone { name: raw.get("name")?.as_str()?, parent, at: pivot(raw.get("pivot")), raw })
        })
        .collect();
    let top = |one: &Bone| one.parent.is_none_or(|parent| !bones.iter().any(|other| other.name == parent));
    let kids: Vec<Value> =
        (0..bones.len()).filter(|at| top(&bones[*at])).filter_map(|at| node(&bones, at, [0.0; 3], false, 0, swing_of)).collect();
    (!kids.is_empty() && wide > 0.0).then(|| json!({ "wide": wide, "root": { "kids": kids } }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_a_geckolib_model_over() {
        let file = json!({ "minecraft:geometry": [{
            "description": { "texture_width": 32, "texture_height": 32 },
            "bones": [
                { "name": "root", "pivot": [0, 0, 0] },
                { "name": "head", "parent": "root", "pivot": [1, 20, 0], "rotation": [90, 0, 0], "cubes": [
                    { "origin": [-4, 20, -4], "size": [8, 8, 8], "uv": [0, 5] },
                    { "origin": [0, 0, 0], "size": [1, 2, 3], "uv": { "north": { "uv": [1, 2], "uv_size": [3, 4] }, "up": { "uv": [8, 8], "uv_size": [-2, -3] } } },
                    { "origin": [0, 0, 0], "size": [1, 1, 1], "pivot": [0, 10, 0], "rotation": [0, 45, 0], "uv": [0, 0] }
                ] }
            ]
        }] });
        let made = shape(file.to_string().as_bytes(), &|_, _| 0).unwrap();
        assert_eq!(made["wide"], json!(32.0));
        let head = &made["root"]["kids"][0]["kids"][0];
        assert_eq!(head["at"], json!([1.0, -20.0, 0.0]));
        assert_eq!(head["cubes"][0], json!([0.0, 5.0, -5.0, -8.0, -4.0, 8.0, 8.0, 8.0, 0.0, 0]));
        let side = head["sides"][0].as_array().unwrap();
        assert_eq!(side.len(), 31);
        assert_eq!(side[7..11], [json!(6.0), json!(5.0), json!(8.0), json!(8.0)]);
        assert_eq!(side[19..23], [json!(1.0), json!(2.0), json!(4.0), json!(6.0)]);
        assert_eq!(head["kids"][0]["at"], json!([-1.0, 10.0, 0.0]));
    }
}
