const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const one of bytes) c = TABLE[(c ^ one) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(files) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const [path, body] of files) {
    const name = new TextEncoder().encode(path);
    const data = typeof body === "string" ? new TextEncoder().encode(body) : body;
    const crc = crc32(data);
    const record = (size) => {
      const view = new DataView(new ArrayBuffer(size));
      const from = size === 30 ? 4 : 6;
      view.setUint16(from, 20, true);
      view.setUint16(from + 2, 0x0800, true);
      view.setUint16(from + 8, 0x21, true);
      view.setUint32(from + 10, crc, true);
      view.setUint32(from + 14, data.length, true);
      view.setUint32(from + 18, data.length, true);
      view.setUint16(from + 22, name.length, true);
      return view;
    };
    const local = record(30);
    local.setUint32(0, 0x04034b50, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const entry = record(46);
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint32(42, at, true);
    central.push(new Uint8Array(entry.buffer), name);
    at += 30 + name.length + data.length;
  }
  const size = central.reduce((sum, one) => sum + one.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

const plain = (name) => String(name).split(/[\\/]/).pop().replace(/[<>:"|?*]/g, "_");

export function filesOf(versions) {
  return versions.flatMap((one) => {
    const file = one.files?.find((each) => each.primary) ?? one.files?.[0];
    if (!file || !/^https:\/\/cdn\.modrinth\.com\//.test(file.url)) return [];
    return [{ name: plain(file.filename), url: file.url, size: file.size, sha1: file.hashes.sha1, sha512: file.hashes.sha512, project: one.project_id }];
  });
}

const MODRINTH = { fabric: "fabric-loader", quilt: "quilt-loader", neoforge: "neoforge", forge: "forge" };

export function mrpackIndex(info, files) {
  const dependencies = { minecraft: info.version };
  if (MODRINTH[info.loader] && info.loaderVersion) dependencies[MODRINTH[info.loader]] = info.loaderVersion;
  return {
    formatVersion: 1,
    game: "minecraft",
    versionId: info.version,
    name: info.name,
    files: files.map((one) => ({
      path: `mods/${one.name}`,
      hashes: { sha1: one.sha1, sha512: one.sha512 },
      env: { client: "required", server: "optional" },
      downloads: [one.url],
      fileSize: one.size,
    })),
    dependencies,
  };
}

export function curseManifest(info) {
  return {
    minecraft: { version: info.version, modLoaders: [{ id: `${info.loader}-${info.loaderVersion}`, primary: true }] },
    manifestType: "minecraftModpack",
    manifestVersion: 1,
    name: info.name,
    version: "1.0.0",
    author: "Monolab",
    files: [],
    overrides: "overrides",
  };
}

export async function lookUp(ids, get = fetch) {
  const out = [];
  for (let at = 0; at < ids.length; at += 100) {
    const answer = await get(`https://api.modrinth.com/v2/versions?ids=${encodeURIComponent(JSON.stringify(ids.slice(at, at + 100)))}`);
    if (!answer.ok) throw new Error(`Modrinth ${answer.status}`);
    out.push(...(await answer.json()));
  }
  return filesOf(out);
}

async function sha1(bytes) {
  const sum = await crypto.subtle.digest("SHA-1", bytes);
  return [...new Uint8Array(sum)].map((one) => one.toString(16).padStart(2, "0")).join("");
}

export async function fetchAll(files, tell, get = fetch) {
  const out = new Array(files.length);
  let next = 0;
  let done = 0;
  const work = async () => {
    while (next < files.length) {
      const index = next;
      next += 1;
      const answer = await get(files[index].url);
      if (!answer.ok) throw new Error(`${files[index].name}: ${answer.status}`);
      const bytes = new Uint8Array(await answer.arrayBuffer());
      if ((await sha1(bytes)) !== files[index].sha1) throw new Error(`${files[index].name}: damaged download`);
      out[index] = [files[index].name, bytes];
      done += 1;
      tell(done, files.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, work));
  return out;
}

export function changes(before, now) {
  const has = (list, one) => list.some((each) => each[0] === one[0]);
  return {
    added: now.filter((one) => !has(before, one)).map((one) => one[1]),
    gone: before.filter((one) => !has(now, one)).map((one) => one[1]),
  };
}
