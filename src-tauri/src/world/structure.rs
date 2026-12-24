use std::collections::{BTreeMap, BTreeSet, HashMap};

use fastnbt::Value;
use serde::Deserialize;

use super::blockview::{bare, Bounds, RegionBytes, Section};
use super::chunkstats::{location, payload};
use super::nbt::{as_f64, as_i64, compound};

pub const MOST_SIDE: i32 = 64;
const MOST_TEXT: usize = 36_000;
const MOST_DATA: usize = 14_000;
const MOST_LEGEND: usize = 8_000;
const MOST_ONE: usize = 400;
const MOST_SPOTS: usize = 12;
const MARKS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const OWN: [&str; 5] = ["id", "x", "y", "z", "keepPacked"];
const AIR: u16 = 0;
const UNSAVED: u16 = 1;

pub(super) type Map = HashMap<String, Value>;

#[derive(Deserialize)]
struct Whole {
    #[serde(default)]
    sections: Vec<Section>,
    #[serde(default)]
    block_entities: Vec<Value>,
}

pub(super) struct Holder {
    pub(super) id: String,
    pub(super) at: [i32; 3],
    pub(super) data: Map,
}

pub struct Structure {
    pub(super) bounds: Bounds,
    pub(super) names: Vec<String>,
    pub(super) cells: Vec<u16>,
    pub(super) holders: Vec<Holder>,
}

struct Net {
    here: usize,
    size: i64,
    stress: f64,
    capacity: f64,
    speeds: BTreeSet<String>,
}

impl Structure {
    pub(super) fn index(&self, x: i32, y: i32, z: i32) -> usize {
        let b = &self.bounds;
        (((y - b.y0) * b.depth() + (z - b.z0)) * b.width() + (x - b.x0)) as usize
    }

    pub(super) fn state(&self, at: [i32; 3]) -> Option<&str> {
        let b = &self.bounds;
        let inside = at[0] >= b.x0 && at[0] <= b.x1 && at[1] >= b.y0 && at[1] <= b.y1 && at[2] >= b.z0 && at[2] <= b.z1;
        inside.then(|| self.names[usize::from(self.cell(at[0], at[1], at[2]))].as_str())
    }

    fn cell(&self, x: i32, y: i32, z: i32) -> u16 {
        self.cells[self.index(x, y, z)]
    }

    pub fn read(bounds: Bounds, regions: &[RegionBytes]) -> Structure {
        let size = (bounds.width() * bounds.height() * bounds.depth()) as usize;
        let mut out = Structure { bounds, names: vec!["air".into(), "unsaved".into()], cells: vec![UNSAVED; size], holders: Vec::new() };
        let mut lookup: HashMap<String, u16> = HashMap::new();
        for ((rx, rz), bytes) in regions {
            let Some(bytes) = bytes else { continue };
            for cz in (bounds.z0 >> 4).max(rz * 32)..=(bounds.z1 >> 4).min(rz * 32 + 31) {
                for cx in (bounds.x0 >> 4).max(rx * 32)..=(bounds.x1 >> 4).min(rx * 32 + 31) {
                    let index = (cx.rem_euclid(32) + cz.rem_euclid(32) * 32) as usize;
                    let Some(raw) = location(bytes, index).and_then(|(offset, _)| payload(bytes, offset)) else { continue };
                    if let Ok(chunk) = fastnbt::from_bytes::<Whole>(&raw) {
                        out.take(cx, cz, chunk, &mut lookup);
                    }
                }
            }
        }
        out
    }

    fn take(&mut self, cx: i32, cz: i32, chunk: Whole, lookup: &mut HashMap<String, u16>) {
        let b = self.bounds;
        let (x0, x1) = (b.x0.max(cx * 16), b.x1.min(cx * 16 + 15));
        let (z0, z1) = (b.z0.max(cz * 16), b.z1.min(cz * 16 + 15));
        for y in b.y0..=b.y1 {
            for z in z0..=z1 {
                for x in x0..=x1 {
                    let at = self.index(x, y, z);
                    self.cells[at] = AIR;
                }
            }
        }
        for section in &chunk.sections {
            let base = i32::from(section.y) * 16;
            let (y0, y1) = (b.y0.max(base), b.y1.min(base + 15));
            if y0 > y1 {
                continue;
            }
            let ids: Vec<u16> = section
                .full_states()
                .into_iter()
                .map(|state| {
                    if matches!(bare(&state).as_str(), "" | "minecraft:air" | "minecraft:cave_air" | "minecraft:void_air") {
                        return AIR;
                    }
                    *lookup.entry(state).or_insert_with_key(|state| {
                        self.names.push(state.clone());
                        (self.names.len() - 1).min(usize::from(u16::MAX)) as u16
                    })
                })
                .collect();
            for y in y0..=y1 {
                for z in z0..=z1 {
                    for x in x0..=x1 {
                        let local = ((y - base) * 256 + (z - cz * 16) * 16 + (x - cx * 16)) as usize;
                        let at = self.index(x, y, z);
                        self.cells[at] = ids.get(section.pick(local)).copied().unwrap_or(AIR);
                    }
                }
            }
        }
        for one in chunk.block_entities {
            let Value::Compound(data) = one else { continue };
            let at = ["x", "y", "z"].map(|key| as_i64(data.get(key)) as i32);
            let inside = at[0] >= b.x0 && at[0] <= b.x1 && at[1] >= b.y0 && at[1] <= b.y1 && at[2] >= b.z0 && at[2] <= b.z1;
            let Some(Value::String(id)) = data.get("id").filter(|_| inside) else { continue };
            self.holders.push(Holder { id: bare(id), at, data });
        }
    }

    pub fn text(&self, only: &str, layers: bool) -> String {
        let wanted: Vec<String> = only.split(',').map(|one| one.trim().to_ascii_lowercase()).filter(|one| !one.is_empty()).collect();
        let takes = |name: &str| wanted.is_empty() || wanted.iter().any(|one| name.contains(one.as_str()));
        let mut counts = vec![0usize; self.names.len()];
        for cell in &self.cells {
            counts[usize::from(*cell)] += 1;
        }
        let mut order: Vec<usize> = (2..self.names.len()).filter(|one| counts[*one] > 0 && takes(&self.names[*one])).collect();
        order.sort_by(|a, b| counts[*b].cmp(&counts[*a]).then_with(|| self.names[*a].cmp(&self.names[*b])));
        let wide = if order.len() > MARKS.len() { 2 } else { 1 };
        let mut marks: Vec<String> = vec!["#".repeat(wide); self.names.len()];
        marks[usize::from(AIR)] = ".".repeat(wide);
        marks[usize::from(UNSAVED)] = "?".repeat(wide);
        for (at, one) in order.iter().enumerate() {
            marks[*one] = mark(at, wide);
        }
        let others: usize = (2..self.names.len()).filter(|one| !takes(&self.names[*one])).map(|one| counts[one]).sum();
        let mut out = String::new();
        if counts[usize::from(UNSAVED)] > 0 {
            out.push_str(&format!("{} cells are in chunks that aren't saved yet (shown as ?).\n", counts[usize::from(UNSAVED)]));
        }
        if order.is_empty() {
            out.push_str("No matching blocks here.\n");
        } else {
            out.push_str("Blocks (mark, state, count). A property that isn't written has its default value, e.g. a shaft without an axis stands upright (y):\n");
            let mut left = order.len();
            for one in &order {
                if out.len() > MOST_LEGEND {
                    out.push_str(&format!("{left} rarer states not listed; read a smaller area or use `match`.\n"));
                    break;
                }
                out.push_str(&format!("{} {} x{}\n", marks[*one], self.names[*one], counts[*one]));
                left -= 1;
            }
        }
        if others > 0 {
            out.push_str(&format!("{} other blocks x{others}\n", "#".repeat(wide)));
        }
        out.push_str(&self.data_text(&takes));
        if layers && !order.is_empty() {
            self.draw(&marks, &takes, &mut out);
        }
        out
    }

    fn data_text(&self, takes: &dyn Fn(&str) -> bool) -> String {
        let mut nets: BTreeMap<i64, Net> = BTreeMap::new();
        let mut groups: BTreeMap<(String, String), Vec<[i32; 3]>> = BTreeMap::new();
        for one in &self.holders {
            let mut data = one.data.clone();
            for key in OWN {
                data.remove(key);
            }
            let mut words = Vec::new();
            let net = data.remove("Network").and_then(|net| match net {
                Value::Compound(map) => Some(map),
                _ => None,
            });
            let speed = data.contains_key("Speed").then(|| number(as_f64(data.get("Speed"))));
            if net.is_some() || speed.is_some() {
                data.remove("Speed");
                data.remove("Source");
                data.remove("NeedsSpeedUpdate");
                words.push(format!("speed {} RPM", speed.clone().unwrap_or_else(|| "0".into())));
            }
            if let Some(map) = net {
                let id = as_i64(map.get("Id"));
                let row = nets.entry(id).or_insert_with(|| Net { here: 0, size: 0, stress: 0.0, capacity: 0.0, speeds: BTreeSet::new() });
                row.here += 1;
                row.size = row.size.max(as_i64(map.get("Size")));
                row.stress = row.stress.max(as_f64(map.get("Stress")));
                row.capacity = row.capacity.max(as_f64(map.get("Capacity")));
                row.speeds.extend(speed);
                words.push(format!("network {id}"));
                for (key, say) in [("AddedStress", "uses stress"), ("AddedCapacity", "gives capacity")] {
                    let value = as_f64(map.get(key));
                    if value != 0.0 {
                        words.push(format!("{say} {} per RPM", number(value)));
                    }
                }
            }
            if !takes(&one.id) && !takes(&self.names[usize::from(self.cell(one.at[0], one.at[1], one.at[2]))]) {
                continue;
            }
            if !data.is_empty() {
                words.push(brief(&Value::Compound(data), 0));
            }
            groups.entry((one.id.clone(), cut(&words.join(", "), MOST_ONE))).or_default().push(one.at);
        }
        let mut out = String::new();
        if !nets.is_empty() {
            out.push_str("\nCreate rotation networks (an overstressed network stands still, whatever speed its blocks show):\n");
            for (id, net) in &nets {
                let state = if net.stress > net.capacity { " OVERSTRESSED" } else { "" };
                let speeds: Vec<&str> = net.speeds.iter().map(String::as_str).collect();
                out.push_str(&format!(
                    "network {id}: stress {} of {}{state}, {} blocks ({} in this area), speeds {}\n",
                    number(net.stress),
                    number(net.capacity),
                    net.size,
                    net.here,
                    if speeds.is_empty() { "0".into() } else { speeds.join(" / ") }
                ));
            }
        }
        if groups.is_empty() {
            return out;
        }
        out.push_str("\nBlock data (same data grouped):\n");
        let mut left = groups.len();
        for ((id, words), spots) in groups {
            if out.len() > MOST_DATA {
                out.push_str(&format!("{left} more groups not listed; read a smaller area or use `match`.\n"));
                break;
            }
            let places: Vec<String> = spots.iter().take(MOST_SPOTS).map(|[x, y, z]| format!("{x} {y} {z}")).collect();
            let more = if spots.len() > MOST_SPOTS { format!(" and {} more", spots.len() - MOST_SPOTS) } else { String::new() };
            let gap = if words.is_empty() { "" } else { ": " };
            out.push_str(&format!("{id}{gap}{words} | at {}{more}\n", places.join("; ")));
            left -= 1;
        }
        out
    }

    fn draw(&self, marks: &[String], takes: &dyn Fn(&str) -> bool, out: &mut String) {
        let b = self.bounds;
        let shown = |cell: u16| cell > UNSAVED && takes(&self.names[usize::from(cell)]);
        out.push_str(
            "\nLayers from the bottom up, each cut to the part with matching blocks. A layer says at which x its first mark is; x grows to the right (east), z grows downwards (south). Layers without matching blocks are left out.\n",
        );
        let mut last: Option<(i32, String)> = None;
        for y in b.y0..=b.y1 {
            let (mut x0, mut x1, mut z0, mut z1) = (b.x1, b.x0, b.z1, b.z0);
            for z in b.z0..=b.z1 {
                for x in (b.x0..=b.x1).filter(|x| shown(self.cell(*x, y, z))) {
                    (x0, x1, z0, z1) = (x0.min(x), x1.max(x), z0.min(z), z1.max(z));
                }
            }
            if x0 > x1 {
                continue;
            }
            let rows: Vec<String> = (z0..=z1)
                .map(|z| {
                    let row: String = (x0..=x1).map(|x| marks[usize::from(self.cell(x, y, z))].as_str()).collect();
                    format!("z={z} {row}")
                })
                .collect();
            let drawn = format!("from x={x0}:\n{}", rows.join("\n"));
            if let Some((same, _)) = last.as_ref().filter(|(_, was)| *was == drawn) {
                out.push_str(&format!("y={y}: same as y={same}\n"));
                continue;
            }
            if out.len() + drawn.len() > MOST_TEXT && last.is_some() {
                out.push_str(&format!("Stopped before y={y}, the answer is full. Call again with y1={y} for the rest.\n"));
                return;
            }
            out.push_str(&format!("y={y} {drawn}\n"));
            last = Some((y, drawn));
        }
    }
}

fn mark(at: usize, wide: usize) -> String {
    let one = |at: usize| char::from(MARKS[at % MARKS.len()]);
    if wide == 1 {
        one(at).to_string()
    } else {
        format!("{}{}", one(at / MARKS.len()), one(at))
    }
}

pub(super) fn number(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    format!("{}", if rounded == 0.0 { 0.0 } else { rounded })
}

fn cut(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    format!("{}...", text.chars().take(most).collect::<String>())
}

fn numbers(values: impl ExactSizeIterator<Item = i64>) -> String {
    if values.len() > 8 {
        return format!("[{} numbers]", values.len());
    }
    format!("[{}]", values.map(|one| one.to_string()).collect::<Vec<_>>().join(","))
}

fn brief(value: &Value, depth: u8) -> String {
    match value {
        Value::Byte(_) | Value::Short(_) | Value::Int(_) | Value::Long(_) => as_i64(Some(value)).to_string(),
        Value::Float(_) | Value::Double(_) => number(as_f64(Some(value))),
        Value::String(text) => cut(text, 100),
        Value::ByteArray(list) => numbers(list.iter().map(|one| i64::from(*one))),
        Value::IntArray(list) => numbers(list.iter().map(|one| i64::from(*one))),
        Value::LongArray(list) => numbers(list.iter().copied()),
        Value::List(list) if depth > 5 => format!("[{} entries]", list.len()),
        Value::List(list) => {
            let shown: Vec<String> = list.iter().take(9).map(|one| brief(one, depth + 1)).collect();
            let more = if list.len() > 9 { format!(",+{}", list.len() - 9) } else { String::new() };
            format!("[{}{more}]", shown.join(","))
        }
        Value::Compound(_) if depth > 5 => "{...}".into(),
        Value::Compound(map) => {
            let mut rows: Vec<(&String, &Value)> = map.iter().filter(|(_, one)| !is_empty(one)).collect();
            rows.sort_by_key(|(key, _)| key.as_str());
            format!("{{{}}}", rows.iter().map(|(key, one)| format!("{key}:{}", brief(one, depth + 1))).collect::<Vec<_>>().join(","))
        }
    }
}

fn is_empty(value: &Value) -> bool {
    match value {
        Value::List(list) => list.is_empty(),
        Value::String(text) => text.is_empty(),
        _ => compound(value).is_some_and(HashMap::is_empty),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fastnbt::LongArray;
    use std::io::Write;

    fn map(rows: Vec<(&str, Value)>) -> Value {
        Value::Compound(rows.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    fn text(value: &str) -> Value {
        Value::String(value.into())
    }

    fn shaft(x: i32, stress: f32) -> Value {
        let net = map(vec![
            ("Id", Value::Long(77)),
            ("Stress", Value::Float(stress)),
            ("Capacity", Value::Float(256.0)),
            ("Size", Value::Int(9)),
        ]);
        map(vec![
            ("id", text("create:shaft")),
            ("x", Value::Int(x)),
            ("y", Value::Int(1)),
            ("z", Value::Int(0)),
            ("Speed", Value::Float(-32.0)),
            ("Network", net),
        ])
    }

    fn region(stress: f32) -> Vec<u8> {
        let palette = Value::List(vec![
            map(vec![("Name", text("minecraft:air"))]),
            map(vec![("Name", text("create:shaft")), ("Properties", map(vec![("axis", text("x")), ("waterlogged", text("false"))]))]),
            map(vec![("Name", text("minecraft:redstone_wire")), ("Properties", map(vec![("power", text("7"))]))]),
        ]);
        let mut data = vec![0i64; 256];
        for (x, y, id) in [(1usize, 1usize, 1i64), (2, 1, 1), (3, 2, 2)] {
            let at = y * 256 + x;
            data[at / 16] |= id << ((at % 16) * 4);
        }
        let states = map(vec![("palette", palette), ("data", Value::LongArray(LongArray::new(data)))]);
        let chest = map(vec![
            ("id", text("minecraft:chest")),
            ("x", Value::Int(3)),
            ("y", Value::Int(2)),
            ("z", Value::Int(0)),
            ("Items", Value::List(vec![map(vec![("id", text("minecraft:dirt")), ("count", Value::Int(5))])])),
        ]);
        let root = map(vec![
            ("sections", Value::List(vec![map(vec![("Y", Value::Byte(0)), ("block_states", states)])])),
            ("block_entities", Value::List(vec![shaft(1, stress), shaft(2, stress), chest])),
        ]);
        let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        packed.write_all(&fastnbt::to_bytes(&root).unwrap()).unwrap();
        let body = packed.finish().unwrap();
        let mut out = vec![0u8; 8192];
        out[2] = 2;
        out[3] = 1;
        out.extend(((body.len() + 1) as u32).to_be_bytes());
        out.push(2);
        out.extend(body);
        out.resize(12_288, 0);
        out
    }

    fn read(stress: f32) -> Structure {
        Structure::read(Bounds::fit(0, 0, 0, 19, 5, 1), &[((0, 0), Some(region(stress)))])
    }

    #[test]
    fn draws_layers_with_full_states() {
        let said = read(100.0).text("", true);
        assert!(said.contains("A create:shaft[axis=x] x2"), "{said}");
        assert!(said.contains("B minecraft:redstone_wire[power=7] x1"), "{said}");
        assert!(said.contains("y=1 from x=1:\nz=0 AA\ny=2 from x=3:\nz=0 B"), "{said}");
        assert!(said.contains("48 cells are in chunks"), "{said}");
        assert!(said.contains("minecraft:chest: {Items:[{count:5,id:minecraft:dirt}]} | at 3 2 0"), "{said}");
        assert!(said.contains("create:shaft: speed -32 RPM, network 77 | at 1 1 0; 2 1 0"), "{said}");
        assert!(!read(100.0).text("", false).contains("Layers"));
    }

    #[test]
    fn tells_an_overstressed_network() {
        assert!(read(300.0).text("", false).contains("network 77: stress 300 of 256 OVERSTRESSED, 9 blocks (2 in this area), speeds -32"));
        assert!(!read(256.0).text("", false).contains("256 OVERSTRESSED"));
    }

    #[test]
    #[ignore]
    fn reads_a_real_region() {
        let spot: Vec<i32> = std::env::var("STRUCTURE_BOX").unwrap().split(',').map(|one| one.parse().unwrap()).collect();
        let bounds = Bounds::fit(spot[0], spot[1], spot[2], spot[3], spot[4], spot[5]);
        let folder = std::env::var("STRUCTURE_REGIONS").unwrap();
        let regions: Vec<RegionBytes> =
            bounds.regions().into_iter().map(|(x, z)| ((x, z), std::fs::read(format!("{folder}/r.{x}.{z}.mca")).ok())).collect();
        println!("{}", Structure::read(bounds, &regions).text(&std::env::var("STRUCTURE_MATCH").unwrap_or_default(), true));
    }

    #[test]
    fn keeps_to_the_asked_blocks() {
        let said = read(1.0).text("shaft", true);
        assert!(said.contains("# other blocks x1") && !said.contains("minecraft:chest"), "{said}");
        assert!(read(1.0).text("diamond", true).contains("No matching blocks"));
    }
}
