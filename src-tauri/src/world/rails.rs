use std::collections::HashMap;

use fastnbt::Value;

use super::createparts::{Move, Part};

type Spot = [f64; 3];

const MOST_CURVES: usize = 3;
const MOST_LINKS: usize = 16;
const NUMBERS: usize = 18;
const FINE: f64 = 1000.0;
const CURVE: &str = "rail.";
const LINKS: &str = "links.";
const LIFT: f64 = 3.0 / 16.0;
const RAIL: f64 = 0.965;
const NARROW: f64 = 0.527;
const BROAD: f64 = 1.465;
const LONGEST: f64 = 256.0;
const SINK: f64 = -2.0 - 1.0 / 16.0;
const FAR_CHAIN: usize = 48;
const RADIUS: f32 = 1.5;
const CORNER: [f32; 3] = [0.0; 3];
const MIDDLE: [f32; 3] = [8.0; 3];

fn leaves(value: &Value, out: &mut Vec<f64>) {
    match value {
        Value::List(list) => list.iter().for_each(|one| leaves(one, out)),
        Value::IntArray(list) => out.extend(list.iter().map(|one| f64::from(*one))),
        Value::Compound(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            keys.into_iter().for_each(|key| leaves(&map[key], out));
        }
        _ => out.extend(value.as_f64()),
    }
}

fn safe(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 60
        && name.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || matches!(one, b'_' | b'/'))
}

fn curve(value: &Value) -> Option<String> {
    let Value::Compound(map) = value else { return None };
    let yes = |key: &str| map.get(key).and_then(Value::as_i64).unwrap_or(0) != 0;
    if !yes("Primary") {
        return None;
    }
    let mut all = Vec::new();
    for key in ["Starts", "Axes", "Normals"] {
        let mut own = Vec::new();
        leaves(map.get(key)?, &mut own);
        if own.len() != 6 || own.iter().any(|one| !one.is_finite() || one.abs() > LONGEST) {
            return None;
        }
        all.extend(own);
    }
    let material = match map.get("Material") {
        Some(Value::String(one)) => one.as_str(),
        _ => "create:andesite",
    };
    let (space, name) = material.split_once(':').unwrap_or(("create", material));
    let (space, name) = if safe(space) && safe(name) { (space, name) } else { ("create", "andesite") };
    let numbers: Vec<String> = all.iter().map(|one| ((one * FINE).round() as i64).to_string()).collect();
    Some(format!("{CURVE}{}.{space}.{name}.{}", u8::from(yes("Girder")), numbers.join("_")))
}

pub fn joined(block: &str, connections: &Value) -> Option<String> {
    let Value::List(list) = connections else { return None };
    if block == "create:chain_conveyor" {
        let mut all = Vec::new();
        leaves(connections, &mut all);
        if all.is_empty() || !all.len().is_multiple_of(3) || all.iter().any(|one| one.abs() > LONGEST) {
            return None;
        }
        let ends: Vec<String> =
            all.as_chunks::<3>().0.iter().take(MOST_LINKS).map(|one| one.map(|at| (at as i64).to_string()).join("_")).collect();
        return Some(format!("{LINKS}{}", ends.join(".")));
    }
    let curves: Vec<String> = list.iter().filter_map(curve).take(MOST_CURVES).collect();
    (!curves.is_empty()).then(|| curves.join(".."))
}

pub fn parts(deco: &str) -> Option<Vec<Part>> {
    if let Some(rest) = deco.strip_prefix(LINKS) {
        return Some(
            rest.split('.')
                .filter_map(|one| {
                    let all: Vec<f64> = one.split('_').filter_map(|at| at.parse().ok()).collect();
                    <[f64; 3]>::try_from(all).ok()
                })
                .flat_map(chain)
                .collect(),
        );
    }
    if !deco.starts_with(CURVE) {
        return None;
    }
    Some(deco.split("..").filter_map(bend).flatten().collect())
}

fn add(a: Spot, b: Spot) -> Spot {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn times(a: Spot, by: f64) -> Spot {
    a.map(|one| one * by)
}

fn less(a: Spot, b: Spot) -> Spot {
    add(a, times(b, -1.0))
}

fn dot(a: Spot, b: Spot) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Spot, b: Spot) -> Spot {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn long(a: Spot) -> f64 {
    dot(a, a).sqrt()
}

fn unit(a: Spot) -> Spot {
    let size = long(a);
    if size < 1e-6 {
        [0.0; 3]
    } else {
        times(a, 1.0 / size)
    }
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-3
}

fn meet(from: Spot, to: Spot, a: Spot, b: Spot) -> Option<[f64; 2]> {
    let gap = less(to, from);
    let across = a[0] * b[2] - a[2] * b[0];
    if near(across, 0.0) {
        return None;
    }
    Some([(gap[0] * b[2] - gap[2] * b[0]) / across, (gap[0] * a[2] - gap[2] * a[0]) / across])
}

struct Curve {
    ends: [Spot; 2],
    pulls: [Spot; 2],
    normals: [Spot; 2],
}

impl Curve {
    fn new(ends: [Spot; 2], axes: [Spot; 2], normals: [Spot; 2]) -> Self {
        let axes = axes.map(unit);
        let reach = handle(ends, axes);
        Self { ends, pulls: [0, 1].map(|at| add(ends[at], times(axes[at], reach))), normals }
    }

    fn spot(&self, t: f64) -> Spot {
        let u = 1.0 - t;
        let near = add(times(self.ends[0], u * u * u), times(self.pulls[0], 3.0 * u * u * t));
        add(near, add(times(self.pulls[1], 3.0 * u * t * t), times(self.ends[1], t * t * t)))
    }

    fn way(&self, t: f64) -> Spot {
        let u = 1.0 - t;
        let first = times(less(self.pulls[0], self.ends[0]), u * u);
        let second = times(less(self.pulls[1], self.pulls[0]), 2.0 * u * t);
        unit(add(add(first, second), times(less(self.ends[1], self.pulls[1]), t * t)))
    }

    fn up(&self, t: f64) -> Spot {
        let angle = dot(self.normals[0], self.normals[1]).clamp(-1.0, 1.0).acos();
        if angle < 1e-3 {
            return self.normals[0];
        }
        let part = |by: f64| (by * angle).sin() / angle.sin();
        add(times(self.normals[0], part(1.0 - t)), times(self.normals[1], part(t)))
    }

    fn steps(&self) -> Vec<f64> {
        let walk = |count: usize| {
            let mut last = self.ends[0];
            (0..=count).scan(0.0, move |far, at| {
                let spot = self.spot(at as f64 / count as f64);
                *far += long(less(spot, last));
                last = spot;
                Some(*far)
            })
        };
        let whole = walk(16).last().unwrap_or(0.0);
        let count = ((whole * 2.0) as usize).clamp(1, 512);
        let far: Vec<f64> = walk(count).collect();
        (0..=count)
            .map(|at| {
                let t = at as f64 / count as f64;
                match at {
                    0 => 0.0,
                    _ if at == count => 1.0,
                    _ => (t * t * whole / far[at].max(1e-6)).clamp(0.0, 1.0),
                }
            })
            .collect()
    }
}

fn handle(ends: [Spot; 2], axes: [Spot; 2]) -> f64 {
    let sides = axes.map(|one| cross(one, [0.0, 1.0, 0.0]));
    let round = std::f64::consts::TAU;
    let away = long(less(ends[1], ends[0])) / 3.0;
    let mut angle = ((-axes[1][2]).atan2(-axes[1][0]) - axes[0][2].atan2(axes[0][0]) + round) % round;
    if (round - angle).abs() < angle.abs() {
        angle = round - angle;
    }
    if near(angle, 0.0) {
        if let Some([t, u]) = meet(ends[0], ends[1], axes[0], sides[1]) {
            let (low, high) = (t.abs().min(u.abs()), t.abs().max(u.abs()));
            if low > 1.2 && high / low > 1.0 && high / low < 3.0 {
                return high - low;
            }
        }
        return away;
    }
    let factor = 4.0 / 3.0 * (std::f64::consts::PI / (2.0 * round / angle)).tan();
    let Some([_, radius]) = meet(ends[0], ends[1], sides[0], sides[1]) else { return away };
    let reach = radius.abs() * factor;
    if near(reach, 0.0) {
        1.0
    } else {
        reach
    }
}

fn angles(side: Spot, way: Spot) -> [f64; 3] {
    let flat = way[0].hypot(way[2]);
    let yaw = way[0].atan2(way[2]);
    let pitch = flat.atan2(way[1]) - std::f64::consts::FRAC_PI_2;
    let tilted = [0.0, pitch.cos(), pitch.sin()];
    let up = [tilted[2] * yaw.sin(), tilted[1], tilted[2] * yaw.cos()];
    let lean = dot(up, side);
    let sign = if lean.abs() < 1e-9 { 1.0 } else { lean.signum() };
    let roll = dot(unit(cross(way, side)), up).clamp(-1.0, 1.0).acos() * sign;
    [pitch, yaw, roll].map(f64::to_degrees)
}

fn laid(model: String, from: Spot, side: Spot, way: Spot, then: Vec<Move>) -> Part {
    let [pitch, yaw, roll] = angles(side, way).map(|one| one as f32);
    let mut moves = vec![
        Move::Shift(from.map(|one| (one * 16.0) as f32)),
        Move::Spin(1, yaw, CORNER),
        Move::Spin(0, pitch, CORNER),
        Move::Spin(2, roll, CORNER),
    ];
    moves.extend(then);
    Part::of(model, moves)
}

fn bend(deco: &str) -> Option<Vec<Part>> {
    let mut fields = deco.strip_prefix(CURVE)?.split('.');
    let girder = fields.next()? == "1";
    let (space, name) = (fields.next()?, fields.next()?);
    let all: Vec<f64> = fields.next()?.split('_').filter_map(|one| one.parse::<f64>().ok()).map(|one| one / FINE).collect();
    if all.len() != NUMBERS {
        return None;
    }
    let spot = |at: usize| [all[at * 3], all[at * 3 + 1], all[at * 3 + 2]];
    let lift = |one: Spot| add(one, [0.0, LIFT, 0.0]);
    let curve = Curve::new([lift(spot(0)), lift(spot(1))], [spot(2), spot(3)], [spot(4), spot(5)]);
    let folder = if space == "create" { "create:block/track".to_string() } else { format!("{space}:block/track/{name}") };
    let apart = match name {
        _ if name.ends_with("_narrow") => NARROW,
        _ if name.ends_with("_wide") => BROAD,
        _ => RAIL,
    };
    let steps = curve.steps();
    let mut out = Vec::new();
    let mut last: Option<[Spot; 4]> = None;
    for (at, t) in steps.iter().enumerate() {
        let (middle, way) = (curve.spot(*t), curve.way(*t));
        let side = unit(cross(curve.up(*t), way));
        let over = cross(way, side);
        let rails = [1.0, -1.0].map(|by| add(middle, times(side, apart * by)));
        let beams = [1.0, -1.0].map(|by| add(add(middle, times(side, by)), times(over, -0.5)));
        let now = [rails[0], rails[1], beams[0], beams[1]];
        let Some(was) = last.replace(now) else { continue };
        let end = at + 1 == steps.len();
        let from = times(add(was[0], was[1]), 0.5);
        let sink = SINK as f32;
        out.push(laid(format!("{folder}/tie"), from, side, less(middle, from), vec![Move::Shift([-8.0, sink, 0.0])]));
        for (rail, half) in ["left", "right"].iter().enumerate() {
            let gap = less(now[rail], was[rail]);
            let far = (long(gap) * if end { 2.2 } else { 2.1 }) as f32;
            let then = vec![Move::Shift([0.0, sink, -0.5]), Move::Stretch([1.0, 1.0, far])];
            out.push(laid(format!("{folder}/segment_{half}"), was[rail], side, gap, then));
        }
        if !girder {
            continue;
        }
        let nudge = 2.0 + if at % 2 == 0 { 1.0 } else { -1.0 } / 128.0 - 1.0 / 64.0;
        for beam in 2..4 {
            let gap = less(now[beam], was[beam]);
            let far = (long(gap) * if end { 2.3 } else { 2.2 }) as f32;
            for (piece, drop) in [("top", 0.0), ("middle", -5.0 / 16.0), ("bottom", -10.0 / 16.0)] {
                let from = add(was[beam], times(over, drop));
                let then = vec![Move::Shift([0.0, nudge, -0.5]), Move::Stretch([1.0, 1.0, far])];
                out.push(laid(format!("create:block/metal_girder/segment_{piece}"), from, side, gap, then));
            }
        }
    }
    Some(out)
}

fn chain(to: Spot) -> Vec<Part> {
    let ring = |degrees: f64| {
        let angle = degrees.to_radians();
        [1.25 * angle.sin(), 6.0 / 16.0, 1.25 * angle.cos()]
    };
    let towards = to[0].atan2(to[2]).to_degrees();
    let start = add([0.5, 0.0, 0.5], ring(towards - 35.0));
    let end = add(add([0.5, 0.0, 0.5], to), ring(towards + 215.0));
    let gap = less(end, start);
    let yaw = gap[0].atan2(gap[2]).to_degrees() as f32;
    let pitch = gap[1].atan2(gap[0].hypot(gap[2])).to_degrees() as f32;
    let mut out = vec![Part::of("create:block/chain_conveyor/guard".into(), vec![Move::Spin(1, yaw, MIDDLE)])];
    let far = long(gap);
    let count = (far.ceil() as usize).clamp(1, FAR_CHAIN);
    let each = (far / count as f64 * 16.0) as f32;
    let moves = |at: usize| {
        vec![
            Move::Shift(start.map(|one| (one * 16.0) as f32)),
            Move::Spin(1, yaw, CORNER),
            Move::Spin(0, 90.0 - pitch, CORNER),
            Move::Spin(1, 45.0, CORNER),
            Move::Shift([0.0, each * at as f32, 0.0]),
        ]
    };
    out.extend((0..count).map(|at| Part { links: Some([RADIUS, each]), ..Part::of(String::new(), moves(at)) }));
    out
}

pub fn link_faces([wide, tall]: [f32; 2]) -> Vec<([[f32; 3]; 4], [f32; 8])> {
    let sheet = |a: [f32; 2], b: [f32; 2], u: f32| {
        let points = [[a[0], tall, a[1]], [b[0], tall, b[1]], [a[0], 0.0, a[1]], [b[0], 0.0, b[1]]];
        let (left, right) = (u / 16.0, (u + 3.0) / 16.0);
        (points, [left, 0.0, right, 0.0, left, 1.0, right, 1.0])
    };
    let (front, back, right, left) = ([0.0, wide], [0.0, -wide], [wide, 0.0], [-wide, 0.0]);
    vec![sheet(front, back, 0.0), sheet(back, front, 0.0), sheet(right, left, 3.0), sheet(left, right, 3.0)]
}

pub fn panels(slots: [Option<&Value>; 4], restocker: bool) -> Option<String> {
    if slots.iter().all(Option::is_none) {
        return None;
    }
    let one = |slot: &Option<&Value>| match slot {
        Some(Value::Compound(map)) if amount(map) > 0 => '2',
        Some(_) => '1',
        None => '0',
    };
    Some(format!("panels.{}{}", if restocker { 'r' } else { 'n' }, slots.iter().map(one).collect::<String>()))
}

fn amount(map: &HashMap<String, Value>) -> i64 {
    map.get("FilterAmount").and_then(Value::as_i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(all: &[f64]) -> Value {
        Value::List(all.as_chunks::<3>().0.iter().map(|one| Value::List(one.iter().map(|at| Value::Double(*at)).collect())).collect())
    }

    fn turn(primary: bool, girder: bool) -> Value {
        Value::Compound(HashMap::from([
            ("Primary".to_string(), Value::Byte(i8::from(primary))),
            ("Girder".to_string(), Value::Byte(i8::from(girder))),
            ("Material".to_string(), Value::String("create:andesite".into())),
            ("Starts".to_string(), list(&[0.5, 0.0, 1.0, 8.0, 0.0, 8.5])),
            ("Axes".to_string(), list(&[0.0, 0.0, 1.0, -1.0, 0.0, 0.0])),
            ("Normals".to_string(), list(&[0.0, 1.0, 0.0, 0.0, 1.0, 0.0])),
        ]))
    }

    fn put(part: &Part, point: [f32; 3]) -> [f32; 3] {
        part.moves.iter().rev().fold(point, |at, one| one.put(at))
    }

    #[test]
    fn keeps_the_curve_in_the_name() {
        let deco = joined("create:track", &Value::List(vec![turn(true, false), turn(false, false)])).unwrap();
        assert_eq!(deco, "rail.0.create.andesite.500_0_1000_8000_0_8500_0_0_1000_-1000_0_0_0_1000_0_0_1000_0");
        assert_eq!(joined("create:track", &Value::List(vec![turn(false, false)])), None);
        assert_eq!(joined("create:track", &Value::List(vec![])), None);
    }

    #[test]
    fn lays_ties_along_the_curve() {
        let deco = joined("create:track", &Value::List(vec![turn(true, false)])).unwrap();
        let parts = parts(&deco).unwrap();
        let ties: Vec<[f32; 3]> = parts.iter().filter(|one| one.model.ends_with("/tie")).map(|one| put(one, [8.0, 0.0, 0.0])).collect();
        assert!((20..=26).contains(&ties.len()), "{}", ties.len());
        assert!((ties[0][0] - 8.0).abs() < 0.1 && (ties[0][2] - 16.0).abs() < 0.1, "{:?}", ties[0]);
        let center = [128.0, 16.0];
        for tie in &ties {
            let far = (tie[0] - center[0]).hypot(tie[2] - center[1]);
            assert!((far - 120.0).abs() < 1.0, "{tie:?} {far}");
        }
        for pair in ties.windows(2) {
            let step = (pair[1][0] - pair[0][0]).hypot(pair[1][2] - pair[0][2]);
            assert!((6.5..9.5).contains(&step), "{step}");
        }
        let across = |part: &Part| {
            let (a, b) = (put(part, [0.0, 0.0, 0.0]), put(part, [16.0, 0.0, 0.0]));
            [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
        };
        let first = across(&parts[0]);
        assert!(first[0].abs() > 15.5 && first[1].abs() < 0.1, "{first:?}");
    }

    #[test]
    fn hangs_beams_under_a_girder_curve() {
        let deco = joined("create:track", &Value::List(vec![turn(true, true)])).unwrap();
        let parts = parts(&deco).unwrap();
        let beams: Vec<&Part> = parts.iter().filter(|one| one.model.contains("metal_girder")).collect();
        let ties = parts.iter().filter(|one| one.model.ends_with("/tie")).count();
        assert_eq!(beams.len(), ties * 6);
        assert!(beams.iter().all(|one| put(one, CORNER)[1] < 0.0));
    }

    #[test]
    fn stretches_chains_between_conveyors() {
        let to = Value::List(vec![Value::IntArray(fastnbt::IntArray::new(vec![10, 4, 0]))]);
        let deco = joined("create:chain_conveyor", &to).unwrap();
        assert_eq!(deco, "links.10_4_0");
        let parts = parts(&deco).unwrap();
        assert!(parts[0].model.ends_with("/guard"));
        let last = parts.last().unwrap();
        let end = put(last, [0.0, last.links.unwrap()[1], 0.0]);
        let middle = [168.0, 70.0, 8.0];
        let gap = (end[0] - middle[0]).hypot(end[2] - middle[2]);
        assert!((gap - 20.0).abs() < 0.1 && (end[1] - middle[1]).abs() < 0.1, "{end:?}");
    }

    #[test]
    fn tells_which_panels_are_there() {
        let made = |amount: i32| Value::Compound(HashMap::from([("FilterAmount".to_string(), Value::Int(amount))]));
        let (idle, busy) = (made(0), made(64));
        assert_eq!(panels([None, Some(&idle), None, Some(&busy)], true).as_deref(), Some("panels.r0102"));
        assert_eq!(panels([None; 4], false), None);
    }
}
