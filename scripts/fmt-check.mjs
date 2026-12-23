import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const crates = ["src-tauri", "relay", "node", "crates/nbt", "crates/relay-proto", "crates/studio-format", "addon/pumpkin"];
const bad = crates.filter((crate) => {
  const done = spawnSync("cargo", ["fmt", "--check"], { cwd: resolve(root, crate), encoding: "utf8" });
  if (done.status) console.error(done.error?.message ?? done.stdout + done.stderr);
  return done.status !== 0;
});
if (bad.length) {
  console.error(`Run cargo fmt in: ${bad.join(", ")}`);
  process.exit(1);
}
console.log("Rust formatting is clean.");
