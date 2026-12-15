import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = process.env.GH_REPO || "chicodev11/Monolab";
const RELEASE = "updates";

const fail = (message) => {
  console.error(`updates-manifest: ${message}`);
  process.exit(1);
};

const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--dry-run") flags.dryRun = true;
  else if (arg === "--min-app" || arg === "--notes" || arg === "--min-fork" || arg === "--to" || arg === "--base") {
    if (i + 1 >= argv.length) fail(`${arg} needs a value.`);
    flags[arg.slice(2)] = argv[++i];
  } else if (arg.startsWith("--")) fail(`unknown option ${arg}.`);
  else positional.push(arg);
}

const [kind, numberText, dirArg] = positional;
if (!["addon", "fork"].includes(kind) || !numberText || !dirArg || positional.length !== 3) {
  fail("usage: updates-manifest.mjs addon|fork <number> <dir> [--min-app X] [--notes \"...\"] [--min-fork N] [--dry-run]");
}
if (!/^\d+$/.test(numberText)) fail(`<number> must be a whole number, got "${numberText}".`);
const number = Number(numberText);
const dir = resolve(dirArg);
if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`${dir} is not a folder.`);
if (flags["min-fork"] !== undefined) {
  if (kind !== "addon") fail("--min-fork is only for addon.");
  if (!/^\d+$/.test(flags["min-fork"])) fail(`--min-fork must be a whole number, got "${flags["min-fork"]}".`);
}

const minApp = flags["min-app"] ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(minApp)) fail(`--min-app must be a version like 1.0.2, got "${minApp}".`);
const notes = flags.notes ?? "";
const to = flags.to ?? "github";
if (!["ovh", "github"].includes(to)) fail(`--to must be ovh or github, got "${to}".`);
const OVH_URL = "https://mnlab.cc/updates/";
const OVH_DIR = "/var/lib/monolab-updates";
const ovhHost = process.env.MONOLAB_OVH_HOST || "root@15.235.253.119";
const ovhKey = process.env.MONOLAB_OVH_KEY || join(homedir(), ".ssh", "monolab-relay");
if (flags.base !== undefined && !/^https:\/\/.+\/$/.test(flags.base)) fail(`--base must be an https:// address ending in /, got "${flags.base}".`);
const baseFor = (name) =>
  to === "ovh" ? `${OVH_URL}${name}/` : (flags.base ?? `https://github.com/${repo}/releases/download/${name}/`);

const digest = (path) => {
  const bytes = readFileSync(path);
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
};

const names = readdirSync(dir).filter((name) => statSync(join(dir, name)).isFile()).sort();
const files = {};
let section;

if (kind === "addon") {
  const addonName = /^Monolab-(?:(?:fabric|mod|pumpkin)-.+-)?(\d+)\.(jar|wasm)$/;
  for (const name of names) {
    const found = name.match(addonName);
    if (!found) continue;
    if (Number(found[1]) !== number) fail(`${name} is not add-on ${number}.`);
    const entry = digest(join(dir, name));
    if (flags["min-fork"] !== undefined && name.startsWith("Monolab-pumpkin-") && name.endsWith(".wasm")) {
      entry.minFork = Number(flags["min-fork"]);
    }
    files[name] = entry;
  }
  if (!Object.keys(files).length) fail(`no add-on files (Monolab-*.jar / .wasm) in ${dir}.`);
  section = {
    version: number,
    minApp,
    notes,
    base: baseFor(`addon-${number}`),
    files,
  };
} else {
  const forkName = /^pumpkin-(windows|linux|macos)-(x86_64|aarch64)(\.exe)?$/;
  for (const name of names) {
    const found = name.match(forkName);
    if (!found) continue;
    if ((found[1] === "windows") !== Boolean(found[3])) fail(`${name}: only the Windows build ends in .exe.`);
    files[`${found[1]}-${found[2]}`] = { name, ...digest(join(dir, name)) };
  }
  if (!Object.keys(files).length) fail(`no fork files (pumpkin-<os>-<arch>[.exe]) in ${dir}.`);
  section = {
    build: number,
    minApp,
    notes,
    base: baseFor(`fork-${number}`),
    files,
  };
}

const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...options });

let current = { schema: 1 };
const work = flags.dryRun ? null : mkdtempSync(join(tmpdir(), "monolab-updates-"));

if (work) {
  try {
    if (to === "ovh") {
      const reply = await fetch(`${OVH_URL}updates.json`, { cache: "no-store" });
      if (!reply.ok) throw new Error(String(reply.status));
      current = JSON.parse(await reply.text());
    } else {
      run("gh", ["release", "download", RELEASE, "--repo", repo, "--pattern", "updates.json", "--dir", work, "--clobber"]);
      current = JSON.parse(readFileSync(join(work, "updates.json"), "utf8"));
    }
    console.log(`Current list: addon ${current.addon?.version ?? "-"}, fork ${current.fork?.build ?? "-"}`);
  } catch {
    console.log(`No updates.json on ${to} yet; starting a new list.`);
    current = { schema: 1 };
  }
  if (current.schema !== 1) fail(`the current updates.json has schema ${current.schema}; this script writes schema 1.`);
  const previous = kind === "addon" ? current.addon?.version : current.fork?.build;
  if (typeof previous === "number" && number < previous) {
    fail(`${kind} ${number} is older than the listed ${previous}. Numbers only go up.`);
  }
}

const next = { ...current, schema: 1, [kind]: section };
const text = `${JSON.stringify(next, null, 2)}\n`;

if (flags.dryRun) {
  process.stdout.write(text);
  process.exit(0);
}

if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  const keyFile = join(homedir(), ".monolab", "updater.key");
  if (!existsSync(keyFile)) fail("TAURI_SIGNING_PRIVATE_KEY is not set and ~/.monolab/updater.key is missing.");
  process.env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyFile, "utf8");
}
process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
const listPath = join(work, "updates.json");
const sigPath = `${listPath}.sig`;
rmSync(sigPath, { force: true });
writeFileSync(listPath, text);
execFileSync("npx", ["--no-install", "tauri", "signer", "sign", listPath], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (!existsSync(sigPath)) fail(`tauri signer did not write ${sigPath}.`);

if (to === "ovh") {
  const folder = `${OVH_DIR}/${kind}-${number}`;
  const ssh = ["-i", ovhKey, "-o", "BatchMode=yes"];
  run("ssh", [...ssh, ovhHost, `install -d -m 755 ${folder}`], { stdio: "inherit" });
  const listed = kind === "addon" ? Object.keys(files) : Object.values(files).map((one) => one.name);
  run("scp", [...ssh, ...listed.map((name) => join(dir, name)), `${ovhHost}:${folder}/`], { stdio: "inherit" });
  run("scp", [...ssh, listPath, `${ovhHost}:${OVH_DIR}/updates.json.new`], { stdio: "inherit" });
  run("scp", [...ssh, sigPath, `${ovhHost}:${OVH_DIR}/updates.json.sig.new`], { stdio: "inherit" });
  run("ssh", [...ssh, ovhHost,
    `cd ${OVH_DIR} && chmod 644 updates.json.new updates.json.sig.new ${folder}/* && mv updates.json.new updates.json && mv updates.json.sig.new updates.json.sig`,
  ], { stdio: "inherit" });
  rmSync(work, { recursive: true, force: true });
  console.log(`${OVH_URL}updates.json now lists ${kind} ${number} (${Object.keys(files).length} files).`);
  process.exit(0);
}

try {
  run("gh", ["release", "view", RELEASE, "--repo", repo, "--json", "tagName"]);
} catch {
  run("gh", [
    "release", "create", RELEASE, "--repo", repo, "--latest=false",
    "--title", "Update list",
    "--notes", "Holds updates.json (and its signature), which the app reads to update add-ons and the PumpkinMC fork.",
  ]);
}
run("gh", ["release", "upload", RELEASE, listPath, sigPath, "--repo", repo, "--clobber"], { stdio: "inherit" });
rmSync(work, { recursive: true, force: true });
console.log(`updates.json now lists ${kind} ${number} (${Object.keys(files).length} files).`);
