import { describe, expect, it } from "vitest";
import { explainTrouble, findPluginTroubles, findTrouble } from "./trouble";

const kind = (...lines: string[]) => findTrouble(lines)?.kind ?? null;

describe("findTrouble", () => {
  it("sees a port conflict on Paper, Velocity and Pumpkin", () => {
    expect(kind("[12:00:01 WARN]: **** FAILED TO BIND TO PORT!")).toBe("port");
    expect(kind("[12:00:01 ERROR]: Can't bind to /0.0.0.0:25577")).toBe("port");
    expect(kind("Only one usage of each socket address (protocol/network address/port) is normally permitted. (os error 10048)")).toBe("port");
  });

  it("reads the Java version a server needs", () => {
    expect(findTrouble(["java.lang.UnsupportedClassVersionError: org/bukkit/craftbukkit/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version only recognizes up to 61.0"])).toMatchObject({ kind: "java-old", detail: "21" });
    expect(findTrouble(["Unsupported Java detected (65.0). Only up to Java 17 is supported."])).toMatchObject({ kind: "java-new", detail: "17" });
  });

  it("tells memory problems apart", () => {
    expect(kind("java.lang.OutOfMemoryError: Java heap space")).toBe("memory");
    expect(kind("Error occurred during initialization of VM", "Could not reserve enough space for 33554432KB object heap")).toBe("heap");
    expect(findTrouble(["Unrecognized VM option 'UseFoo'"])).toMatchObject({ kind: "java-flag", detail: "UseFoo" });
  });

  it("covers worlds, files and mods", () => {
    expect(kind("Error: Unable to access jarfile server.jar")).toBe("jar");
    expect(kind("java.nio.file.FileSystemException: world\\session.lock: already locked")).toBe("lock");
    expect(kind("java.lang.RuntimeException: Attempted to load class net/minecraft/client/gui/screens/Screen for invalid dist DEDICATED_SERVER")).toBe("client-mod");
    expect(findTrouble(["	 - Mod 'Lithium' (lithium) 0.14 requires version 1.21 of minecraft"])).toMatchObject({ kind: "mod-needs", detail: "Lithium" });
    expect(kind("java.io.IOException: No space left on device")).toBe("disk-full");
  });

  it("forgets trouble from before the server came up", () => {
    expect(kind("Address already in use", '[12:00:09 INFO]: Done (3.2s)! For help, type "help"', "[12:05:00 INFO]: bye")).toBeNull();
  });

  it("ignores what players say", () => {
    expect(kind("[12:00:01 INFO]: <Steve> FAILED TO BIND TO PORT")).toBeNull();
    expect(kind("[12:00:01] [Server thread/INFO]: [Not Secure] <Steve> OutOfMemoryError")).toBeNull();
  });

  it("names the port in the title", () => {
    expect(explainTrouble({ kind: "port", detail: "", more: "" }, 25565).title).toContain("25565");
  });
});

describe("findPluginTroubles", () => {
  it("names the plugin and what it needs, once", () => {
    const lines = [
      "[12:00:01 ERROR]: [ModernPluginLoadingStrategy] Could not load 'plugins/Shop-1.0.jar' in folder 'plugins'",
      "org.bukkit.plugin.UnknownDependencyException: Unknown/missing dependency plugins: [Vault]. Please download and install these plugins to run 'Shop'.",
      "[12:00:02 ERROR]: Error occurred while enabling Warps v2.1 (Is it up to date?)",
      "[12:00:02 ERROR]: Error occurred while enabling Warps v2.1 (Is it up to date?)",
    ];
    expect(findPluginTroubles(lines)).toEqual([
      { kind: "plugin-needs", detail: "Shop-1.0.jar", more: "Vault" },
      { kind: "plugin-load", detail: "Warps", more: "" },
    ]);
  });
});
