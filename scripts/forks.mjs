import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const near = (...names) => names.map((one) => resolve(root, "..", one)).find(existsSync);
const pumpkin = option("--pumpkin") ?? near("PumpkinMC", "pumpkinmc", join("..", ".pumpkinmc", "PumpkinMC"));
const nova = option("--nova") ?? near("Horizon", "horizon");
const build = !args.includes("--skip-build");
const quick = args.includes("--quick");
const exe = process.platform === "win32" ? ".exe" : "";
const forkBuildText = option("--build") ?? process.env.MONOLAB_FORK_BUILD ?? "0";
if (!/^\d+$/.test(forkBuildText.trim())) {
  console.error(`The fork build number must be a whole number, got "${forkBuildText}".`);
  process.exit(1);
}
const forkBuild = Number(forkBuildText.trim());
const out = join(root, "src-tauri", "forks");

if (!pumpkin && !nova) {
  console.error("Neither fork checkout was found. Pass --pumpkin DIR and/or --nova DIR.");
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const cargo = (cwd, cargoArgs) => execFileSync("cargo", cargoArgs, { cwd, stdio: "inherit" });

writeFileSync(join(out, "fork.json"), `${JSON.stringify({ build: forkBuild })}\n`);

if (pumpkin) {
  if (build) cargo(pumpkin, ["build", ...(quick ? ["--profile", "quick"] : ["--release"]), "--locked", "-p", "pumpkin"]);
  cpSync(join(pumpkin, "target", quick ? "quick" : "release", `pumpkin${exe}`), join(out, `pumpkin${exe}`));
  cpSync(join(pumpkin, "LICENSE"), join(out, "PumpkinMC-LICENSE.txt"));
  console.log(`PumpkinMC fork from ${pumpkin} (build ${forkBuild})`);
}

if (nova) {
  if (build) {
    cargo(nova, ["build", "--release", "--locked", "-p", "horizon-prepare"]);
    cargo(nova, ["build", "--release", "--locked", "-p", "horizon-client", "--no-default-features", "--features", "audio,controllers"]);
  }
  const dir = join(out, "nova");
  mkdirSync(dir, { recursive: true });
  for (const program of ["horizon-client", "horizon-prepare"]) {
    cpSync(join(nova, "target", "release", `${program}${exe}`), join(dir, `${program}${exe}`));
  }
  cpSync(join(nova, "research-lock.json"), join(dir, "research-lock.json"));
  cpSync(join(nova, "mods", "horizon", "src", "test", "java"), join(dir, "mods", "horizon", "src", "test", "java"), { recursive: true });
  cpSync(join(nova, "LICENSE"), join(dir, "LICENSE.txt"));
  cpSync(join(nova, "THIRD_PARTY_NOTICES.md"), join(dir, "THIRD_PARTY_NOTICES.md"));
  console.log(`Nova from ${nova}`);
}
console.log(`Forks laid out in ${out}`);
