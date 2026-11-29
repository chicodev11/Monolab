//! A small WorldEdit for Pumpkin servers. The wooden axe (`//wand`) picks two corners: left click the first, right
//! click the second. Commands are typed with two slashes like WorldEdit's (`//set stone`); Pumpkin takes the first
//! slash off, so each is registered under a name that starts with `/`.
//!
//! Who can use it: operators (level 2) and anyone given `monolab:worldedit`. `worldedit: false` in config.yml turns
//! it off. Edits go down a slice per tick, so a big one doesn't stall the server, and each one can be undone.

use pumpkin_plugin_api::command::CommandSender;
use pumpkin_plugin_api::common::{BlockPos, Hand};
use pumpkin_plugin_api::text::TextComponent;
use pumpkin_plugin_api::wit::pumpkin::plugin::world::BlockFlags;
use pumpkin_plugin_api::world::World;
use pumpkin_plugin_api::{Item, ItemStack, Player, Server};
use std::collections::{HashMap, HashSet, VecDeque};
use studio_format::structure;

/// The permission node for the commands and the wand.
pub const PERMISSION: &str = "monolab:worldedit";
/// The most blocks one command may change (or read, for `//copy`, `//count`, `//stack` and `//move`).
pub const MAX_BLOCKS: u64 = 250_000;
/// Blocks put down per server tick.
const PER_TICK: usize = 4096;
/// Undo steps kept per player.
const HISTORY: usize = 15;
/// How far `//hpos1` and `//hpos2` look.
const REACH: f64 = 300.0;
const WAND: &str = "minecraft:wooden_axe";

type Spot = (i32, i32, i32);

/// The commands: name (as registered, one slash), what follows it, and what it does.
pub const COMMANDS: &[(&str, &str, &str)] = &[
    ("/wand", "", "Gives you the selection wand (a wooden axe)."),
    ("/pos1", "", "Sets the first corner where you stand."),
    ("/pos2", "", "Sets the second corner where you stand."),
    ("/hpos1", "", "Sets the first corner at the block you look at."),
    ("/hpos2", "", "Sets the second corner at the block you look at."),
    ("/sel", "", "Clears your selection."),
    ("/size", "", "Shows your selection's size."),
    ("/set", "<pattern>", "Fills the selection."),
    ("/replace", "[from] <pattern>", "Replaces blocks in the selection (without from: everything but air)."),
    ("/walls", "<pattern>", "Builds the four side walls of the selection."),
    ("/outline", "<pattern>", "Builds all six faces of the selection."),
    ("/count", "<mask>", "Counts matching blocks in the selection."),
    ("/copy", "", "Copies the selection, measured from where you stand."),
    ("/cut", "[pattern]", "Copies the selection and fills it with air (or the pattern)."),
    ("/paste", "[-a]", "Pastes the copy where you stand (-a skips air)."),
    ("/rotate", "<90|180|270>", "Turns the copy clockwise around you."),
    ("/flip", "[direction]", "Mirrors the copy (default: the way you look)."),
    ("/stack", "[count] [direction]", "Repeats the selection next to itself."),
    ("/move", "[distance] [direction]", "Moves the selection's blocks and leaves air."),
    ("/expand", "<amount> [direction] | vert", "Grows the selection."),
    ("/contract", "<amount> [direction]", "Shrinks the selection from the far side."),
    ("/shift", "<amount> [direction]", "Moves the selection without its blocks."),
    ("/undo", "[times]", "Undoes your last edit."),
    ("/redo", "[times]", "Puts back what you undid."),
    ("/help", "", "Lists these commands."),
];

/// One player's selection, copy and history.
#[derive(Default)]
struct Session {
    world: String,
    first: Option<Spot>,
    second: Option<Spot>,
    copy: Option<Copy>,
    undo: VecDeque<Change>,
    redo: Vec<Change>,
}

/// Blocks measured from where the player stood.
#[derive(Clone)]
struct Copy {
    blocks: Vec<(Spot, u16)>,
}

/// What a finished edit replaced, in the order it was put down.
struct Change {
    world: World,
    blocks: Vec<(Spot, u16)>,
}

#[derive(Clone, Copy, PartialEq)]
enum Undo {
    /// A new edit, or a redo: what it replaced goes on the undo list.
    Forward,
    /// An undo: what it replaced goes on the redo list.
    Back,
}

struct Job {
    player: String,
    world: World,
    blocks: Vec<(Spot, u16)>,
    at: usize,
    before: Vec<(Spot, u16)>,
    kind: Undo,
    /// A new edit clears the redo list once it is done.
    fresh: bool,
}

#[derive(Default)]
pub struct Edit {
    sessions: HashMap<String, Session>,
    jobs: VecDeque<Job>,
    busy: HashSet<String>,
    seed: u64,
}

// ---- Things that don't need the server (tested below) ----

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dir {
    North,
    South,
    East,
    West,
    Up,
    Down,
}

impl Dir {
    fn step(self) -> Spot {
        match self {
            Dir::North => (0, 0, -1),
            Dir::South => (0, 0, 1),
            Dir::East => (1, 0, 0),
            Dir::West => (-1, 0, 0),
            Dir::Up => (0, 1, 0),
            Dir::Down => (0, -1, 0),
        }
    }

    fn named(text: &str) -> Option<Dir> {
        Some(match text.to_ascii_lowercase().as_str() {
            "north" | "n" => Dir::North,
            "south" | "s" => Dir::South,
            "east" | "e" => Dir::East,
            "west" | "w" => Dir::West,
            "up" | "u" => Dir::Up,
            "down" | "d" => Dir::Down,
            _ => return None,
        })
    }

    /// The way a player looks (Minecraft yaw: 0 south, 90 west; pitch below -50 is up).
    pub fn looking(yaw: f32, pitch: f32) -> Dir {
        if pitch < -50.0 {
            return Dir::Up;
        }
        if pitch > 50.0 {
            return Dir::Down;
        }
        match (yaw.rem_euclid(360.0) / 90.0).round() as i32 % 4 {
            0 => Dir::South,
            1 => Dir::West,
            2 => Dir::North,
            _ => Dir::East,
        }
    }
}

/// A direction word, or the way the player looks when there is none (or it's `me`).
fn dir_or(word: Option<&str>, looking: Dir) -> Result<Dir, String> {
    match word {
        None | Some("me") | Some("forward") | Some("f") => Ok(looking),
        Some(text) => Dir::named(text).ok_or_else(|| format!("Not a direction: {text} (north, south, east, west, up, down or me).")),
    }
}

/// The box two corners make.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cuboid {
    pub min: Spot,
    pub max: Spot,
}

impl Cuboid {
    pub fn of(a: Spot, b: Spot) -> Cuboid {
        Cuboid { min: (a.0.min(b.0), a.1.min(b.1), a.2.min(b.2)), max: (a.0.max(b.0), a.1.max(b.1), a.2.max(b.2)) }
    }

    pub fn size(&self) -> Spot {
        (self.max.0 - self.min.0 + 1, self.max.1 - self.min.1 + 1, self.max.2 - self.min.2 + 1)
    }

    pub fn volume(&self) -> u64 {
        let (x, y, z) = self.size();
        x as u64 * y as u64 * z as u64
    }

    /// Every block, x fastest then z then y (bottom layer first).
    pub fn spots(&self) -> impl Iterator<Item = Spot> + '_ {
        (self.min.1..=self.max.1)
            .flat_map(move |y| (self.min.2..=self.max.2).flat_map(move |z| (self.min.0..=self.max.0).map(move |x| (x, y, z))))
    }

    /// The four side walls (no floor or roof).
    pub fn walls(&self) -> impl Iterator<Item = Spot> + '_ {
        self.spots().filter(|&(x, _, z)| x == self.min.0 || x == self.max.0 || z == self.min.2 || z == self.max.2)
    }

    /// All six faces.
    pub fn faces(&self) -> impl Iterator<Item = Spot> + '_ {
        self.spots().filter(|&(x, y, z)| {
            x == self.min.0 || x == self.max.0 || y == self.min.1 || y == self.max.1 || z == self.min.2 || z == self.max.2
        })
    }

    pub fn walls_count(&self) -> u64 {
        let (x, y, z) = self.size();
        let inner = (x - 2).max(0) as u64 * (z - 2).max(0) as u64;
        (x as u64 * z as u64 - inner) * y as u64
    }

    pub fn faces_count(&self) -> u64 {
        let (x, y, z) = self.size();
        self.volume() - (x - 2).max(0) as u64 * (y - 2).max(0) as u64 * (z - 2).max(0) as u64
    }
}

fn add(a: Spot, b: Spot) -> Spot {
    (a.0 + b.0, a.1 + b.1, a.2 + b.2)
}

fn scale(a: Spot, by: i32) -> Spot {
    (a.0 * by, a.1 * by, a.2 * by)
}

/// Grows the selection: the corner furthest that way moves out.
pub fn expand(first: Spot, second: Spot, dir: Dir, amount: i32) -> (Spot, Spot) {
    move_face(first, second, dir, amount, true)
}

/// Shrinks the selection: the face on the far side moves in, that way (WorldEdit's `//contract`).
pub fn contract(first: Spot, second: Spot, dir: Dir, amount: i32) -> (Spot, Spot) {
    move_face(first, second, dir, amount, false)
}

fn move_face(mut first: Spot, mut second: Spot, dir: Dir, amount: i32, out: bool) -> (Spot, Spot) {
    let step = dir.step();
    let delta = scale(step, amount);
    let axis = |spot: Spot| {
        if step.0 != 0 {
            spot.0
        } else if step.1 != 0 {
            spot.1
        } else {
            spot.2
        }
    };
    let positive = step.0 + step.1 + step.2 > 0;
    // Growing moves the face that way; shrinking moves the opposite face.
    let first_leads = if positive == out { axis(first) >= axis(second) } else { axis(first) <= axis(second) };
    if first_leads {
        first = add(first, delta);
    } else {
        second = add(second, delta);
    }
    (first, second)
}

/// A block name as the server writes it, with properties: `minecraft:oak_stairs[facing=north]`.
pub fn state_text(name: &str, props: &[(String, String)]) -> String {
    let name = if name.contains(':') { name.to_string() } else { format!("minecraft:{name}") };
    if props.is_empty() {
        return name;
    }
    let joined: Vec<String> = props.iter().map(|(key, value)| format!("{key}={value}")).collect();
    format!("{name}[{}]", joined.join(","))
}

/// A pattern's blocks and their weights: `stone`, `stone,dirt`, `70%stone,30%cobblestone`, `oak_log[axis=x]`.
pub fn parse_pattern(text: &str) -> Result<Vec<(u32, String)>, String> {
    let mut out = Vec::new();
    for part in split_top(text.trim()) {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let (weight, block) = match part.split_once('%') {
            Some((number, block)) if !number.contains('[') => {
                let weight: f64 = number.trim().parse().map_err(|_| format!("Not a weight: {number}%"))?;
                ((weight * 100.0).round().max(0.0) as u32, block.trim())
            }
            _ => (100, part),
        };
        if block.is_empty() {
            return Err(format!("No block after {part}"));
        }
        out.push((weight, block.to_ascii_lowercase()));
    }
    if out.is_empty() {
        return Err("Name a block, for example stone or 50%stone,50%dirt.".into());
    }
    if out.iter().all(|(weight, _)| *weight == 0) {
        return Err("Every weight is zero.".into());
    }
    Ok(out)
}

/// Splits on commas outside `[...]`.
fn split_top(text: &str) -> Vec<&str> {
    let (mut parts, mut depth, mut start) = (Vec::new(), 0, 0);
    for (at, char) in text.char_indices() {
        match char {
            '[' => depth += 1,
            ']' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// A mask: blocks (any state unless properties are given), or `!` in front for everything else.
#[derive(Debug, PartialEq)]
pub struct MaskText {
    pub not: bool,
    pub blocks: Vec<String>,
}

pub fn parse_mask(text: &str) -> Result<MaskText, String> {
    let text = text.trim();
    let (not, rest) = match text.strip_prefix('!') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let blocks: Vec<String> =
        split_top(rest).into_iter().map(|one| one.trim().to_ascii_lowercase()).filter(|one| !one.is_empty()).collect();
    if blocks.is_empty() {
        return Err("Name a block to match, for example stone or !air.".into());
    }
    Ok(MaskText { not, blocks })
}

/// A copied block's place after `quarter` clockwise turns seen from above (north to east).
pub fn turn(spot: Spot, quarter: u8) -> Spot {
    let (mut x, y, mut z) = spot;
    for _ in 0..quarter % 4 {
        (x, z) = (-z, x);
    }
    (x, y, z)
}

/// A mirrored place: across the x axis for east/west, z for north/south, y for up/down.
pub fn mirror(spot: Spot, dir: Dir) -> Spot {
    match dir {
        Dir::East | Dir::West => (-spot.0, spot.1, spot.2),
        Dir::North | Dir::South => (spot.0, spot.1, -spot.2),
        Dir::Up | Dir::Down => (spot.0, -spot.1, spot.2),
    }
}

/// A block state mirrored the same way: facing, side connections, sign and banner turns, hinges, stair corners,
/// and top/bottom halves.
pub fn mirror_state(state: &str, dir: Dir) -> String {
    let Some((name, props)) = state.split_once('[') else { return state.to_string() };
    let vertical = matches!(dir, Dir::Up | Dir::Down);
    let pair = match dir {
        Dir::East | Dir::West => ("east", "west"),
        Dir::North | Dir::South => ("north", "south"),
        Dir::Up | Dir::Down => ("up", "down"),
    };
    let swap = |value: &str| -> String {
        if value == pair.0 {
            pair.1.to_string()
        } else if value == pair.1 {
            pair.0.to_string()
        } else {
            value.to_string()
        }
    };
    let flips_hand = !vertical;
    let turned: Vec<String> = props
        .trim_end_matches(']')
        .split(',')
        .filter_map(|one| one.split_once('='))
        .map(|(key, value)| {
            let (key, value) = (key.trim(), value.trim());
            let value = match key {
                "facing" => swap(value),
                "half" | "type" if vertical => match value {
                    "top" => "bottom".into(),
                    "bottom" => "top".into(),
                    "upper" => "lower".into(),
                    "lower" => "upper".into(),
                    other => other.into(),
                },
                "hinge" if flips_hand => {
                    if value == "left" {
                        "right".into()
                    } else {
                        "left".into()
                    }
                }
                "shape" if flips_hand => match value {
                    "inner_left" => "inner_right".into(),
                    "inner_right" => "inner_left".into(),
                    "outer_left" => "outer_right".into(),
                    "outer_right" => "outer_left".into(),
                    other => other.into(),
                },
                "rotation" if !vertical => match value.parse::<u8>() {
                    Ok(turn) if pair.0 == "east" => ((16 - turn) % 16).to_string(),
                    Ok(turn) => ((24 - turn) % 16).to_string(),
                    Err(_) => value.into(),
                },
                _ => value.into(),
            };
            // A side connection (`east=true`) moves to the mirrored side.
            let key = if !vertical && (key == pair.0 || key == pair.1) { swap(key) } else { key.to_string() };
            format!("{key}={value}")
        })
        .collect();
    format!("{name}[{}]", turned.join(","))
}

/// Quarter turns for `//rotate`: 90, 180, 270 (or -90).
pub fn quarters(text: &str) -> Result<u8, String> {
    let degrees: i32 = text.trim().parse().map_err(|_| "Turn by 90, 180 or 270.".to_string())?;
    if degrees % 90 != 0 {
        return Err("Turn by 90, 180 or 270.".into());
    }
    Ok((degrees / 90).rem_euclid(4) as u8)
}

fn whole(text: Option<&str>, fallback: i32) -> Result<i32, String> {
    match text {
        None => Ok(fallback),
        Some(text) => text.parse::<i32>().map_err(|_| format!("Not a whole number: {text}")),
    }
}

fn spot_text(spot: Spot) -> String {
    format!("({}, {}, {})", spot.0, spot.1, spot.2)
}

fn plural(count: u64, one: &str) -> String {
    if count == 1 { format!("1 {one}") } else { format!("{} {one}s", group(count)) }
}

/// 12345 as 12,345.
fn group(count: u64) -> String {
    let digits = count.to_string();
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

// ---- With the server ----

/// A pattern made into block states, picked by weight.
struct Pattern {
    states: Vec<(u32, u16)>,
    total: u32,
}

impl Pattern {
    fn read(text: &str) -> Result<Pattern, String> {
        let mut states = Vec::new();
        for (weight, block) in parse_pattern(text)? {
            states.push((weight, resolve(&block)?));
        }
        let total = states.iter().map(|(weight, _)| weight).sum();
        Ok(Pattern { states, total })
    }

    fn pick(&self, seed: &mut u64) -> u16 {
        if self.states.len() == 1 {
            return self.states[0].1;
        }
        let mut roll = (next(seed) % u64::from(self.total)) as u32;
        for &(weight, state) in &self.states {
            if roll < weight {
                return state;
            }
            roll -= weight;
        }
        self.states[0].1
    }
}

/// xorshift: enough to scatter a pattern.
fn next(seed: &mut u64) -> u64 {
    let mut x = *seed | 1;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *seed = x;
    x
}

fn resolve(block: &str) -> Result<u16, String> {
    let (name, props) = structure::split_state(block);
    if pumpkin_plugin_api::world::get_block_by_name(name.trim_start_matches("minecraft:")).is_none()
        && pumpkin_plugin_api::world::get_block_by_name(&name).is_none()
    {
        return Err(format!("Unknown block: {block}"));
    }
    pumpkin_plugin_api::world::resolve_block_state(&name, &props).ok_or_else(|| format!("{block} isn't a state that block has."))
}

fn air() -> u16 {
    pumpkin_plugin_api::world::resolve_block_state("minecraft:air", &[]).unwrap_or(0)
}

/// A mask made ready: whole blocks by name, exact states by id.
struct Mask {
    not: bool,
    names: HashSet<String>,
    states: HashSet<u16>,
    seen: HashMap<u16, bool>,
}

impl Mask {
    fn read(text: &str) -> Result<Mask, String> {
        let parsed = parse_mask(text)?;
        let (mut names, mut states) = (HashSet::new(), HashSet::new());
        for block in parsed.blocks {
            if block.contains('[') {
                states.insert(resolve(&block)?);
            } else {
                resolve(&block)?;
                names.insert(structure::split_state(&block).0);
            }
        }
        Ok(Mask { not: parsed.not, names, states, seen: HashMap::new() })
    }

    fn matches(&mut self, state: u16) -> bool {
        if let Some(&known) = self.seen.get(&state) {
            return known;
        }
        let hit = self.states.contains(&state)
            || pumpkin_plugin_api::world::block_state_to_info(state)
                .is_some_and(|info| self.names.contains(&structure::split_state(&info.name).0));
        let answer = hit != self.not;
        self.seen.insert(state, answer);
        answer
    }
}

fn state_string(state: u16, cache: &mut HashMap<u16, String>) -> String {
    cache
        .entry(state)
        .or_insert_with(|| match pumpkin_plugin_api::world::block_state_to_info(state) {
            Some(info) => state_text(&info.name, &info.properties),
            None => "minecraft:air".into(),
        })
        .clone()
}

fn restate(text: &str, cache: &mut HashMap<String, Option<u16>>) -> Option<u16> {
    *cache.entry(text.to_string()).or_insert_with(|| {
        let (name, props) = structure::split_state(text);
        pumpkin_plugin_api::world::resolve_block_state(&name, &props)
    })
}

fn block_at(player: &Player) -> Spot {
    let (x, y, z) = player.get_position();
    (x.floor() as i32, y.floor() as i32, z.floor() as i32)
}

fn tell(player: &Player, text: &str) {
    let line = TextComponent::text(text).color_named(pumpkin_plugin_api::text::NamedColor::LightPurple);
    player.send_system_message(line, false);
}

fn read_blocks(world: &World, area: &Cuboid) -> Vec<(Spot, u16)> {
    area.spots().map(|spot| (spot, world.get_block_state_id(BlockPos { x: spot.0, y: spot.1, z: spot.2 }))).collect()
}

/// Whether the player is holding the wand.
pub async fn holds_wand(player: &Player) -> bool {
    match player.get_item_in_hand(Hand::Right) {
        Some(held) => held.get_registry_key().await == WAND,
        None => false,
    }
}

impl Edit {
    /// A wand click on a block: left sets the first corner, right the second.
    pub fn wand(&mut self, player: &Player, first: bool, at: Spot) {
        let name = player.get_name();
        let world = player.get_world().get_id();
        let session = self.session(&name, &world);
        if first {
            session.first = Some(at);
        } else {
            session.second = Some(at);
        }
        tell(player, &corner_line(session, first, at));
    }

    fn session(&mut self, name: &str, world: &str) -> &mut Session {
        let session = self.sessions.entry(name.to_string()).or_default();
        if session.world != world {
            // A selection doesn't follow the player into another world.
            session.world = world.to_string();
            session.first = None;
            session.second = None;
        }
        session
    }

    /// Runs a command. What it returns goes back as an error.
    pub fn run(&mut self, name: &str, sender: &CommandSender, args: &str) -> Result<Option<Give>, String> {
        let player = sender.as_player().ok_or("Only players can use WorldEdit commands.")?;
        let who = player.get_name();
        let world = player.get_world();
        let looking = Dir::looking(player.get_yaw(), player.get_pitch());
        let words: Vec<&str> = args.split_whitespace().collect();
        let arg = |at: usize| words.get(at).copied();
        if self.seed == 0 {
            self.seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_nanos() as u64).unwrap_or(7);
        }
        match name {
            "/help" => {
                for (command, usage, about) in COMMANDS {
                    let usage = if usage.is_empty() { String::new() } else { format!(" {usage}") };
                    tell(&player, &format!("/{command}{usage} - {about}"));
                }
                return Ok(None);
            }
            "/wand" => {
                tell(&player, "Left click: first corner. Right click: second corner.");
                return Ok(Some(Give::Wand(player)));
            }
            "/undo" | "/redo" => return self.history(&player, &who, name == "/undo", whole(arg(0), 1)?).map(|()| None),
            _ => {}
        }
        if self.busy.contains(&who) {
            return Err("Your last edit is still going down. Try again in a moment.".into());
        }
        let session = self.session(&who, &world.get_id());
        match name {
            "/pos1" | "/pos2" | "/hpos1" | "/hpos2" => {
                let at = if name.starts_with("/h") {
                    let hit = player.as_entity().ray_trace_block(REACH, false).ok_or("You aren't looking at a block.")?;
                    (hit.pos.x, hit.pos.y, hit.pos.z)
                } else {
                    block_at(&player)
                };
                let first = name.ends_with('1');
                if first {
                    session.first = Some(at);
                } else {
                    session.second = Some(at);
                }
                tell(&player, &corner_line(session, first, at));
                return Ok(None);
            }
            "/sel" => {
                session.first = None;
                session.second = None;
                tell(&player, "Selection cleared.");
                return Ok(None);
            }
            "/rotate" => {
                let quarter = quarters(arg(0).ok_or("Turn by 90, 180 or 270.")?)?;
                let copy = session.copy.as_mut().ok_or("Copy something first (//copy).")?;
                let (mut names, mut states) = (HashMap::new(), HashMap::new());
                for (spot, state) in copy.blocks.iter_mut() {
                    *spot = turn(*spot, quarter);
                    let text = structure::rotate_state(&state_string(*state, &mut names), quarter);
                    *state = restate(&text, &mut states).unwrap_or(*state);
                }
                tell(&player, &format!("The copy is turned {} degrees.", u32::from(quarter) * 90));
                return Ok(None);
            }
            "/flip" => {
                let dir = dir_or(arg(0), looking)?;
                let copy = session.copy.as_mut().ok_or("Copy something first (//copy).")?;
                let (mut names, mut states) = (HashMap::new(), HashMap::new());
                for (spot, state) in copy.blocks.iter_mut() {
                    *spot = mirror(*spot, dir);
                    let text = mirror_state(&state_string(*state, &mut names), dir);
                    *state = restate(&text, &mut states).unwrap_or(*state);
                }
                tell(&player, "The copy is flipped.");
                return Ok(None);
            }
            "/paste" => {
                let copy = session.copy.as_ref().ok_or("Copy something first (//copy).")?;
                let skip_air = words.contains(&"-a");
                let air = air();
                let origin = block_at(&player);
                let blocks: Vec<(Spot, u16)> = copy
                    .blocks
                    .iter()
                    .filter(|(_, state)| !(skip_air && *state == air))
                    .map(|&(spot, state)| (add(origin, spot), state))
                    .collect();
                self.queue(&player, world, blocks);
                return Ok(None);
            }
            _ => {}
        }
        let (first, second) = match (session.first, session.second) {
            (Some(first), Some(second)) => (first, second),
            _ => return Err("Pick both corners first: //wand, then left and right click (or //pos1 and //pos2).".into()),
        };
        let area = Cuboid::of(first, second);
        let size_line = |area: &Cuboid| {
            let (x, y, z) = area.size();
            format!("{x} x {y} x {z} ({})", plural(area.volume(), "block"))
        };
        match name {
            "/size" => {
                tell(&player, &format!("Selection {} to {}: {}", spot_text(area.min), spot_text(area.max), size_line(&area)));
                Ok(None)
            }
            "/expand" | "/contract" | "/shift" => {
                let (first, second) = if name == "/expand" && arg(0) == Some("vert") {
                    let world_now = player.get_world();
                    let bottom = world_now.get_min_y();
                    let top = bottom + world_now.get_height() as i32 - 1;
                    ((first.0, bottom, first.2), (second.0, top, second.2))
                } else {
                    let amount = whole(arg(0), 1)?;
                    let dir = dir_or(arg(1), looking)?;
                    match name {
                        "/expand" => expand(first, second, dir, amount),
                        "/contract" => contract(first, second, dir, amount),
                        _ => (add(first, scale(dir.step(), amount)), add(second, scale(dir.step(), amount))),
                    }
                };
                session.first = Some(first);
                session.second = Some(second);
                tell(&player, &format!("Selection is now {}.", size_line(&Cuboid::of(first, second))));
                Ok(None)
            }
            "/copy" | "/cut" => {
                too_big(area.volume())?;
                let origin = block_at(&player);
                let read = read_blocks(&world, &area);
                let air = air();
                let blocks = read.iter().map(|&(spot, state)| ((spot.0 - origin.0, spot.1 - origin.1, spot.2 - origin.2), state)).collect();
                let session = self.session(&who, &world.get_id());
                session.copy = Some(Copy { blocks });
                tell(&player, &format!("Copied {}.", plural(area.volume(), "block")));
                if name == "/cut" {
                    let fill = match arg(0) {
                        Some(text) => Some(Pattern::read(text)?),
                        None => None,
                    };
                    let mut seed = self.seed;
                    let blocks = read.iter().map(|&(spot, _)| (spot, fill.as_ref().map_or(air, |fill| fill.pick(&mut seed)))).collect();
                    self.seed = seed;
                    self.queue(&player, world, blocks);
                }
                Ok(None)
            }
            "/count" => {
                too_big(area.volume())?;
                let mut mask = Mask::read(arg(0).ok_or("Name what to count, for example //count stone.")?)?;
                let found = read_blocks(&world, &area).into_iter().filter(|&(_, state)| mask.matches(state)).count() as u64;
                tell(&player, &format!("Counted {}.", plural(found, "block")));
                Ok(None)
            }
            "/set" | "/walls" | "/outline" | "/faces" => {
                let pattern = Pattern::read(args).map_err(|problem| format!("{problem} Use: /{name} <pattern>"))?;
                let count = match name {
                    "/set" => area.volume(),
                    "/walls" => area.walls_count(),
                    _ => area.faces_count(),
                };
                too_big(count)?;
                let mut seed = self.seed;
                let spots: Vec<Spot> = match name {
                    "/set" => area.spots().collect(),
                    "/walls" => area.walls().collect(),
                    _ => area.faces().collect(),
                };
                let blocks = spots.into_iter().map(|spot| (spot, pattern.pick(&mut seed))).collect();
                self.seed = seed;
                self.queue(&player, world, blocks);
                Ok(None)
            }
            "/replace" => {
                too_big(area.volume())?;
                let (mut mask, pattern) = match words.len() {
                    0 => return Err("Use: //replace [from] <pattern>, for example //replace stone glass.".into()),
                    1 => (Mask::read("!air")?, Pattern::read(words[0])?),
                    _ => (Mask::read(words[0])?, Pattern::read(&words[1..].join(""))?),
                };
                let mut seed = self.seed;
                let blocks = read_blocks(&world, &area)
                    .into_iter()
                    .filter(|&(_, state)| mask.matches(state))
                    .map(|(spot, _)| (spot, pattern.pick(&mut seed)))
                    .collect();
                self.seed = seed;
                self.queue(&player, world, blocks);
                Ok(None)
            }
            "/stack" => {
                let times = whole(arg(0), 1)?.max(1);
                let dir = dir_or(arg(1), looking)?;
                too_big(area.volume().saturating_mul(times as u64))?;
                let size = area.size();
                let step = dir.step();
                let length = (step.0.abs() * size.0) + (step.1.abs() * size.1) + (step.2.abs() * size.2);
                let read = read_blocks(&world, &area);
                let mut blocks = Vec::with_capacity(read.len() * times as usize);
                for time in 1..=times {
                    let offset = scale(step, length * time);
                    blocks.extend(read.iter().map(|&(spot, state)| (add(spot, offset), state)));
                }
                self.queue(&player, world, blocks);
                Ok(None)
            }
            "/move" => {
                let distance = whole(arg(0), 1)?;
                let dir = dir_or(arg(1), looking)?;
                too_big(area.volume().saturating_mul(2))?;
                let offset = scale(dir.step(), distance);
                let read = read_blocks(&world, &area);
                let air = air();
                let mut blocks: Vec<(Spot, u16)> = read.iter().map(|&(spot, _)| (spot, air)).collect();
                blocks.extend(read.iter().map(|&(spot, state)| (add(spot, offset), state)));
                self.queue(&player, world, blocks);
                Ok(None)
            }
            _ => Err(format!("Unknown command: /{name}")),
        }
    }

    fn queue(&mut self, player: &Player, world: World, blocks: Vec<(Spot, u16)>) {
        let name = player.get_name();
        if blocks.is_empty() {
            tell(player, "Nothing to change.");
            return;
        }
        if blocks.len() > PER_TICK * 20 {
            tell(player, &format!("Changing {}...", plural(blocks.len() as u64, "block")));
        }
        self.busy.insert(name.clone());
        self.jobs.push_back(Job {
            player: name,
            world,
            before: Vec::with_capacity(blocks.len()),
            blocks,
            at: 0,
            kind: Undo::Forward,
            fresh: true,
        });
    }

    fn history(&mut self, player: &Player, who: &str, undo: bool, times: i32) -> Result<(), String> {
        if self.busy.contains(who) {
            return Err("Your last edit is still going down. Try again in a moment.".into());
        }
        let session = self.sessions.entry(who.to_string()).or_default();
        let mut steps = Vec::new();
        for _ in 0..times.max(1) {
            let step = if undo { session.undo.pop_back() } else { session.redo.pop() };
            match step {
                Some(step) => steps.push(step),
                None => break,
            }
        }
        if steps.is_empty() {
            return Err(if undo { "Nothing left to undo." } else { "Nothing left to redo." }.into());
        }
        for step in steps {
            // Put back in reverse: where an edit touched a block twice, its first old state ends up last.
            let blocks: Vec<(Spot, u16)> = step.blocks.into_iter().rev().collect();
            self.busy.insert(who.to_string());
            self.jobs.push_back(Job {
                player: who.to_string(),
                world: step.world,
                before: Vec::with_capacity(blocks.len()),
                blocks,
                at: 0,
                kind: if undo { Undo::Back } else { Undo::Forward },
                fresh: false,
            });
        }
        tell(player, if undo { "Undoing..." } else { "Redoing..." });
        Ok(())
    }

    /// The front job, taken out to work on outside the lock.
    pub fn take_job(&mut self) -> Option<JobSlot> {
        self.jobs.pop_front().map(JobSlot)
    }

    /// Back in the queue (unfinished) or done: its history kept and the player told.
    pub fn put_back(&mut self, slot: JobSlot, server: &Server) {
        let job = slot.0;
        if job.at < job.blocks.len() {
            self.jobs.push_front(job);
            return;
        }
        let changed = job.before.len() as u64;
        let still_going = self.jobs.iter().any(|one| one.player == job.player);
        if !still_going {
            self.busy.remove(&job.player);
        }
        let session = self.sessions.entry(job.player.clone()).or_default();
        if !job.before.is_empty() {
            let change = Change { world: job.world, blocks: job.before };
            match job.kind {
                Undo::Forward => {
                    session.undo.push_back(change);
                    while session.undo.len() > HISTORY {
                        session.undo.pop_front();
                    }
                }
                Undo::Back => session.redo.push(change),
            }
        }
        if job.fresh {
            session.redo.clear();
        }
        if let Some(player) = server.get_all_players().into_iter().find(|one| one.get_name() == job.player) {
            let done = match (job.kind, job.fresh) {
                (Undo::Back, _) => format!("Undid {}.", plural(changed, "block")),
                (Undo::Forward, false) => format!("Redid {}.", plural(changed, "block")),
                _ => format!("Changed {}.", plural(changed, "block")),
            };
            tell(&player, &done);
        }
    }
}

/// A job being put down, outside the lock.
pub struct JobSlot(Job);

impl JobSlot {
    /// Puts down the next slice; what was there is kept for undo (blocks already right are skipped).
    pub async fn work(&mut self) {
        let job = &mut self.0;
        let end = (job.at + PER_TICK).min(job.blocks.len());
        for &(spot, state) in &job.blocks[job.at..end] {
            let pos = BlockPos { x: spot.0, y: spot.1, z: spot.2 };
            let was = job.world.get_block_state_id(pos);
            if was == state {
                continue;
            }
            job.before.push((spot, was));
            job.world.set_block_state(pos, state, BlockFlags::NOTIFY_LISTENERS | BlockFlags::FORCE_STATE).await;
        }
        job.at = end;
    }
}

/// Something a command hands out after the lock is let go.
pub enum Give {
    Wand(Player),
}

impl Give {
    pub async fn give(self) {
        match self {
            Give::Wand(player) => {
                let Some(item) = Item::from_name("wooden_axe") else { return };
                let stack = ItemStack::new(item.resource_location(), 1);
                for slot in 0..36u8 {
                    let empty = match player.get_inventory_item(slot) {
                        Some(one) => one.get_registry_key().await == "minecraft:air",
                        None => true,
                    };
                    if empty {
                        player.set_inventory_item(slot, Some(stack)).await;
                        return;
                    }
                }
                player.drop_item(stack).await;
            }
        }
    }
}

fn too_big(count: u64) -> Result<(), String> {
    if count > MAX_BLOCKS {
        return Err(format!("That's {} - one edit can change up to {}.", plural(count, "block"), group(MAX_BLOCKS)));
    }
    Ok(())
}

fn corner_line(session: &Session, first: bool, at: Spot) -> String {
    let which = if first { "First" } else { "Second" };
    match (session.first, session.second) {
        (Some(a), Some(b)) => format!("{which} corner {} ({}).", spot_text(at), plural(Cuboid::of(a, b).volume(), "block")),
        _ => format!("{which} corner {}.", spot_text(at)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boxes() {
        let area = Cuboid::of((3, 70, -2), (1, 64, 0));
        assert_eq!(area.min, (1, 64, -2));
        assert_eq!(area.size(), (3, 7, 3));
        assert_eq!(area.volume(), 63);
        assert_eq!(area.spots().count(), 63);
        assert_eq!(area.walls().count() as u64, area.walls_count());
        assert_eq!(area.faces().count() as u64, area.faces_count());
        assert_eq!(area.walls_count(), 8 * 7);
        let thin = Cuboid::of((0, 0, 0), (0, 0, 4));
        assert_eq!(thin.walls().count() as u64, thin.walls_count());
        assert_eq!(thin.faces_count(), 5);
    }

    #[test]
    fn grows_and_shrinks_like_worldedit() {
        // Growing up moves the higher corner; growing down the lower one.
        assert_eq!(expand((0, 60, 0), (5, 70, 5), Dir::Up, 3), ((0, 60, 0), (5, 73, 5)));
        assert_eq!(expand((0, 70, 0), (5, 60, 5), Dir::Down, 3), ((0, 70, 0), (5, 57, 5)));
        // Shrinking west moves the east face west.
        assert_eq!(contract((0, 0, 0), (9, 0, 0), Dir::West, 2), ((0, 0, 0), (7, 0, 0)));
        assert_eq!(contract((9, 0, 0), (0, 0, 0), Dir::East, 2), ((9, 0, 0), (2, 0, 0)));
    }

    #[test]
    fn reads_directions() {
        assert_eq!(Dir::looking(0.0, 0.0), Dir::South);
        assert_eq!(Dir::looking(90.0, 10.0), Dir::West);
        assert_eq!(Dir::looking(-180.0, 0.0), Dir::North);
        assert_eq!(Dir::looking(-90.0, 0.0), Dir::East);
        assert_eq!(Dir::looking(30.0, -80.0), Dir::Up);
        assert_eq!(dir_or(Some("n"), Dir::Up), Ok(Dir::North));
        assert_eq!(dir_or(None, Dir::Up), Ok(Dir::Up));
        assert!(dir_or(Some("sideways"), Dir::Up).is_err());
    }

    #[test]
    fn reads_patterns() {
        assert_eq!(parse_pattern("stone").unwrap(), vec![(100, "stone".to_string())]);
        assert_eq!(parse_pattern("70%stone, 30%Dirt").unwrap(), vec![(7000, "stone".to_string()), (3000, "dirt".to_string())]);
        assert_eq!(parse_pattern("oak_stairs[facing=north,half=top],glass").unwrap().len(), 2);
        assert!(parse_pattern("").is_err());
        assert!(parse_pattern("x%stone").is_err());
        assert!(parse_pattern("0%stone").is_err());
        assert_eq!(parse_mask("!air").unwrap(), MaskText { not: true, blocks: vec!["air".into()] });
        assert_eq!(parse_mask("stone,dirt").unwrap().blocks.len(), 2);
        assert!(parse_mask("!").is_err());
    }

    #[test]
    fn turns_and_mirrors() {
        // North (z -1) turns to east (x +1), like `rotate_state`'s facing.
        assert_eq!(turn((0, 5, -1), 1), (1, 5, 0));
        assert_eq!(turn((2, 0, 1), 4), (2, 0, 1));
        assert_eq!(turn((2, 0, 1), 2), (-2, 0, -1));
        assert_eq!(quarters("90"), Ok(1));
        assert_eq!(quarters("-90"), Ok(3));
        assert!(quarters("45").is_err());
        assert_eq!(mirror((1, 2, 3), Dir::East), (-1, 2, 3));
        assert_eq!(mirror((1, 2, 3), Dir::Up), (1, -2, 3));
        assert_eq!(
            mirror_state("minecraft:oak_stairs[facing=east,half=bottom,shape=inner_left]", Dir::West),
            "minecraft:oak_stairs[facing=west,half=bottom,shape=inner_right]"
        );
        assert_eq!(mirror_state("minecraft:oak_slab[type=top]", Dir::Down), "minecraft:oak_slab[type=bottom]");
        assert_eq!(mirror_state("minecraft:oak_fence[east=true,west=false]", Dir::East), "minecraft:oak_fence[west=true,east=false]");
        assert_eq!(mirror_state("minecraft:oak_sign[rotation=4]", Dir::East), "minecraft:oak_sign[rotation=12]");
        assert_eq!(mirror_state("minecraft:oak_sign[rotation=0]", Dir::North), "minecraft:oak_sign[rotation=8]");
        assert_eq!(mirror_state("minecraft:stone", Dir::East), "minecraft:stone");
    }

    #[test]
    fn writes_numbers_and_states() {
        assert_eq!(group(1234567), "1,234,567");
        assert_eq!(group(999), "999");
        assert_eq!(plural(1, "block"), "1 block");
        assert_eq!(plural(2500, "block"), "2,500 blocks");
        assert_eq!(state_text("oak_log", &[("axis".into(), "x".into())]), "minecraft:oak_log[axis=x]");
        assert_eq!(state_text("minecraft:stone", &[]), "minecraft:stone");
        let mut seed = 42;
        assert_ne!(next(&mut seed), next(&mut seed));
    }
}
