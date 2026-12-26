import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./addon-gradle.mjs";

const out = mkdtempSync(join(tmpdir(), "monolab-addon-"));
const run = (tool, args) => {
  const done = spawnSync(tool, args, { cwd: root, stdio: "inherit" });
  if (done.error) throw new Error(`${tool} was not found. The add-on tests need a JDK (21 or newer).`);
  if (done.status !== 0) process.exitCode = 1;
  return done.status === 0;
};

try {
  const shared = join(root, "addon", "shared", "cc", "mnlab", "addon");
  const tests = join(root, "addon", "tests");
  const at = (folder, name) => join(folder, ...(folder === tests ? ["cc", "mnlab", "addon"] : []), `${name}.java`);
  const files = [...["Json", "MiniJson", "WatchLine", "LiveFeed", "DeathLog", "RollbackPlan", "RelayPeers", "DriveOrder", "DrivePace", "DriveStride", "Pregen", "FreshChunks", "NetBook", "Studio", "StudioData", "StudioAnnouncements", "StudioMarkup", "StudioVars", "AddonConfig"].map((name) => at(shared, name)), ...["LiveFeedTest", "DeathLogTest", "RollbackPlanTest", "RelayPeersTest", "DrivePaceTest", "PregenTest", "FreshChunksTest", "NetBookTest", "StudioMarkupTest"].map((name) => at(tests, name))];
  if (run("javac", ["-encoding", "UTF-8", "-d", out, ...files])) {
    run("java", ["-cp", out, "cc.mnlab.addon.LiveFeedTest", join(tests, "watch.json"), join(tests, "watch-line.txt"), join(tests, "watch-blocks.txt")]);
    run("java", ["-cp", out, "cc.mnlab.addon.DeathLogTest", join(tests, "deaths.json")]);
    run("java", ["-cp", out, "cc.mnlab.addon.RollbackPlanTest"]);
    run("java", ["-cp", out, "cc.mnlab.addon.RelayPeersTest"]);
    run("java", ["-cp", out, "cc.mnlab.addon.DrivePaceTest"]);
    run("java", ["-cp", out, "cc.mnlab.addon.PregenTest"]);
    run("java", ["-cp", out, "cc.mnlab.addon.FreshChunksTest", join(tests, "ground.txt")]);
    run("java", ["-cp", out, "cc.mnlab.addon.NetBookTest"]);
    run("java", ["-cp", out, "cc.mnlab.addon.StudioMarkupTest"]);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
