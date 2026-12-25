use serde_json::Value;

type Place = [f32; 12];

pub struct Side {
    pub points: [[f32; 3]; 4],
    pub uvs: [f32; 8],
}

const FACES: [[usize; 4]; 6] = [[4, 3, 7, 0], [1, 2, 6, 5], [7, 3, 6, 2], [0, 7, 2, 1], [4, 0, 1, 5], [3, 4, 5, 6]];
const ORDER: [usize; 4] = [1, 0, 2, 3];

fn times(a: &Place, b: &Place) -> Place {
    let mut out = [0.0; 12];
    for row in 0..3 {
        for col in 0..4 {
            out[row * 4 + col] =
                (0..3).map(|at| a[row * 4 + at] * b[at * 4 + col]).sum::<f32>() + if col == 3 { a[row * 4 + 3] } else { 0.0 };
        }
    }
    out
}

fn placed(above: &Place, at: [f32; 3], turn: [f32; 3]) -> Place {
    let [(sx, cx), (sy, cy), (sz, cz)] = turn.map(f32::sin_cos);
    let own = [
        cz * cy,
        cz * sy * sx - sz * cx,
        cz * sy * cx + sz * sx,
        at[0],
        sz * cy,
        sz * sy * sx + cz * cx,
        sz * sy * cx - cz * sx,
        at[1],
        -sy,
        cy * sx,
        cy * cx,
        at[2],
    ];
    times(above, &own)
}

fn numbers(value: &Value) -> Vec<f32> {
    value.as_array().into_iter().flatten().map(|one| one.as_f64().unwrap_or(0.0) as f32).collect()
}

fn add(place: &Place, size: [f32; 7], uvs: [[f32; 4]; 6], mirror: bool, sheet: (f32, f32), out: &mut Vec<Side>) {
    let [x, y, z, w, h, d, grow] = size;
    let (left, right) = (x - grow, x + w + grow);
    let (top, low, front, back) = (y - grow, y + h + grow, z - grow, z + d + grow);
    let (a, b) = if mirror { (right, left) } else { (left, right) };
    let corners = [
        [b, top, front],
        [b, low, front],
        [a, low, front],
        [a, top, back],
        [b, top, back],
        [b, low, back],
        [a, low, back],
        [a, top, front],
    ]
    .map(|one| [0, 1, 2].map(|row| (0..3).map(|at| place[row * 4 + at] * one[at]).sum::<f32>() + place[row * 4 + 3]));
    for (which, [u0, v0, u1, v1]) in FACES.iter().zip(uvs) {
        if u0 == u1 || v0 == v1 {
            continue;
        }
        let ends = [[u1, v0], [u0, v0], [u0, v1], [u1, v1]];
        let order = if mirror { [0, 1, 3, 2] } else { ORDER };
        let mut side = Side { points: order.map(|at| corners[which[at]]), uvs: [0.0; 8] };
        for (to, at) in order.iter().enumerate() {
            side.uvs[to * 2] = ends[*at][0] / sheet.0;
            side.uvs[to * 2 + 1] = ends[*at][1] / sheet.1;
        }
        out.push(side);
    }
}

fn walk(node: &Value, above: &Place, sheet: (f32, f32), depth: u32, out: &mut Vec<Side>) {
    if depth > 60 {
        return;
    }
    let three = |key: &str| {
        let list = node.get(key).map(numbers).unwrap_or_default();
        [0, 1, 2].map(|at| list.get(at).copied().unwrap_or(0.0))
    };
    let here = placed(above, three("at"), three("turn"));
    let rows = |key: &str| node.get(key).and_then(Value::as_array).into_iter().flatten().map(numbers).collect::<Vec<_>>();
    for cube in rows("cubes").iter().filter(|one| one.len() >= 8) {
        let (u, v, w, h, d) = (cube[0], cube[1], cube[5], cube[6], cube[7]);
        if u >= sheet.0 || v >= sheet.1 {
            continue;
        }
        let size = [cube[2], cube[3], cube[4], w, h, d, cube.get(8).copied().unwrap_or(0.0)];
        let uvs = [
            [u + d, v, u + d + w, v + d],
            [u + d + w, v + d, u + d + w * 2.0, v],
            [u, v + d, u + d, v + d + h],
            [u + d, v + d, u + d + w, v + d + h],
            [u + d + w, v + d, u + d * 2.0 + w, v + d + h],
            [u + d * 2.0 + w, v + d, u + (d + w) * 2.0, v + d + h],
        ];
        add(&here, size, uvs, cube.get(9).is_some_and(|one| *one != 0.0), sheet, out);
    }
    for row in rows("sides").iter().filter(|one| one.len() >= 31) {
        let mut size = [0.0; 7];
        size.copy_from_slice(&row[..7]);
        add(&here, size, [0, 1, 2, 3, 4, 5].map(|at| [0, 1, 2, 3].map(|one| row[7 + at * 4 + one])), false, sheet, out);
    }
    for kid in node.get("kids").and_then(Value::as_array).into_iter().flatten() {
        walk(kid, &here, sheet, depth + 1, out);
    }
}

pub fn sides(shape: &Value, ratio: f32) -> Vec<Side> {
    let wide = shape.get("wide").and_then(Value::as_f64).unwrap_or(64.0) as f32;
    let mut out = Vec::new();
    if let Some(root) = shape.get("root") {
        walk(root, &[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0], (wide, wide * ratio), 0, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unfolds_a_box_with_its_faces_outward() {
        for mirror in [0, 1] {
            let shape = serde_json::json!({ "wide": 16, "root": { "at": [0, 2, 0], "cubes": [[0, 0, -1, -1, -1, 2, 2, 2, 0, mirror]] } });
            let made = sides(&shape, 1.0);
            assert_eq!(made.len(), 6);
            for side in &made {
                let [a, b, c, _] = side.points;
                let (p, q) = ([0, 1, 2].map(|at| b[at] - a[at]), [0, 1, 2].map(|at| c[at] - a[at]));
                let normal = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
                let middle = [0, 1, 2].map(|at| side.points.iter().map(|one| one[at]).sum::<f32>() / 4.0 - [0.0, 2.0, 0.0][at]);
                let out: f32 = (0..3).map(|at| normal[at] * middle[at]).sum();
                assert!(out < 0.0, "{mirror} {normal:?} {middle:?}");
            }
        }
    }
}
