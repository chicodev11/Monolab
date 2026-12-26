const WORDS = {
  ko: { Tracks: "선로", Stations: "역", Trains: "기차", saved: "마지막 월드 저장 때 모습", Station: "역", Train: "기차", Here: "서 있는 기차", Cars: "객차", Speed: "속도", unit: "블록/초", Rail: "선로", Length: "길이", blocks: "블록" },
  ja: { Tracks: "線路", Stations: "駅", Trains: "列車", saved: "最後にワールドを保存した時点", Station: "駅", Train: "列車", Here: "停車中の列車", Cars: "車両", Speed: "速度", unit: "ブロック/秒", Rail: "線路", Length: "長さ", blocks: "ブロック" },
};
const EN = { saved: "As of the last world save", Here: "Train here", Cars: "Carriages", unit: "blocks/s", Rail: "Track" };
const word = (key) => (WORDS[monolab.language] ?? EN)[key] ?? key;

const triple = (value) => {
  if (Array.isArray(value)) return value.map(Number);
  if (!value) return null;
  return triple(value.V ?? value.Pos) ?? (value.X === undefined ? null : [Number(value.X), Number(value.Y), Number(value.Z)]);
};
const nameOf = (value) => {
  if (value && typeof value === "object") return String(value.text ?? value.translate ?? "");
  const text = String(value ?? "");
  if (!/^[{"]/.test(text)) return text;
  try {
    const inside = JSON.parse(text);
    return typeof inside === "string" ? inside : nameOf(inside);
  } catch {
    return text;
  }
};
const idOf = (value) => (Array.isArray(value) ? value.join(",") : String(value ?? ""));
const add = (a, b, by = 1) => a.map((one, at) => one + b[at] * by);
const away = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const unit = (a) => {
  const long = Math.hypot(...a) || 1;
  return a.map((one) => one / long);
};

const spotKey = (at) => [at?.D ?? 0, ...(triple(at?.Pos) ?? []), at?.YO ?? 0].join(",");
const spotOf = (at) => {
  const pos = triple(at?.Pos);
  return pos && [pos[0] / 2, pos[1] / 2 + (at.YO ?? 0) / 16, pos[2] / 2];
};

function meet(from, to, way, other) {
  const under = way[0] * other[2] - way[2] * other[0];
  if (Math.abs(under) < 1e-5) return null;
  const [x, z] = [to[0] - from[0], to[2] - from[2]];
  return [(x * other[2] - z * other[0]) / under, (x * way[2] - z * way[0]) / under];
}

function handleOf(start, end, first, second) {
  const plain = away(start, end) / 3;
  const across = (way) => unit([-way[2], 0, way[0]]);
  const full = Math.PI * 2;
  let angle = (Math.atan2(-second[2], -second[0]) - Math.atan2(first[2], first[0]) + full * 2) % full;
  if (full - angle < angle) angle = full - angle;
  if (Math.abs(angle) < 1e-5) {
    const met = meet(start, end, first, across(second));
    if (!met) return plain;
    const [least, most] = [Math.min(...met.map(Math.abs)), Math.max(...met.map(Math.abs))];
    return least > 1.2 && most / least > 1 && most / least < 3 ? most - least : plain;
  }
  const met = meet(start, end, across(first), across(second));
  if (!met) return plain;
  return Math.abs(met[1]) * (4 / 3) * Math.tan(angle / 4) || 1;
}

function curveOf(turn) {
  const [starts, axes] = [turn?.Starts?.map(triple), turn?.Axes?.map(triple)];
  if (starts?.length !== 2 || axes?.length !== 2 || [...starts, ...axes].some((one) => !one)) return null;
  const [first, second] = axes.map(unit);
  const handle = handleOf(starts[0], starts[1], first, second);
  const [a, d] = starts;
  const [b, c] = [add(a, first, handle), add(d, second, handle)];
  return (t) => {
    const left = 1 - t;
    return a.map((_, at) => left ** 3 * a[at] + 3 * left ** 2 * t * b[at] + 3 * left * t ** 2 * c[at] + t ** 3 * d[at]);
  };
}

const alongOf = (points) => {
  let long = 0;
  for (let at = 1; at < points.length; at += 1) long += away(points[at - 1], points[at]);
  return long;
};

function read() {
  for (const path of ["{world}/data/create/tracks.dat", "{world}/data/create_tracks.dat"]) {
    if (monolab.may(`files:${path}`) && monolab.files(path).length) return monolab.readNbt(path).data ?? null;
  }
  return null;
}

function draw(data) {
  const worlds = data.DimensionPalette ?? [];
  const worldOf = (at) => {
    const one = worlds[at?.D ?? 0];
    return typeof one === "string" ? one : (one?.Id ?? "minecraft:overworld");
  };
  const tracks = [];
  const stations = [];
  const trains = [];
  const edges = new Map();
  const waiting = new Map();
  for (const train of data.Trains ?? []) {
    if (train.Station) waiting.set(idOf(train.Station), nameOf(train.Name));
  }
  for (const graph of data.RailGraphs ?? []) {
    const color = `#${((graph.Color ?? 0xffffff) & 0xffffff).toString(16).padStart(6, "0")}`;
    const nodes = graph.Nodes ?? [];
    nodes.forEach((node, from) => {
      for (const link of node.Connections ?? []) {
        const other = nodes[link.To];
        const [start, end] = [spotOf(node.Location), spotOf(other?.Location)];
        if (!start || !end) continue;
        const world = worldOf(node.Location);
        if (world !== worldOf(other.Location)) continue;
        const curve = curveOf(link.EdgeData?.BezierConnection);
        const steps = curve ? Math.max(6, Math.min(40, Math.ceil(away(start, end) / 2))) : 1;
        const points = curve ? Array.from({ length: steps + 1 }, (_, at) => curve(at / steps)) : [start, end];
        const long = alongOf(points);
        edges.set(`${spotKey(node.Location)}|${spotKey(other.Location)}`, { world, long, at: curve ?? ((t) => add(start, add(end, start, -1), t)) });
        if (link.To < from) continue;
        tracks.push({ kind: "line", world, points, color, width: 3, label: word("Rail"), info: [[word("Length"), `${Math.round(long)} ${word("blocks")}`]] });
      }
    });
    for (const station of graph.Points?.["create:station"] ?? []) {
      const [from, to] = station.Edge ?? [];
      const edge = edges.get(`${spotKey(from)}|${spotKey(to)}`);
      const spot = edge?.long ? edge.at(Math.min(1, (station.Position ?? 0) / edge.long)) : triple(station.BlockEntityPos);
      if (!spot) continue;
      const here = waiting.get(idOf(station.Id));
      stations.push({ kind: "point", world: worldOf(from), x: spot[0], y: spot[1], z: spot[2], color, label: station.Name || word("Station"), info: here ? [[word("Here"), here]] : [] });
    }
  }
  for (const train of data.Trains ?? []) {
    const cars = train.Carriages ?? [];
    const point = cars[0]?.FirstBogey?.Points?.[0];
    const edge = edges.get((point?.Nodes ?? []).map(spotKey).join("|"));
    if (!edge) continue;
    const spot = edge.at(edge.long ? Math.min(1, (point.Position ?? 0) / edge.long) : 0);
    const speed = Math.abs(train.Speed ?? 0) * 20;
    trains.push({
      kind: "point",
      world: edge.world,
      x: spot[0],
      y: spot[1],
      z: spot[2],
      color: "#ffffff",
      label: nameOf(train.Name) || word("Train"),
      info: [[word("Cars"), String(cars.length)], ...(speed > 0.1 ? [[word("Speed"), `${speed.toFixed(1)} ${word("unit")}`]] : [])],
    });
  }
  monolab.layer("tracks", { name: word("Tracks"), note: word("saved"), shapes: tracks });
  monolab.layer("stations", { name: word("Stations"), note: word("saved"), shapes: stations });
  monolab.layer("trains", { name: word("Trains"), note: word("saved"), shapes: trains });
}

monolab.every(20);
const found = read();
if (found) draw(found);
