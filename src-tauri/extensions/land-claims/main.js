const WORDS = {
  ko: { Claims: "차지한 땅", Regions: "WorldGuard 구역", saved: "마지막 저장 때 모습", Owner: "주인", Owners: "주인", Members: "멤버", Chunks: "청크", Loaded: "늘 켜 둔 청크", Height: "높이", Server: "서버", Expiration: "기한 지난 땅", Someone: "알 수 없음" },
  ja: { Claims: "確保した土地", Regions: "WorldGuard の領域", saved: "最後に保存した時点", Owner: "所有者", Owners: "所有者", Members: "メンバー", Chunks: "チャンク", Loaded: "常に読み込むチャンク", Height: "高さ", Server: "サーバー", Expiration: "期限切れの土地", Someone: "不明" },
};
const EN = { Claims: "Claimed land", Regions: "WorldGuard regions", saved: "As of the last save", Loaded: "Kept loaded", Expiration: "Expired claims", Someone: "Unknown" };
const word = (key) => (WORDS[monolab.language] ?? EN)[key] ?? key;

function colorOf(text) {
  let sum = 7;
  for (const letter of text) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  const hue = (sum * 0.618034) % 1;
  const part = (shift) => {
    const at = (shift + hue * 12) % 12;
    return Math.round(255 * (0.62 - 0.3 * Math.max(-1, Math.min(at - 3, 9 - at, 1)))).toString(16).padStart(2, "0");
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

function flow(text) {
  let at = 0;
  const skip = () => {
    while (/\s/.test(text[at] ?? "")) at += 1;
  };
  const quoted = (mark) => {
    let out = "";
    at += 1;
    while (at < text.length) {
      if (text[at] === mark) {
        if (mark === "'" && text[at + 1] === "'") at += 1;
        else break;
      } else if (mark === '"' && text[at] === "\\") at += 1;
      out += text[at];
      at += 1;
    }
    at += 1;
    return out;
  };
  const plain = (ends) => {
    const from = at;
    while (at < text.length && !ends.includes(text[at])) at += 1;
    const word = text.slice(from, at).trim();
    return word !== "" && !Number.isNaN(Number(word)) ? Number(word) : word;
  };
  const value = (ends) => {
    skip();
    if (text[at] === "{") {
      const out = {};
      at += 1;
      for (skip(); at < text.length && text[at] !== "}"; skip()) {
        const key = /['"]/.test(text[at]) ? quoted(text[at]) : String(plain(":}"));
        skip();
        if (text[at] === ":") at += 1;
        out[key] = value(",}");
        skip();
        if (text[at] === ",") at += 1;
      }
      at += 1;
      return out;
    }
    if (text[at] === "[") {
      const out = [];
      at += 1;
      for (skip(); at < text.length && text[at] !== "]"; skip()) {
        out.push(value(",]"));
        skip();
        if (text[at] === ",") at += 1;
      }
      at += 1;
      return out;
    }
    return /['"]/.test(text[at] ?? "") ? quoted(text[at]) : plain(ends);
  };
  return value("");
}

function yaml(text) {
  const rows = [];
  const depth = (line) => [...line.replace(/'[^']*'|"(\\.|[^"\\])*"/g, "")].reduce((sum, one) => sum + ("{[".includes(one) ? 1 : "}]".includes(one) ? -1 : 0), 0);
  for (const line of text.split(/\r?\n/)) {
    const last = rows[rows.length - 1];
    if (last && last.open > 0) {
      last.text += ` ${line.trim()}`;
      last.open += depth(line);
    } else if (line.trim() && !line.trim().startsWith("#")) {
      const opens = /(^|[:-]\s)\s*[{[]/.test(line.trim());
      rows.push({ indent: line.search(/\S/), text: line.trim(), open: opens ? depth(line) : 0 });
    }
  }
  let at = 0;
  const block = (indent) => {
    if (rows[at]?.text.startsWith("- ")) {
      const list = [];
      for (; rows[at]?.indent === indent && rows[at].text.startsWith("- "); at += 1) list.push(flow(rows[at].text.slice(2)));
      return list;
    }
    const out = {};
    while (at < rows.length && rows[at].indent === indent) {
      const found = /^('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^:]+(?::[^\s:][^:]*)*):(?:\s+(.*))?$/.exec(rows[at].text);
      at += 1;
      if (!found) continue;
      const key = String(/^['"]/.test(found[1]) ? flow(found[1]) : found[1].trim());
      const next = rows[at];
      if (found[2]) {
        out[key] = flow(found[2]);
        while (rows[at] && rows[at].indent > indent) at += 1;
      } else out[key] = next && (next.indent > indent || (next.indent === indent && next.text.startsWith("- "))) ? block(next.indent) : null;
    }
    return out;
  };
  return rows.length ? block(rows[0].indent) : {};
}

function claims() {
  const shapes = [];
  const files = monolab.files("{world}/data/openpartiesandclaims/player-claims/*.nbt");
  for (const path of files) {
    const file = monolab.readNbt(path);
    const raw = String(file.username ?? "").replace(/^"|"$/g, "");
    const name = raw !== file.username && ["Server", "Expiration"].includes(raw) ? word(raw) : raw || word("Someone");
    const id = path.slice(path.lastIndexOf("/") + 1);
    for (const [world, one] of Object.entries(file.dimensions ?? {})) {
      const chunks = [];
      let loaded = 0;
      for (const part of one.claims ?? []) {
        for (const spot of part.positions ?? []) chunks.push([spot.x, spot.z]);
        if (part.state?.forceloaded) loaded += part.positions?.length ?? 0;
      }
      if (!chunks.length) continue;
      const info = [[word("Chunks"), String(chunks.length)]];
      if (loaded) info.push([word("Loaded"), String(loaded)]);
      shapes.push({ kind: "chunks", world, chunks, color: colorOf(id), label: name, info });
    }
  }
  if (files.length) monolab.layer("claims", { name: word("Claims"), note: word("saved"), shapes });
}

function worldOf(folder) {
  if (folder === "world_nether" || folder.endsWith("_nether")) return "minecraft:the_nether";
  if (folder === "world_the_end" || folder.endsWith("_the_end")) return "minecraft:the_end";
  return folder === "world" || folder === monolab.server.world ? "minecraft:overworld" : `minecraft:${folder}`;
}

function regions() {
  const files = monolab.files("plugins/WorldGuard/worlds/*/regions.yml");
  if (!files.length) return;
  const names = new Map();
  if (monolab.may("files:usercache.json") && monolab.files("usercache.json").length) for (const one of monolab.readJson("usercache.json")) names.set(one.uuid, one.name);
  const people = (group) =>
    [...(group?.["unique-ids"] ?? []).map((id) => names.get(id) ?? word("Someone")), ...(group?.players ?? []), ...(group?.groups ?? []).map((one) => `g:${one}`)].join(", ");
  const shapes = [];
  for (const path of files) {
    const world = worldOf(path.split("/")[3]);
    for (const [name, one] of Object.entries(yaml(monolab.readText(path)).regions ?? {})) {
      if (!one || one.type === "global") continue;
      const box = one.min && one.max;
      const points = box
        ? [[one.min.x, one.min.z], [one.max.x + 1, one.min.z], [one.max.x + 1, one.max.z + 1], [one.min.x, one.max.z + 1]]
        : (one.points ?? []).map((spot) => [spot.x + 0.5, spot.z + 0.5]);
      if (points.length < 3) continue;
      const info = [[word("Owners"), people(one.owners)], [word("Members"), people(one.members)], [word("Height"), box ? `${one.min.y} ~ ${one.max.y}` : `${one["min-y"]} ~ ${one["max-y"]}`]];
      shapes.push({ kind: "area", world, points, color: colorOf(name), label: name, info: info.filter((row) => row[1]) });
    }
  }
  monolab.layer("regions", { name: word("Regions"), note: word("saved"), shapes });
}

monolab.every(60);
if (monolab.may("files:{world}/data/openpartiesandclaims/player-claims/*.nbt")) claims();
if (monolab.may("files:plugins/WorldGuard/worlds/*/regions.yml")) regions();
