import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = join(root, "release", "vps");
const keys = process.env.MONOLAB_VPS_KEYS ?? join(homedir(), ".monolab-vps-keys");
const KEYS = ["grant-key.bin", "proxy-key.bin"];
const TEXT = /\.(sh|py|service|timer|toml|example|md)$|Caddyfile$/;

const missing = KEYS.filter((name) => !existsSync(join(keys, name)));
if (missing.length > 0) {
  console.error(`Missing in ${keys}: ${missing.join(", ")}. Apps carry the public half, so a new one can't replace them.`);
  process.exit(1);
}

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "relay", "crates/relay-proto", "site"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((one) => one && existsSync(join(root, one)));

rmSync(out, { recursive: true, force: true });
for (const file of files) {
  const to = join(out, file);
  mkdirSync(dirname(to), { recursive: true });
  if (TEXT.test(file)) writeFileSync(to, readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n"));
  else copyFileSync(join(root, file), to);
}
cpSync(join(out, "relay", "deploy", "guide.ko.md"), join(out, "README.md"));
mkdirSync(join(out, "keys"), { recursive: true });
for (const name of KEYS) copyFileSync(join(keys, name), join(out, "keys", name));
console.log(`${files.length} files and ${KEYS.length} keys in ${out}`);
