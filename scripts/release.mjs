import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const fromAt = args.indexOf("--from");
const from = fromAt >= 0 ? args[fromAt + 1] : "dev";
const [version, notes] = args.filter((arg, at) => !arg.startsWith("--") && (fromAt < 0 || at !== fromAt + 1));

const run = (command, list, cwd = process.cwd()) =>
  execFileSync(command, list, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const git = (list, cwd) => run("git", list, cwd);
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
const passes = (list) => {
  try {
    git(list);
    return true;
  } catch {
    return false;
  }
};

if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !notes) fail("npm run release -- X.Y.Z notes.md [--from ref] [--dry]");
const notesPath = resolve(notes);
if (!readFileSync(notesPath, "utf8").trim()) fail("The notes file is empty.");
const tag = `v${version}`;

git(["fetch", "--quiet", "--tags", "origin"]);
if (git(["tag", "--list", tag])) fail(`${tag} already exists.`);
for (const branch of ["origin/dev", "origin/main"]) {
  if (!passes(["merge-base", "--is-ancestor", branch, from])) fail(`${from} does not contain ${branch}. Merge it first.`);
}

const folder = mkdtempSync(join(tmpdir(), "monolab-release-"));
const tree = join(folder, "tree");
let commit;
try {
  git(["worktree", "add", "--quiet", "--detach", tree, from]);
  run("node", [join(tree, "scripts/fmt-check.mjs"), tree]);
  const old = JSON.parse(readFileSync(join(tree, "package.json"), "utf8")).version;
  const order = (text) => text.split(".").reduce((sum, part) => sum * 1000 + Number(part), 0);
  if (order(version) <= order(old)) fail(`${version} is not newer than ${old}.`);

  const escaped = old.replaceAll(".", "\\.");
  const places = [
    ["package.json", new RegExp(`("version": ")${escaped}(")`), 1],
    ["package-lock.json", new RegExp(`("name": "[^"]+",\\s+"version": ")${escaped}(")`, "g"), 2],
    ["site/index.html", new RegExp(`(<b class="version">)${escaped}(</b>)`), 1],
    ["src-tauri/tauri.conf.json", new RegExp(`("version": ")${escaped}(")`), 1],
    ["src-tauri/Cargo.toml", new RegExp(`(name = "monolab"\\s+version = ")${escaped}(")`), 1],
    ["src-tauri/Cargo.lock", new RegExp(`(name = "monolab"\\s+version = ")${escaped}(")`), 1],
  ];
  for (const [path, pattern, expected] of places) {
    let count = 0;
    const text = readFileSync(join(tree, path), "utf8").replace(pattern, (_, before, after) => {
      count += 1;
      return before + version + after;
    });
    if (count !== expected) throw new Error(`${path}: ${count} places instead of ${expected}`);
    writeFileSync(join(tree, path), text);
  }
  git(["commit", "--quiet", "-am", `chore: version ${version}`], tree);
  commit = git(["rev-parse", "HEAD"], tree);
  console.log(git(["show", "--stat", "--format=%h %s", commit]));
} finally {
  passes(["worktree", "remove", "--force", tree]);
  rmSync(folder, { recursive: true, force: true });
}

if (dry) process.exit(0);

git(["tag", tag, commit]);
git(["push", "--quiet", "--atomic", "origin", `${commit}:refs/heads/dev`, `${commit}:refs/heads/main`, `refs/tags/${tag}`]);
console.log(`Pushed ${tag}. To update your dev branch: git merge --ff-only ${tag}`);

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let id = "";
for (let tries = 0; !id && tries < 30; tries += 1) {
  await wait(4000);
  id = run("gh", ["run", "list", "--workflow", "release.yml", "--branch", tag, "--json", "databaseId", "--jq", ".[0].databaseId // empty"]);
}
if (!id) fail("The Release workflow did not start.");
console.log(`Building: run ${id}`);
let state = "";
while (!state.startsWith("completed")) {
  await wait(15000);
  try {
    state = run("gh", ["run", "view", id, "--json", "status,conclusion", "--jq", '.status + " " + .conclusion']);
  } catch {
    console.error("Could not read the build state, trying again.");
  }
}
if (state !== "completed success") fail(`The Release workflow ended with: ${state}`);
run("gh", ["release", "edit", tag, "--notes-file", notesPath]);
console.log(run("gh", ["release", "view", tag, "--json", "url,assets", "--jq", ".url, .assets[].name"]));
