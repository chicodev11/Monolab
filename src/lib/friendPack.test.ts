import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error the site ships plain JavaScript
import { changes, crc32, curseManifest, filesOf, mrpackIndex, zip } from "../../site/pack.js";

const info = { name: "Our server", version: "1.21.1", loader: "neoforge", loaderVersion: "21.1.77" };
const version = {
  project_id: "AANobbMI",
  files: [
    { primary: false, filename: "sources.jar", url: "https://cdn.modrinth.com/s.jar", size: 1, hashes: { sha1: "a", sha512: "b" } },
    { primary: true, filename: "../../sodium.jar", url: "https://cdn.modrinth.com/data/x/sodium.jar", size: 9, hashes: { sha1: "c", sha512: "d" } },
  ],
};

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((done) => {
    const reader = new FileReader();
    reader.onload = () => done(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });
}

describe("friend packs", () => {
  it("names the loader so launchers don't make a vanilla profile", () => {
    const index = mrpackIndex(info, filesOf([version]));
    expect(index.dependencies).toEqual({ minecraft: "1.21.1", neoforge: "21.1.77" });
    expect(index.files[0].path).toBe("mods/sodium.jar");
    expect(curseManifest(info).minecraft.modLoaders[0].id).toBe("neoforge-21.1.77");
  });

  it("only takes files from Modrinth", () => {
    expect(filesOf([{ files: [{ ...version.files[1], url: "https://evil.example/a.jar" }] }])).toEqual([]);
  });

  it("knows the standard checksum", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a zip other tools can read", async () => {
    const made = zip([["manifest.json", '{"a":1}'], ["overrides/mods/한글.jar", new Uint8Array([1, 2, 3])]]);
    const path = join(mkdtempSync(join(tmpdir(), "pack-")), "a.zip");
    writeFileSync(path, await bytesOf(made));
    let python = "python3";
    try {
      execFileSync(python, ["--version"], { stdio: "ignore" });
    } catch {
      python = "python";
    }
    const code = "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(len(z.namelist()),z.read('manifest.json').decode())";
    expect(execFileSync(python, ["-c", code, path], { encoding: "utf8" }).trim()).toBe('2 {"a":1}');
  });

  it("tells what changed since the last visit", () => {
    expect(changes([["1", "A"], ["2", "B"]], [["2", "B"], ["3", "C"]])).toEqual({ added: ["C"], gone: ["A"] });
  });
});
