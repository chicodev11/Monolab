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
  const files = [join(shared, "Json.java"), join(shared, "LiveFeed.java"), join(tests, "cc", "mnlab", "addon", "LiveFeedTest.java")];
  if (run("javac", ["-encoding", "UTF-8", "-d", out, ...files])) {
    run("java", ["-cp", out, "cc.mnlab.addon.LiveFeedTest", join(tests, "watch.json")]);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
