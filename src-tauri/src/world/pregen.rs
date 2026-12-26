use serde::Serialize;

#[derive(Clone, Debug, Default, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChunkyArea {
    pub x: i32,
    pub z: i32,
    pub rx: u32,
    pub rz: u32,
    pub round: bool,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChunkyProgress {
    pub world: String,
    pub state: String,
    pub percent: f64,
    pub chunks: u64,
    pub eta: String,
    pub rate: f64,
    pub at: u64,
    pub current: Option<[i32; 2]>,
    pub area: Option<ChunkyArea>,
}

fn realm_of(world: &str) -> &str {
    if world.ends_with("nether") {
        "nether"
    } else if world.ends_with("the_end") {
        "end"
    } else {
        "overworld"
    }
}

fn same_world(one: &str, other: &str) -> bool {
    one == other || ((one.starts_with("minecraft:") || other.starts_with("minecraft:")) && realm_of(one) == realm_of(other))
}

impl ChunkyProgress {
    pub fn after(mut self, old: Option<&ChunkyProgress>) -> ChunkyProgress {
        if let Some(old) = old.filter(|old| same_world(&old.world, &self.world)) {
            self.area = self.area.or_else(|| old.area.clone());
            self.current = self.current.or(old.current);
            if self.state == "paused" {
                self.percent = self.percent.max(old.percent);
                self.chunks = self.chunks.max(old.chunks);
            }
        }
        self
    }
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

pub fn read_line(line: &str, now: u64) -> Option<ChunkyProgress> {
    if (!line.contains("Chunky") && !line.contains("Task ")) || line.contains(" regions (") {
        return None;
    }
    let states = [
        ("Task running for ", "running"),
        ("Task finished for ", "finished"),
        ("Task started for ", "running"),
        ("Task paused for ", "paused"),
        ("Task stopped for ", "paused"),
        ("Task cancelled for ", "cancelled"),
    ];
    let (verb, state) = states.iter().find(|(verb, _)| line.contains(verb))?;
    let world = world_of(line, verb)?;
    let mut out = ChunkyProgress { world, state: (*state).to_string(), at: now, ..Default::default() };
    if let Some(rest) = after(line, "Processed:") {
        out.chunks = number(rest).unwrap_or(0.0) as u64;
    }
    if let Some(open) = line.find("chunks (") {
        out.percent = number(&line[open + 8..]).unwrap_or(0.0);
    }
    if *state == "finished" {
        out.percent = 100.0;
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

pub fn world_name(core: &str, level: &str, realm: &str) -> String {
    let bukkit = matches!(core, "Paper" | "Purpur" | "Folia" | "Leaf" | "Spigot" | "Bukkit");
    match (bukkit, realm) {
        (true, "nether") => format!("{level}_nether"),
        (true, "end") => format!("{level}_the_end"),
        (true, _) => level.to_string(),
        (false, "nether") => "minecraft:the_nether".into(),
        (false, "end") => "minecraft:the_end".into(),
        (false, _) => "minecraft:overworld".into(),
    }
}

pub fn is_chunky_jar(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.starts_with("chunky") && !lower.starts_with("chunkyborder") && (lower.ends_with(".jar"))
}

pub fn is_chunksmith_jar(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.starts_with("chunksmith") && lower.ends_with(".jar")
}

pub fn command_root(tool: &str) -> &'static str {
    if tool == "chunksmith" {
        "cs"
    } else {
        "chunky"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_chunky_progress_lines() {
        let line = "[12:00:01 INFO]: [Chunky] Task running for world. Processed: 2,304 chunks (14.40%), ETA: 0:00:59, Rate: 214.8 cps, Current: -13, 6";
        let one = read_line(line, 5).unwrap();
        assert_eq!(one.world, "world");
        assert_eq!(one.state, "running");
        assert_eq!(one.chunks, 2304);
        assert!((one.percent - 14.4).abs() < 0.001);
        assert_eq!(one.eta, "0:00:59");
        assert_eq!(one.current, Some([-13, 6]));
        let area = ChunkyArea { x: 5, z: 9, rx: 100, rz: 100, round: false };
        let asked = ChunkyProgress { world: "minecraft:overworld".into(), area: Some(area.clone()), ..Default::default() };
        assert_eq!(one.clone().after(Some(&asked)).area, Some(area));
        let nether = ChunkyProgress { world: "minecraft:the_nether".into(), ..asked };
        assert_eq!(one.clone().after(Some(&nether)).area, None);
        let paused = read_line("[Chunky] Task paused for world.", 7).unwrap().after(Some(&one));
        assert!((paused.percent - 14.4).abs() < 0.001 && paused.current == Some([-13, 6]));
        assert!((one.rate - 214.8).abs() < 0.001);
        let done = read_line("[Chunky] Task finished for minecraft:the_nether. Processed: 16000 chunks (100.00%), Total time: 0:01:14", 6)
            .unwrap();
        assert_eq!(done.world, "minecraft:the_nether");
        assert_eq!(done.state, "finished");
        assert_eq!(done.percent, 100.0);
        assert_eq!(read_line("[Chunky] Task paused for world_nether.", 7).unwrap().state, "paused");
        assert_eq!(read_line("[Chunky] Task cancelled for world.", 7).unwrap().world, "world");
        assert!(read_line("[12:00:01 INFO]: Done (3.2s)!", 1).is_none());
        let smith = read_line("[Chunksmith] Task running for minecraft:overworld. Processed: 1,024 chunks (3.20%), ETA: 0:04:10, Rate: 43.9 cps, Current: 4, -2 -- 300 already generated (skipped), 724 newly generated", 9).unwrap();
        assert_eq!(smith.chunks, 1024);
        assert_eq!(smith.current, Some([4, -2]));
        assert!((smith.rate - 43.9).abs() < 0.001);
        assert!(read_line("[Chunksmith] Task running for world. Processed: 12 regions (40.00%)", 9).is_none());
    }

    #[test]
    fn names_worlds_per_core() {
        assert_eq!(world_name("Paper", "world", "nether"), "world_nether");
        assert_eq!(world_name("Fabric", "world", "end"), "minecraft:the_end");
        assert!(is_chunky_jar("Chunky-Bukkit-1.4.40.jar"));
        assert!(!is_chunky_jar("ChunkyBorder-1.2.jar"));
        assert!(!is_chunky_jar("Chunky-1.4.jar.disabled"));
        assert!(is_chunksmith_jar("Chunksmith-NeoForge-4.6.0.jar"));
        assert!(!is_chunky_jar("Chunksmith-NeoForge-4.6.0.jar"));
        assert_eq!(command_root("chunksmith"), "cs");
        assert_eq!(command_root("chunky"), "chunky");
    }
}
