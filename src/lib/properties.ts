import { tk, tr } from "./i18n";

export const CATEGORIES = [tk("General"), tk("Gameplay"), tk("Worlds"), tk("Players & security"), tk("Network"), tk("Performance"), tk("Advanced")] as const;
export type Category = (typeof CATEGORIES)[number];

export type PropertyMeta = {
  key: string;
  label: string;
  description: string;
  category: Category;
  known: boolean;
};

type Row = readonly [key: string, category: Category, label: string, description: string];

const ROWS: readonly Row[] = [
  ["motd", "General", tk("Server description (MOTD)"), tk("The line shown below the server name in the server list. Supports color codes (§).")],
  ["server-port", "General", tk("Connection port"), tk("The port friends use to connect. Changing it also changes the connection address.")],
  ["max-players", "General", tk("Max players"), tk("The maximum number of players who can be online at once.")],
  ["level-name", "General", tk("World folder name"), tk("The world folder name inside the server folder. Changing it creates a new world.")],
  ["enable-status", "General", tk("Show in server list"), tk("When off, the server list shows no player count or description.")],
  ["bug-report-link", "General", tk("Bug report URL"), tk("The URL opened by the in-game pause menu's 'Report bug' button.")],
  ["gamemode", "Gameplay", tk("Game mode"), tk("The game mode for first-time players.")],
  ["force-gamemode", "Gameplay", tk("Force game mode"), tk("When on, players return to the default game mode each time they join.")],
  ["difficulty", "Gameplay", tk("Difficulty"), tk("Controls mob damage, hunger and similar settings.")],
  ["hardcore", "Gameplay", tk("Hardcore"), tk("On death, you become a spectator and can't respawn.")],
  ["pvp", "Gameplay", tk("PvP"), tk("When off, players can't attack each other.")],
  ["allow-flight", "Gameplay", tk("Allow flight"), tk("Allows flying in survival without being kicked, including modded flight that might be mistaken for cheating.")],
  ["spawn-monsters", "Gameplay", tk("Mob spawning"), tk("When off, hostile mobs do not spawn.")],
  ["enable-command-block", "Gameplay", tk("Enable command blocks"), tk("Lets command blocks run.")],
  ["spawn-protection", "Gameplay", tk("Spawn protection radius"), tk("The radius around spawn where only operators can edit blocks. 0 disables protection.")],
  ["player-idle-timeout", "Gameplay", tk("Idle kick"), tk("Kicks players after this many minutes of inactivity. 0 disables idle kicks.")],
  ["pause-when-empty-seconds", "Gameplay", tk("Stop when empty"), tk("Pauses server ticks after this many seconds with no players online.")],
  ["level-seed", "Worlds", tk("World seed"), tk("Used when creating a new world. Has no effect on an existing one.")],
  ["level-type", "Worlds", tk("Level type"), tk("The terrain for new worlds, such as flat, large biomes or amplified.")],
  ["generate-structures", "Worlds", tk("Generate structures"), tk("Whether villages, strongholds and other structures generate.")],
  ["generator-settings", "Worlds", tk("Generator settings"), tk("Detailed terrain settings (JSON), such as flat world options.")],
  ["allow-nether", "Worlds", tk("Allow Nether"), tk("When off, Nether portals don't work.")],
  ["max-world-size", "Worlds", tk("Max world size"), tk("Radius of the world border in blocks.")],
  ["initial-enabled-packs", "Worlds", tk("Initially enabled data packs"), tk("Data packs enabled from the start in a new world.")],
  ["initial-disabled-packs", "Worlds", tk("Initially disabled data packs"), tk("Data packs disabled from the start in a new world.")],
  ["region-file-compression", "Worlds", tk("Region file compression"), tk("How world files are compressed.")],
  ["online-mode", "Players & security", tk("Online mode"), tk("When off, anyone can join with any name. Keep the whitelist on if you disable this.")],
  ["white-list", "Players & security", tk("Whitelist"), tk("When on, only players on the whitelist can join.")],
  ["enforce-whitelist", "Players & security", tk("Enforce whitelist"), tk("When on, players removed from the whitelist are kicked immediately.")],
  ["op-permission-level", "Players & security", tk("Operator permission level"), tk("The command permission level for operators (1–4).")],
  ["function-permission-level", "Players & security", tk("Function permission level"), tk("The permission level for data pack functions (1–4).")],
  ["enforce-secure-profile", "Players & security", tk("Require signed chat"), tk("When on, only signed chat is accepted. Some mods and proxies may be incompatible.")],
  ["hide-online-players", "Players & security", tk("Hide players"), tk("Hides online players from the server list.")],
  ["prevent-proxy-connections", "Players & security", tk("Block proxy connections"), tk("Blocks connections through VPNs and proxies.")],
  ["log-ips", "Players & security", tk("Log IPs"), tk("Whether to record IP addresses in connection logs.")],
  ["accepts-transfers", "Players & security", tk("Receive server transfer"), tk("Whether to accept players transferred from another server.")],
  ["text-filtering-config", "Players & security", tk("Chat filter settings"), tk("The configuration file for a chat filtering service. Usually left empty.")],
  ["text-filtering-version", "Players & security", tk("Chat filter version"), tk("The version number of the chat filter configuration.")],
  ["enable-code-of-conduct", "Players & security", tk("Show code of conduct"), tk("When on, first-time players must accept the code of conduct.")],
  ["broadcast-console-to-ops", "Players & security", tk("Send console output to ops"), tk("Also shows console command output to operators.")],
  ["broadcast-rcon-to-ops", "Players & security", tk("Send RCON output to ops"), tk("Also shows RCON command output to operators.")],
  ["chat-spam-threshold-seconds", "Players & security", tk("Chat spam window (s)"), tk("Talking too much within this window counts as spam.")],
  ["command-spam-threshold-seconds", "Players & security", tk("Command spam window (s)"), tk("Running too many commands within this window counts as spam.")],
  ["server-ip", "Network", tk("Server IP"), tk("The address to listen on if the computer has several. Usually left empty.")],
  ["enable-rcon", "Network", tk("Enable RCON"), tk("Allows console commands from outside the app. Useful for servers the app didn't start.")],
  ["rcon.port", "Network", tk("RCON port"), tk("Only for remote console tools, not for joining. The connection port is under General.")],
  ["rcon.password", "Network", tk("RCON password"), tk("The RCON password. RCON stays off if this is empty.")],
  ["enable-query", "Network", tk("Enable query"), tk("Opens the query protocol that reports server status.")],
  ["query.port", "Network", tk("Query port"), tk("Only for status tools, not for joining. The connection port is under General.")],
  ["network-compression-threshold", "Network", tk("Network compression threshold"), tk("Compresses packets larger than this size in bytes. -1 disables compression.")],
  ["rate-limit", "Network", tk("Rate limit"), tk("The number of packets each player can send per second. 0 means no limit.")],
  ["use-native-transport", "Network", tk("Use native transport"), tk("Uses the faster native networking on Linux.")],
  ["resource-pack", "Network", tk("Resource pack URL"), tk("The resource pack URL offered to players when they join.")],
  ["resource-pack-sha1", "Network", tk("Resource pack hash"), tk("The resource pack file's SHA-1 hash, used to check for changes.")],
  ["resource-pack-id", "Network", tk("Resource pack ID"), tk("UUID that identifies the resource pack.")],
  ["resource-pack-prompt", "Network", tk("Resource pack prompt"), tk("The message shown when players are asked to download the resource pack.")],
  ["require-resource-pack", "Network", tk("Require resource pack"), tk("Players who decline the resource pack can't join.")],
  ["status-heartbeat-interval", "Network", tk("Status heartbeat interval"), tk("How often (seconds) the server announces its status.")],
  ["view-distance", "Performance", tk("View distance"), tk("The radius of chunks sent to each player. Lower values reduce server load.")],
  ["simulation-distance", "Performance", tk("Simulation distance"), tk("The radius of chunks where mobs and crops tick. Keep this below the view distance.")],
  ["entity-broadcast-range-percentage", "Performance", tk("Entity broadcast range"), tk("How far mobs are visible, as a percentage of the default.")],
  ["max-tick-time", "Performance", tk("Max tick time"), tk("Shuts down the server if a tick takes longer than this many milliseconds. -1 disables this check.")],
  ["max-chained-neighbor-updates", "Performance", tk("Max chained neighbor updates"), tk("The maximum number of chained neighbor updates a block can trigger.")],
  ["sync-chunk-writes", "Performance", tk("Sync chunk writes"), tk("Whether to save chunks to disk immediately. Turning this off is faster, but a crash may cause some data loss.")],
  ["debug", "Advanced", tk("Debug"), tk("Records detailed logs for debugging.")],
  ["enable-jmx-monitoring", "Advanced", tk("JMX monitoring"), tk("Exposes server status over JMX.")],
  ["management-server-enabled", "Advanced", tk("Enable management server"), tk("A management server that external tools can connect to.")],
  ["management-server-host", "Advanced", tk("Management server address"), tk("Address the management server listens on.")],
  ["management-server-port", "Advanced", tk("Management server port"), tk("Port the management server listens on.")],
  ["management-server-secret", "Advanced", tk("Management server secret"), tk("Key used to connect to the management server.")],
  ["management-server-allowed-origins", "Advanced", tk("Management server allowed origins"), tk("Origins allowed to connect to the management server.")],
  ["management-server-tls-enabled", "Advanced", tk("Management server TLS"), tk("Whether the management server connection is encrypted.")],
  ["management-server-tls-keystore", "Advanced", tk("Management server keystore"), tk("The file containing the TLS certificate.")],
  ["management-server-tls-keystore-password", "Advanced", tk("Management server keystore password"), tk("The keystore file's password.")],
  ["seed", "Worlds", tk("Seed"), tk("Used when creating a new world.")],
  ["default_level_name", "Worlds", tk("World folder name"), tk("Name of the world folder inside the server folder.")],
  ["world.autosave_ticks", "Worlds", tk("Autosave interval (ticks)"), tk("The interval between world saves, in ticks.")],
  ["default_difficulty", "Gameplay", tk("Difficulty"), tk("Controls mob damage, hunger and similar settings.")],
  ["default_gamemode", "Gameplay", tk("Game mode"), tk("The game mode for first-time players.")],
  ["force_gamemode", "Gameplay", tk("Force game mode"), tk("When on, players return to the default game mode each time they join.")],
  ["allow_nether", "Gameplay", tk("Allow Nether"), tk("When off, Nether portals don't work.")],
  ["allow_end", "Gameplay", tk("Allow the End"), tk("When off, End portals don't work.")],
  ["pvp.enabled", "Gameplay", tk("PvP"), tk("When off, players can't attack each other.")],
  ["tps", "Performance", tk("Target TPS"), tk("The target number of ticks per second. Usually 20.")],
  ["white_list", "Players & security", tk("Whitelist"), tk("When on, only players on the whitelist can join.")],
  ["enforce_whitelist", "Players & security", tk("Enforce whitelist"), tk("When on, players removed from the whitelist are kicked immediately.")],
  ["op_permission_level", "Players & security", tk("OP permission level"), tk("The command permission level for operators.")],
  ["scrub_ips", "Players & security", tk("Hide IPs in logs"), tk("Masks IP addresses in logs.")],
  ["allow_chat_reports", "Players & security", tk("Allow chat reports"), tk("Allows players to report chat messages.")],
  ["use_favicon", "General", tk("Use server icon"), tk("Whether to show an icon in the server list.")],
  ["favicon_path", "General", tk("Server icon file"), tk("The path to the server icon image.")],
  ["networking.java.address", "Network", tk("Java address"), tk("Address and port Java Edition players connect to.")],
  ["networking.java.online_mode", "Players & security", tk("Online mode"), tk("When off, anyone can join under any name.")],
  ["networking.java.max_players", "General", tk("Max players"), tk("The maximum number of players who can be online at once.")],
  ["networking.java.view_distance", "Performance", tk("View distance"), tk("Chunk radius sent to each player.")],
  ["networking.java.simulation_distance", "Performance", tk("Simulation distance"), tk("The radius of chunks where mobs and crops tick.")],
  ["networking.java.motd", "General", tk("Server description (MOTD)"), tk("The line shown under the name in the server list.")],
  ["networking.java.encryption", "Network", tk("Encryption"), tk("Whether connections are encrypted.")],
  ["networking.bedrock.enabled", "Network", tk("Bedrock connections"), tk("Lets Bedrock Edition players join too.")],
  ["networking.bedrock.max_players", "Network", tk("Bedrock max players"), tk("How many Bedrock players can be online.")],
  ["networking.bedrock.motd", "Network", tk("Bedrock MOTD"), tk("The line shown in the Bedrock server list.")],
  ["networking.rcon.enabled", "Network", tk("RCON"), tk("Lets commands be sent from outside.")],
  ["networking.rcon.address", "Network", tk("RCON address"), tk("Address and port RCON listens on.")],
  ["networking.rcon.password", "Network", tk("RCON password"), tk("Password for RCON.")],
  ["networking.query.enabled", "Network", tk("Query"), tk("Opens the query protocol that reports server status.")],
  ["networking.lan_broadcast.enabled", "Network", tk("LAN broadcast"), tk("Announces the server on the local network.")],
  ["chat.format", "Gameplay", tk("Chat format"), tk("The format of chat messages.")],
  ["plugins.enabled", "Advanced", tk("Enable plugins"), tk("Whether plugins are loaded.")],
  ["plugins.hot_reload", "Advanced", tk("Hot-reload plugins"), tk("Reloads plugins when their files change.")],
  ["logging.level", "Advanced", tk("Log level"), tk("How detailed the log is.")],
];

const byKey = new Map<string, Row>(ROWS.map((row) => [row[0], row]));

export const KNOWN_KEYS: readonly string[] = ROWS.map((row) => row[0]);

export function propertyMeta(key: string): PropertyMeta {
  const row = byKey.get(key);
  if (!row) return { key, label: key, description: "", category: "Advanced", known: false };
  return { key, label: tr(row[2]), description: tr(row[3]), category: row[1], known: true };
}

export function propertyMatches(meta: PropertyMeta, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    meta.key.toLowerCase().includes(needle) ||
    meta.label.toLowerCase().includes(needle) ||
    meta.description.toLowerCase().includes(needle)
  );
}

export function propertyOrder(key: string): number {
  const at = KNOWN_KEYS.indexOf(key);
  return at < 0 ? Number.MAX_SAFE_INTEGER : at;
}
