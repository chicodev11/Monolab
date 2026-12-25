import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./addon-gradle.mjs";

const VERSION = "3.53.0.0";
const KEPT = ["Windows/x86_64", "Windows/aarch64", "Mac/x86_64", "Mac/aarch64", "Linux/x86_64", "Linux/aarch64", "Linux-Musl/x86_64", "Linux-Musl/aarch64"];
const at = `https://repo1.maven.org/maven2/org/xerial/sqlite-jdbc/${VERSION}/sqlite-jdbc-${VERSION}.jar`;

async function fetched(url) {
  const answer = await fetch(url);
  if (!answer.ok) {
    throw new Error(`${url} answered ${answer.status}.`);
  }
  return Buffer.from(await answer.arrayBuffer());
}

function jar(args, cwd) {
  const done = spawnSync("jar", args, { cwd, stdio: "inherit" });
  if (done.status !== 0) {
    throw new Error(`jar exited with ${done.status}.`);
  }
}

const [bytes, sum] = await Promise.all([fetched(at), fetched(`${at}.sha256`).catch(() => null)]);
const digest = createHash("sha256").update(bytes).digest("hex");
if (sum && sum.toString("utf8").trim().split(/\s+/)[0] !== digest) {
  throw new Error("The SQLite download does not match its checksum.");
}
const work = mkdtempSync(join(tmpdir(), "monolab-sqlite-"));
const open = join(work, "open");
mkdirSync(open);
writeFileSync(join(work, "full.jar"), bytes);
jar(["xf", join(work, "full.jar")], open);
const natives = join(open, "org", "sqlite", "native");
for (const system of readdirSync(natives)) {
  for (const chip of readdirSync(join(natives, system))) {
    if (!KEPT.includes(`${system}/${chip}`)) {
      rmSync(join(natives, system, chip), { recursive: true });
    }
  }
}
const into = join(root, "src-tauri", "resources", "Monolab-sqlite.jar");
jar(["--create", "--no-manifest", "--date=2026-01-01T00:00:00Z", `--file=${into}`, "-C", open, "."], work);
rmSync(work, { recursive: true });
console.log(`Done: Monolab-sqlite.jar (${(statSync(into).size / 1024).toFixed(1)} KB, ${readFileSync(into).length} bytes)`);
