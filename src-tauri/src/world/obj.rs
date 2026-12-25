use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct ObjQuad {
    pub material: String,
    pub points: [[f32; 3]; 4],
    pub uvs: [[f32; 2]; 4],
}

#[derive(Clone, Debug, Default)]
pub struct Obj {
    pub library: Option<String>,
    pub quads: Vec<ObjQuad>,
}

const MOST_QUADS: usize = 20_000;

fn pick<T: Copy>(list: &[T], text: Option<&str>) -> Option<T> {
    let at: i64 = text?.parse().ok()?;
    let index = if at < 0 { list.len() as i64 + at } else { at - 1 };
    list.get(usize::try_from(index).ok()?).copied()
}

fn numbers<const N: usize>(rest: &str) -> [f32; N] {
    let mut out = [0.0; N];
    for (slot, word) in out.iter_mut().zip(rest.split_whitespace()) {
        *slot = word.parse::<f32>().ok().filter(|one| one.is_finite()).unwrap_or(0.0);
    }
    out
}

pub fn parse(text: &str) -> Obj {
    let mut out = Obj::default();
    let mut spots: Vec<[f32; 3]> = Vec::new();
    let mut sheet: Vec<[f32; 2]> = Vec::new();
    let mut material = String::new();
    for line in text.lines() {
        let line = line.trim();
        let Some((word, rest)) = line.split_once(char::is_whitespace) else { continue };
        let rest = rest.trim();
        match word {
            "mtllib" => out.library = Some(rest.to_string()),
            "usemtl" => material = rest.to_string(),
            "v" => spots.push(numbers(rest)),
            "vt" => sheet.push(numbers(rest)),
            "f" => {
                let corners: Vec<([f32; 3], [f32; 2])> = rest
                    .split_whitespace()
                    .filter_map(|one| {
                        let mut parts = one.split('/');
                        let spot = pick(&spots, parts.next())?;
                        Some((spot, pick(&sheet, parts.next()).unwrap_or([0.0; 2])))
                    })
                    .collect();
                let mut at = 1;
                while at + 1 < corners.len() && out.quads.len() < MOST_QUADS {
                    let (a, b, c) = (corners[0], corners[at], corners[at + 1]);
                    let d = corners.get(at + 2).copied().unwrap_or(c);
                    out.quads.push(ObjQuad { material: material.clone(), points: [a.0, d.0, b.0, c.0], uvs: [a.1, d.1, b.1, c.1] });
                    at += 2;
                }
            }
            _ => {}
        }
    }
    if out.quads.iter().any(|one| !one.material.is_empty()) {
        out.quads.retain(|one| !one.material.is_empty());
    }
    out
}

pub fn materials(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut name = String::new();
    for line in text.lines() {
        let Some((word, rest)) = line.trim().split_once(char::is_whitespace) else { continue };
        match word {
            "newmtl" => name = rest.trim().to_string(),
            "map_Kd" => {
                out.insert(name.clone(), rest.trim().to_string());
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_out_helper_shapes_without_a_material() {
        let face = "v 0 0 0\nv 9 0 0\nv 9 9 0\nv 0 9 0\nvt 0 0\n";
        let mixed = parse(&format!("{face}f 1/1 2/1 3/1 4/1\nusemtl wheel\nf 1/1 2/1 3/1 4/1"));
        assert_eq!(mixed.quads.iter().map(|one| one.material.as_str()).collect::<Vec<_>>(), ["wheel"]);
        assert_eq!(parse(&format!("{face}f 1/1 2/1 3/1 4/1")).quads.len(), 1);
    }

    #[test]
    fn reads_quads_triangles_and_negative_numbers() {
        let text = "mtllib shaft.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl side\nf 1/1/1 2/2/1 3/3/1 4/4/1\nf -4/-4 -3/-3 -2/-2\nf 9/1 1/1 2/2\n";
        let found = parse(text);
        assert_eq!(found.library.as_deref(), Some("shaft.mtl"));
        assert_eq!(found.quads.len(), 2);
        assert_eq!(found.quads[0].points, [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0]]);
        assert_eq!(found.quads[1].points[1], found.quads[1].points[3]);
        assert_eq!(found.quads[1].material, "side");
    }

    #[test]
    fn reads_material_textures() {
        let found = materials("newmtl side\nKd 1 1 1\nmap_Kd #0\nnewmtl top\nmap_Kd create:block/axis\n");
        assert_eq!(found["side"], "#0");
        assert_eq!(found["top"], "create:block/axis");
    }
}
