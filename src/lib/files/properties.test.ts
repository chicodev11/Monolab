import { beforeAll, describe, expect, test } from "vitest";
import { setLanguage } from "../i18n";
import { CATEGORIES, KNOWN_KEYS, mergeProperties, propertyMatches, propertyMeta, propertySections, propertyUsed, starterProperties } from "./properties";

describe("table", () => {
  test("has unique keys and valid sections", () => {
    expect(new Set(KNOWN_KEYS).size).toBe(KNOWN_KEYS.length);
    for (const key of KNOWN_KEYS) {
      const meta = propertyMeta(key);
      expect(CATEGORIES).toContain(meta.category);
      expect(meta.known).toBe(true);
      expect(meta.label.length, key).toBeGreaterThan(0);
      expect(meta.description.length, key).toBeGreaterThan(0);
    }
  });

  test("knows every key in a real Paper 26.2 server.properties", () => {
    const real = "accepts-transfers allow-flight broadcast-console-to-ops broadcast-rcon-to-ops bug-report-link chat-spam-threshold-seconds command-spam-threshold-seconds debug difficulty enable-code-of-conduct enable-jmx-monitoring enable-query enable-rcon enable-status enforce-secure-profile enforce-whitelist entity-broadcast-range-percentage force-gamemode function-permission-level gamemode generate-structures generator-settings hardcore hide-online-players initial-disabled-packs initial-enabled-packs level-name level-seed level-type log-ips management-server-allowed-origins management-server-enabled management-server-host management-server-port management-server-secret management-server-tls-enabled management-server-tls-keystore management-server-tls-keystore-password max-chained-neighbor-updates max-players max-tick-time max-world-size motd network-compression-threshold online-mode op-permission-level pause-when-empty-seconds player-idle-timeout prevent-proxy-connections query.port rcon.password rcon.port region-file-compression require-resource-pack resource-pack resource-pack-id resource-pack-prompt resource-pack-sha1 server-ip server-port simulation-distance spawn-protection status-heartbeat-interval sync-chunk-writes text-filtering-config text-filtering-version use-native-transport view-distance white-list".split(" ");
    const unknown = real.filter((key) => !propertyMeta(key).known);
    expect(unknown).toEqual([]);
  });

  test("unknown keys go to advanced with their own name", () => {
    const meta = propertyMeta("some-mod-option");
    expect(meta).toEqual({ key: "some-mod-option", label: "some-mod-option", description: "", category: "Advanced", known: false });
  });
});

describe("sections", () => {
  beforeAll(() => setLanguage("en"));
  test("every known key has its own section", () => {
    const loose = propertySections(KNOWN_KEYS.map((key) => ({ key }))).find((one) => one.label === "Other settings");
    expect(loose).toBeUndefined();
  });
  test("keeps unknown keys together at the end", () => {
    const out = propertySections([{ key: "some-mod-option" }, { key: "motd" }]);
    expect(out.map((one) => [one.label, one.rows.length])).toEqual([["Shown in the server list", 1], ["Other settings", 1]]);
  });
  test("settings that depend on another one are used only when it is on", () => {
    const values: Record<string, string> = { "enable-rcon": "false", "resource-pack": "", "white-list": "true" };
    const valueOf = (key: string) => values[key];
    expect(propertyUsed("rcon.port", valueOf)).toBe(false);
    expect(propertyUsed("resource-pack-sha1", valueOf)).toBe(false);
    expect(propertyUsed("enforce-whitelist", valueOf)).toBe(true);
    expect(propertyUsed("query.port", valueOf)).toBe(true);
    expect(propertyUsed("motd", valueOf)).toBe(true);
  });
});

describe("search", () => {
  beforeAll(() => setLanguage("en"));
  test("searches labels, raw names and descriptions", () => {
    const meta = propertyMeta("view-distance");
    expect(propertyMatches(meta, "")).toBe(true);
    expect(propertyMatches(meta, meta.label.slice(0, 4))).toBe(true);
    expect(propertyMatches(meta, "VIEW-dist")).toBe(true);
    expect(propertyMatches(meta, meta.description.split(" ").slice(-2).join(" "))).toBe(true);
    expect(propertyMatches(meta, "no-such-word")).toBe(false);
  });
});

describe("a server that never started", () => {
  test("offers the connection port with names the table knows", () => {
    const rows = starterProperties();
    expect(rows.find((one) => one.key === "server-port")?.value).toBe("25565");
    for (const one of rows) expect(KNOWN_KEYS, one.key).toContain(one.key);
  });
  test("keeps what the server wrote meanwhile and only puts the edits on top", () => {
    const before = starterProperties();
    const shown = before.map((one) => (one.key === "server-port" ? { ...one, value: "25568" } : one));
    const onDisk = before.filter((one) => one.key !== "server-port").map((one) => (one.key === "motd" ? { ...one, value: "Mine" } : one));
    const out = mergeProperties(onDisk, shown, before);
    expect(out.find((one) => one.key === "motd")?.value).toBe("Mine");
    expect(out.find((one) => one.key === "server-port")?.value).toBe("25568");
  });
});
