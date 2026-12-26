(ask, facts) => {
  const { parse, stringify } = JSON;
  const layers = new Map();
  let again = 3600;
  const get = (what, given = "") => parse(ask(what, String(given)));
  const known = parse(facts);
  globalThis.monolab = Object.freeze({
    language: known.language,
    server: Object.freeze(known.server),
    may: (permission) => get("may", permission),
    files: (pattern) => get("files", pattern),
    readText: (path) => get("text", path),
    readJson: (path) => parse(get("text", path)),
    readNbt: (path) => get("nbt", path),
    players: () => get("players"),
    blockLog: (wanted = {}) => get("blocklog", stringify(wanted)),
    every: (seconds) => {
      again = Math.max(5, Math.round(Number(seconds) || 3600));
    },
    layer: (id, layer) => {
      layers.set(String(id), { ...layer, id: String(id) });
    },
  });
  return () => stringify({ again, layers: [...layers.values()] });
}
