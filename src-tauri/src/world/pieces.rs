use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::blockview::{read_live_box, region_candidates, BlockBox, Bounds, LiveChunks, Raw, RegionBytes};
use super::digest::{digest, Digest};
use super::mesher::{self, Book, Ground, Looks, Piece, BLEND};
use super::meshstore::{self, Fresh, Shelf, Small, Told};
use super::{keep, mappacks, modjars, textures, tiles};
use crate::app::locks::LockExt;
use crate::server::commands::{area_regions, skins_of};
use crate::{instance_by_id, is_far, level_name_any, off_runtime, remote, AppState, ServerInstance};

const LOOK: u32 = 4;
const WHOLE: u8 = 1;
const EDGE: i32 = 1 + BLEND as i32;
const MOST_CHUNKS: usize = 64;
const MOST_SPREAD: i32 = 14;
const LOW: i32 = -64;
const HIGH: i32 = 319;
const SECTOR: u64 = 4096;
const DIGESTED: usize = 256;

type Spot = (i32, i32);
type Heads = HashMap<Spot, Option<Vec<u8>>>;

#[derive(Clone, Copy, Default, Deserialize)]
struct Known {
    serial: u64,
    shapes: usize,
    sheets: usize,
}

#[derive(Deserialize)]
struct Ask {
    world: String,
    #[serde(default)]
    past: String,
    joined: bool,
    #[serde(default)]
    whole: bool,
    chunks: Vec<Spot>,
    book: Known,
}

#[derive(Serialize)]
struct Answer<'a> {
    serial: u64,
    shapes: (usize, usize),
    sheets: (usize, &'a [String]),
    sizes: Vec<usize>,
    waiting: bool,
}

struct Source {
    folder: Option<PathBuf>,
    regions: Vec<RegionBytes>,
    live: LiveChunks,
    past: bool,
}

fn round(spot: Spot) -> impl Iterator<Item = Spot> {
    (-1..=1).flat_map(move |z| (-1..=1).map(move |x| (spot.0 + x, spot.1 + z)))
}

fn region_of(spot: Spot) -> Spot {
    (spot.0 >> 5, spot.1 >> 5)
}

fn head_of(path: &Path) -> Option<Vec<u8>> {
    let mut head = vec![0u8; 8192];
    fs::File::open(path).ok()?.read_exact(&mut head).ok()?;
    Some(head)
}

fn entry(head: &[u8], spot: Spot) -> [u8; 8] {
    let at = (spot.0.rem_euclid(32) + spot.1.rem_euclid(32) * 32) as usize * 4;
    let mut out = [0u8; 8];
    if let (Some(place), Some(time)) = (head.get(at..at + 4), head.get(4096 + at..4096 + at + 4)) {
        out[..4].copy_from_slice(place);
        out[4..].copy_from_slice(time);
    }
    out
}

fn sign(heads: &Heads, spots: impl Iterator<Item = Spot>) -> Vec<u8> {
    spots.flat_map(|spot| heads.get(&region_of(spot)).and_then(Option::as_ref).map_or([0; 8], |head| entry(head, spot))).collect()
}

fn slim(path: &Path, chunks: &HashSet<Spot>) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let mut head = vec![0u8; 8192];
    file.read_exact(&mut head).ok()?;
    let mut out = head.clone();
    out[..4096].fill(0);
    for spot in chunks {
        let at = (spot.0.rem_euclid(32) + spot.1.rem_euclid(32) * 32) as usize * 4;
        let place = &head[at..at + 4];
        let from = u64::from(place[0]) << 16 | u64::from(place[1]) << 8 | u64::from(place[2]);
        let count = u64::from(place[3]);
        if from < 2 || count == 0 {
            continue;
        }
        let to = out.len() as u64 / SECTOR;
        let start = out.len();
        out.resize(start + (count * SECTOR) as usize, 0);
        file.seek(SeekFrom::Start(from * SECTOR)).ok()?;
        let mut read = 0;
        while read < (count * SECTOR) as usize {
            match file.read(&mut out[start + read..]) {
                Ok(0) => break,
                Ok(more) => read += more,
                Err(_) => return None,
            }
        }
        out[at..at + 3].copy_from_slice(&(to as u32).to_be_bytes()[1..]);
        out[at + 3] = count as u8;
    }
    Some(out)
}

fn around(chunks: &[Spot], edge: i32) -> Option<Bounds> {
    let x0 = chunks.iter().map(|one| one.0).min()?;
    let x1 = chunks.iter().map(|one| one.0).max()?;
    let z0 = chunks.iter().map(|one| one.1).min()?;
    let z1 = chunks.iter().map(|one| one.1).max()?;
    (x1 - x0 <= MOST_SPREAD && z1 - z0 <= MOST_SPREAD)
        .then(|| Bounds::fit(x0 * 16 - edge, LOW, z0 * 16 - edge, x1 * 16 + 15 + edge, HIGH, z1 * 16 + 15 + edge))
}

async fn source_of(app: &AppHandle, instance: &ServerInstance, world: &str, past: &str, chunks: &[Spot]) -> Result<Source, String> {
    let bounds = around(chunks, 16).ok_or("The map pieces are too far apart.")?;
    let live = if past.is_empty() { remote::feed::ground_held(&instance.id, world) } else { HashMap::new() };
    if past.is_empty() && !is_far(instance) {
        let level = level_name_any(app, instance).await;
        let folders = region_candidates(&level, world);
        let (folder, _) = keep::regions(app, instance, &folders).await;
        if !folder.is_empty() {
            return Ok(Source { folder: Some(Path::new(&instance.path).join(folder)), regions: Vec::new(), live, past: false });
        }
    }
    let regions = area_regions(app, instance, bounds, world, past).await?;
    Ok(Source { folder: None, regions, live, past: !past.is_empty() })
}

impl Source {
    fn heads(&self, chunks: &[Spot]) -> Heads {
        let wanted: HashSet<Spot> = chunks.iter().flat_map(|one| round(*one)).map(region_of).collect();
        match &self.folder {
            Some(folder) => wanted.into_iter().map(|(x, z)| ((x, z), head_of(&folder.join(format!("r.{x}.{z}.mca"))))).collect(),
            None => self
                .regions
                .iter()
                .map(|(spot, bytes)| (*spot, bytes.as_ref().and_then(|one| one.get(..8192)).map(<[u8]>::to_vec)))
                .collect(),
        }
    }

    fn read(&self, bounds: Bounds, whole: bool) -> super::blockview::Reader {
        let Some(folder) = &self.folder else { return read_live_box(bounds, &self.regions, whole, &self.live) };
        let mut wanted: HashMap<Spot, HashSet<Spot>> = HashMap::new();
        for z in bounds.z0 >> 4..=bounds.z1 >> 4 {
            for x in bounds.x0 >> 4..=bounds.x1 >> 4 {
                wanted.entry(region_of((x, z))).or_default().insert((x, z));
            }
        }
        let regions: Vec<RegionBytes> =
            wanted.into_iter().map(|((x, z), chunks)| ((x, z), slim(&folder.join(format!("r.{x}.{z}.mca")), &chunks))).collect();
        read_live_box(bounds, &regions, whole, &self.live)
    }
}

struct Style {
    shelf: Arc<Shelf>,
    kept: bool,
    waiting: bool,
    joined: bool,
}

fn spare_shelf(look: &str) -> Arc<Shelf> {
    static SPARE: Mutex<Vec<Arc<Shelf>>> = Mutex::new(Vec::new());
    let mut all = SPARE.locked();
    all.retain(|one| !one.book.locked().full());
    if let Some(found) = all.iter().find(|one| one.book.locked().look == look) {
        return found.clone();
    }
    let made = Arc::new(Shelf::spare(Book::new(look)));
    all.truncate(3);
    all.insert(0, made.clone());
    made
}

fn style_of(app: &AppHandle, instance: &ServerInstance, joined: bool) -> Result<(Style, Arc<super::worldmap::Palette>), String> {
    let palettes = app.state::<AppState>().map_palettes.clone();
    let mods = modjars::mod_jars(app, instance);
    let (palette, unsure) = tiles::instance_palette(app, instance, &palettes);
    let (palette, painted) = mappacks::packed_palette(app, instance, palette, &mods);
    let version = textures::art_version(app, &instance.version)?;
    let packs = mappacks::picked_packs(app, instance);
    let sizes = format!("{}-{}", palette.blocks.len(), palette.biomes.len());
    let look = format!("{LOOK}|{version}|{}|{}|{sizes}|{painted}|{joined}|{}", packs.stamp, mods.stamp, mods.waiting);
    let store = meshstore::store().filter(|_| !mods.waiting && !unsure);
    let shelf = store.and_then(|store| store.shelf(&look).ok());
    let kept = shelf.is_some();
    Ok((Style { shelf: shelf.unwrap_or_else(|| spare_shelf(&look)), kept, waiting: mods.waiting, joined }, palette))
}

impl Style {
    fn build(&self, app: &AppHandle, instance: &ServerInstance, ground: &Ground) -> Vec<Piece> {
        let unknown = self.shelf.book.locked().unknown(ground.names);
        let skins = if unknown.is_empty() { Default::default() } else { skins_of(app, instance, &unknown).unwrap_or_default() };
        let failed = !unknown.is_empty() && skins.looks.is_empty();
        let looks =
            Looks { looks: &skins.looks, files: &skins.files, joined: self.joined, keep: !self.waiting && !skins.waiting && !failed };
        mesher::build(ground, &looks, &self.shelf.book)
    }

    fn head(&self, known: Known, sizes: Vec<usize>) -> Vec<u8> {
        let book = self.shelf.book.locked();
        let known = if known.serial == book.serial { known } else { Known::default() };
        let shapes = &book.shapes()[known.shapes.min(book.shapes().len())..];
        let mut body = Vec::new();
        mesher::put(&mut body, shapes.as_flattened(), f32::to_le_bytes);
        let head = Answer {
            serial: book.serial,
            shapes: (known.shapes, shapes.len()),
            sheets: (known.sheets, &book.sheets()[known.sheets.min(book.sheets().len())..]),
            sizes,
            waiting: self.waiting,
        };
        mesher::framed(&head, &body)
    }

    fn answer(&self, known: Known, packs: &[Vec<u8>]) -> Vec<u8> {
        let mut out = self.head(known, packs.iter().map(Vec::len).collect());
        packs.iter().for_each(|one| out.extend_from_slice(one));
        out
    }

    fn squeezed(&self, known: Known, packs: &[Arc<Small>]) -> Vec<u8> {
        let mut out = Small::of(&self.head(known, packs.iter().map(|one| one.long).collect())).bytes;
        packs.iter().for_each(|one| out.extend_from_slice(&one.bytes));
        out.extend(meshstore::LAST);
        out
    }
}

struct Made {
    spot: Spot,
    pack: Arc<Small>,
    digest: Digest,
}

fn make(
    app: &AppHandle,
    instance: &ServerInstance,
    source: &Source,
    style: &Style,
    palette: &super::worldmap::Palette,
    chunks: &[Spot],
    whole: bool,
) -> Vec<Made> {
    let Some(bounds) = around(chunks, EDGE) else { return Vec::new() };
    let Raw { view, cells, light, columns } = source.read(bounds, whole).raw(palette, &[]);
    let ground = Ground {
        width: view.width as usize,
        height: view.height as usize,
        depth: view.depth as usize,
        corner: [view.x, view.y, view.z],
        chunks,
        radius: BLEND,
        names: &view.names,
        colors: &view.colors,
        tints: &view.tints,
        columns: &columns,
        cells: &cells,
        light: &light,
    };
    let pieces = style.build(app, instance, &ground);
    let gaps: HashMap<Spot, u32> = view.gaps.iter().map(|one| ((one.0, one.1), one.2)).collect();
    let mut out = Vec::new();
    for piece in pieces {
        let Some(kept) = mesher::kept_of(&ground, piece.spot, whole) else { continue };
        let low = view.y + kept.from as i32;
        let told = digest(low, kept.height, &kept.names, &kept.cells);
        let shown = BlockBox {
            x: piece.spot.0 * 16 - 1,
            y: low,
            z: piece.spot.1 * 16 - 1,
            width: 18,
            height: kept.height as i32,
            depth: 18,
            names: kept.names,
            colors: kept.colors,
            gaps: round(piece.spot).filter_map(|spot| Some((spot.0, spot.1, *gaps.get(&spot)?))).collect(),
            missing: gaps.contains_key(&piece.spot),
            floor: view.floor,
            tints: kept.tints,
            biomes: base64::engine::general_purpose::STANDARD.encode(&kept.columns),
            ..BlockBox::default()
        };
        out.push(Made {
            spot: piece.spot,
            pack: Arc::new(Small::of(&mesher::pack(shown, &piece, kept.ground, &kept.cells, &kept.light))),
            digest: told,
        });
    }
    out
}

pub(crate) async fn drawn_chunks(app: AppHandle, id: &str, ask: &str) -> Result<Vec<u8>, String> {
    let ask: Ask = serde_json::from_str(ask).map_err(|_| "Bad map tile address.".to_string())?;
    if ask.chunks.is_empty() || ask.chunks.len() > MOST_CHUNKS {
        return Err("Bad map tile address.".into());
    }
    let instance = instance_by_id(&app, id)?;
    let source = source_of(&app, &instance, &ask.world, &ask.past, &ask.chunks).await?;
    tauri::async_runtime::spawn_blocking(move || off_runtime(move || draw(&app, &instance, source, ask)))
        .await
        .map_err(|error| error.to_string())?
}

fn draw(app: &AppHandle, instance: &ServerInstance, source: Source, ask: Ask) -> Result<Vec<u8>, String> {
    let (style, palette) = style_of(app, instance, ask.joined)?;
    let store = meshstore::store().filter(|_| style.kept && !source.past);
    let heads = if store.is_some() { source.heads(&ask.chunks) } else { HashMap::new() };
    let still: Vec<(Spot, Vec<u8>)> = ask
        .chunks
        .iter()
        .filter(|one| store.is_some() && !round(**one).any(|spot| source.live.contains_key(&spot)))
        .map(|one| {
            let mut sign = sign(&heads, round(*one));
            sign.extend(ask.whole.then_some(WHOLE));
            (*one, sign)
        })
        .collect();
    let kept = store.map(|store| store.pieces(&instance.id, &ask.world, &style.shelf, &still)).unwrap_or_default();
    let mut packs: HashMap<Spot, Arc<Small>> = kept.into_iter().map(|(spot, one)| (spot, Arc::new(one))).collect();
    let missing: Vec<Spot> = ask.chunks.iter().filter(|one| !packs.contains_key(one)).copied().collect();
    if !missing.is_empty() {
        let made = make(app, instance, &source, &style, &palette, &missing, ask.whole);
        let signs: HashMap<Spot, Vec<u8>> = still.into_iter().collect();
        let mut fresh = Vec::new();
        let mut told = Vec::new();
        for one in made {
            if let Some(sign) = signs.get(&one.spot).filter(|sign| sign[32..40] != [0; 8]) {
                fresh.push(Fresh { spot: one.spot, sign: sign.clone(), body: one.pack.clone() });
                told.push(Told {
                    spot: one.spot,
                    sign: sign[32..40].to_vec(),
                    body: serde_json::to_string(&one.digest).unwrap_or_default(),
                });
            }
            packs.insert(one.spot, one.pack);
        }
        if let Some(store) = store.filter(|_| !fresh.is_empty()) {
            let (id, world, shelf) = (instance.id.clone(), ask.world.clone(), style.shelf.clone());
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = store.keep(&id, &world, &shelf, &fresh).and_then(|()| store.tell(&id, &world, &told)) {
                    eprintln!("[map] Could not keep map pieces: {error}");
                }
            });
        }
    }
    let list: Vec<Arc<Small>> = ask.chunks.iter().map(|one| packs.remove(one).unwrap_or_default()).collect();
    Ok(style.squeezed(ask.book, &list))
}

#[derive(Deserialize)]
struct Again {
    joined: bool,
    book: Known,
    chunk: Spot,
    y: i32,
    height: usize,
    names: Vec<String>,
    colors: Vec<u32>,
    tints: Vec<u32>,
    biomes: String,
}

pub(crate) async fn redrawn_chunk(app: AppHandle, id: &str, body: Vec<u8>) -> Result<Vec<u8>, String> {
    let instance = instance_by_id(&app, id)?;
    let work = move || redraw(&app, &instance, &body).ok_or_else(|| "The map tile could not be read.".to_string());
    tauri::async_runtime::spawn_blocking(move || off_runtime(work)).await.map_err(|error| error.to_string())?
}

fn redraw(app: &AppHandle, instance: &ServerInstance, body: &[u8]) -> Option<Vec<u8>> {
    let long = u32::from_le_bytes(*body.first_chunk::<4>()?) as usize;
    let ask: Again = serde_json::from_slice(body.get(4..4usize.checked_add(long)?)?).ok()?;
    let size = ask.height.checked_mul(18 * 18).filter(|_| ask.height <= 2048)?;
    let rest = &body[4 + long..];
    let cells: Vec<u16> = rest.get(..size * 2)?.as_chunks::<2>().0.iter().map(|one| u16::from_le_bytes(*one)).collect();
    let columns = base64::engine::general_purpose::STANDARD.decode(&ask.biomes).ok()?;
    let ground = Ground {
        width: 18,
        height: ask.height,
        depth: 18,
        corner: [ask.chunk.0 * 16 - 1, ask.y, ask.chunk.1 * 16 - 1],
        chunks: &[ask.chunk],
        radius: 0,
        names: &ask.names,
        colors: &ask.colors,
        tints: &ask.tints,
        columns: &columns,
        cells: &cells,
        light: rest.get(size * 2..size * 3).unwrap_or_default(),
    };
    let (style, _) = style_of(app, instance, ask.joined).ok()?;
    let packs: Vec<Vec<u8>> = style.build(app, instance, &ground).iter().map(|one| mesher::pack((), one, None, &[], &[])).collect();
    Some(style.answer(ask.book, &packs))
}

pub(crate) async fn digests(
    app: &AppHandle,
    instance: &ServerInstance,
    world: &str,
    chunks: Vec<Spot>,
) -> Result<BTreeMap<Spot, Digest>, String> {
    let mut groups: BTreeMap<Spot, Vec<Spot>> = BTreeMap::new();
    for one in chunks {
        groups.entry((one.0 >> 3, one.1 >> 3)).or_default().push(one);
    }
    let mut out = BTreeMap::new();
    for part in groups.into_values() {
        let source = source_of(app, instance, world, "", &part).await?;
        let (app, instance, world) = (app.clone(), instance.clone(), world.to_string());
        let work = move || digested(&app, &instance, &source, &world, &part);
        out.extend(tauri::async_runtime::spawn_blocking(move || off_runtime(work)).await.map_err(|error| error.to_string())?);
    }
    Ok(out)
}

fn digested(app: &AppHandle, instance: &ServerInstance, source: &Source, world: &str, chunks: &[Spot]) -> Vec<(Spot, Digest)> {
    let store = meshstore::store();
    let heads = source.heads(chunks);
    let real = |spot: &Spot| source.live.contains_key(spot) || sign(&heads, [*spot].into_iter()) != [0; 8];
    let chunks: Vec<Spot> = chunks.iter().filter(|one| real(one)).copied().collect();
    let still: Vec<(Spot, Vec<u8>)> =
        chunks.iter().filter(|one| !source.live.contains_key(one)).map(|one| (*one, sign(&heads, [*one].into_iter()))).collect();
    let known = store.map(|store| store.digests(&instance.id, world, &still)).unwrap_or_default();
    let mut out: Vec<(Spot, Digest)> =
        known.into_iter().filter_map(|(spot, body)| Some((spot, serde_json::from_str(&body).ok()?))).collect();
    let have: HashSet<Spot> = out.iter().map(|one| one.0).collect();
    let missing: Vec<Spot> = chunks.into_iter().filter(|one| !have.contains(one)).collect();
    let Some(bounds) = around(&missing, 1) else { return out };
    let palettes = app.state::<AppState>().map_palettes.clone();
    let (palette, _) = tiles::instance_palette(app, instance, &palettes);
    let Raw { view, cells, .. } = source.read(bounds, false).raw(&palette, &[]);
    let ground = Ground {
        width: view.width as usize,
        height: view.height as usize,
        depth: view.depth as usize,
        corner: [view.x, view.y, view.z],
        chunks: &missing,
        radius: 0,
        names: &view.names,
        colors: &view.colors,
        tints: &[],
        columns: &[],
        cells: &cells,
        light: &[],
    };
    let signs: HashMap<Spot, Vec<u8>> = still.into_iter().collect();
    let mut told = Vec::new();
    for spot in &missing {
        let Some(kept) = mesher::kept_of(&ground, *spot, false) else { continue };
        let one = digest(view.y + kept.from as i32, kept.height, &kept.names, &kept.cells);
        if let Some(sign) = signs.get(spot) {
            told.push(Told { spot: *spot, sign: sign.clone(), body: serde_json::to_string(&one).unwrap_or_default() });
        }
        out.push((*spot, one));
    }
    if let Some(Err(error)) = store.map(|store| store.tell(&instance.id, world, &told)) {
        eprintln!("[map] Could not keep the map summary: {error}");
    }
    out
}

pub(crate) async fn overview(
    app: &AppHandle,
    instance: &ServerInstance,
    world: &str,
    x: i32,
    z: i32,
    radius: i32,
) -> Result<String, String> {
    let reach = (radius.clamp(16, DIGESTED as i32 * 2) + 15) / 16;
    let (cx, cz) = (x >> 4, z >> 4);
    let chunks = (cz - reach..=cz + reach).flat_map(|z| (cx - reach..=cx + reach).map(move |x| (x, z))).collect();
    let found = digests(app, instance, world, chunks).await?;
    if found.values().all(|one| one.tops.is_empty()) {
        return Ok("Nothing was generated here yet.".into());
    }
    let step = match reach {
        ..=4 => 1,
        5..=8 => 2,
        9..=16 => 4,
        _ => 8,
    };
    Ok(super::digest::overview(&found, step))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_chunks_it_needs() {
        let path = std::env::temp_dir().join(format!("monolab-slim-{}.mca", std::process::id()));
        let mut bytes = vec![0u8; 8192 + 4096 * 5];
        bytes[..4].copy_from_slice(&[0, 0, 2, 1]);
        bytes[4..8].copy_from_slice(&[0, 0, 3, 3]);
        bytes[4096 + 4..4096 + 8].copy_from_slice(&[0, 0, 0, 9]);
        bytes[4096 * 3..4096 * 6].fill(7);
        fs::write(&path, &bytes).unwrap();
        let out = slim(&path, &HashSet::from([(33, 64), (34, 64)])).unwrap();
        assert_eq!(out.len(), 8192 + 4096 * 3);
        assert_eq!((&out[..4], &out[4..8]), (&[0u8, 0, 0, 0][..], &[0u8, 0, 2, 3][..]));
        assert!(out[8192..].iter().all(|one| *one == 7));
        let heads = Heads::from([((0, 0), head_of(&path))]);
        assert_eq!(sign(&heads, [(1, 0)].into_iter()), [0, 0, 3, 3, 0, 0, 0, 9]);
        assert_eq!(sign(&heads, [(40, 0)].into_iter()), [0; 8]);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn refuses_pieces_that_are_far_apart() {
        let near = around(&[(-1, 2), (2, 3)], 3).unwrap();
        assert_eq!((near.x0, near.x1, near.z0, near.z1), (-19, 50, 29, 66));
        assert!(around(&[(0, 0), (40, 0)], 3).is_none());
        assert!(around(&[], 3).is_none());
    }
}
