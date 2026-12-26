use serde::Serialize;

#[derive(Clone, Debug, Default, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PregenArea {
    pub x: i32,
    pub z: i32,
    pub rx: u32,
    pub rz: u32,
    pub round: bool,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PregenProgress {
    pub world: String,
    pub state: String,
    pub percent: f64,
    pub chunks: u64,
    pub eta: String,
    pub rate: f64,
    pub at: u64,
    pub current: Option<[i32; 2]>,
    pub area: Option<PregenArea>,
}

#[derive(serde::Deserialize)]
struct Held {
    world: String,
    x: i32,
    z: i32,
    rx: u32,
    rz: u32,
    round: bool,
    before: u64,
    total: u64,
    going: bool,
}

pub fn read_held(text: &str, now: u64) -> Option<PregenProgress> {
    let held: Held = serde_json::from_str(text).ok()?;
    Some(PregenProgress {
        world: held.world,
        state: if held.going { "running" } else { "paused" }.into(),
        percent: held.before as f64 * 100.0 / held.total.max(1) as f64,
        chunks: held.before,
        at: now,
        area: Some(PregenArea { x: held.x, z: held.z, rx: held.rx, rz: held.rz, round: held.round }),
        ..Default::default()
    })
}

fn area_of(line: &str) -> Option<PregenArea> {
    let mut parts = after(line, "Area:")?.split_whitespace();
    Some(PregenArea {
        x: parts.next()?.parse().ok()?,
        z: parts.next()?.parse().ok()?,
        rx: parts.next()?.parse().ok()?,
        rz: parts.next()?.parse().ok()?,
        round: parts.next()? == "circle",
    })
}

fn chunk_of(line: &str) -> Option<[i32; 2]> {
    let mut parts = after(line, "Current:")?.split(',').map(|one| one.split_whitespace().next().and_then(|one| one.parse().ok()));
    Some([parts.next()??, parts.next()??])
}

fn after<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let at = line.find(key)? + key.len();
    Some(line[at..].trim_start())
}

fn number(text: &str) -> Option<f64> {
    let digits: String =
        text.chars().take_while(|one| one.is_ascii_digit() || *one == '.' || *one == ',').filter(|one| *one != ',').collect();
    digits.parse().ok()
}

fn world_of(line: &str, verb: &str) -> Option<String> {
    let word = after(line, verb)?.split_whitespace().next()?;
    Some(word.trim_end_matches(['.', ',']).to_string())
}

pub fn read_line(line: &str, now: u64) -> Option<PregenProgress> {
    if line.contains('<') {
        return None;
    }
    let states = [
        ("Pregen running for ", "running"),
        ("Pregen finished for ", "finished"),
        ("Pregen paused for ", "paused"),
        ("Pregen cancelled for ", "cancelled"),
    ];
    let (verb, state) = states.iter().find(|(verb, _)| line.contains(verb))?;
    let mut out =
        PregenProgress { world: world_of(line, verb)?, state: (*state).to_string(), at: now, area: area_of(line), ..Default::default() };
    if let Some(rest) = after(line, "Processed:") {
        out.chunks = number(rest).unwrap_or(0.0) as u64;
    }
    if let Some(open) = line.find("chunks (") {
        out.percent = number(&line[open + 8..]).unwrap_or(0.0);
    }
    if let Some(rest) = after(line, "ETA:") {
        out.eta = rest.split(',').next().unwrap_or("").trim().to_string();
    }
    if let Some(rest) = after(line, "Rate:") {
        out.rate = number(rest).unwrap_or(0.0);
    }
    out.current = chunk_of(line);
    Some(out)
}

pub const FIRST_ADDON: u32 = 55;
pub const WORLDS: [&str; 3] = ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_progress_lines() {
        let line = "[12:00:01 INFO]: [Monolab] Pregen running for minecraft:overworld. Processed: 2304 chunks (14.40%), ETA: 0:00:59, Rate: 214.8 cps, Current: -13, 6, Area: 5 -9 100 200 circle";
        let one = read_line(line, 5).unwrap();
        assert_eq!((one.world.as_str(), one.state.as_str(), one.chunks), ("minecraft:overworld", "running", 2304));
        assert!((one.percent - 14.4).abs() < 0.001 && (one.rate - 214.8).abs() < 0.001);
        assert_eq!(one.eta, "0:00:59");
        assert_eq!(one.current, Some([-13, 6]));
        assert_eq!(one.area, Some(PregenArea { x: 5, z: -9, rx: 100, rz: 200, round: true }));
        assert_eq!(read_line("[Monolab] Pregen cancelled for minecraft:the_nether.", 7).unwrap().world, "minecraft:the_nether");
        assert_eq!(
            read_line("[Monolab] Pregen paused for minecraft:the_end. Processed: 0 chunks (0.00%), Area: 0 0 64 64 square", 7)
                .unwrap()
                .state,
            "paused"
        );
        assert!(read_line("[12:00:01 INFO]: Done (3.2s)!", 1).is_none());
        assert!(read_line("<Someone> Pregen running for minecraft:overworld.", 1).is_none());
    }

    #[test]
    fn reads_the_kept_task() {
        let text =
            r#"{"world":"minecraft:overworld","x":0,"z":0,"rx":64,"rz":64,"round":false,"ring":1,"before":25,"total":100,"going":false}"#;
        let one = read_held(text, 3).unwrap();
        assert_eq!((one.state.as_str(), one.chunks, one.percent), ("paused", 25, 25.0));
        assert!(read_held("{}", 3).is_none());
    }
}
