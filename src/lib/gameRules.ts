import { tr } from "./i18n";

// Names and hints for Minecraft game rules, by their camelCase key.
export const gameRuleLabels: Record<string, { name: string; hint: string }> = {
  doDaylightCycle: { name: tr("Daylight cycle"), hint: tr("When off, time stays frozen.") },
  doWeatherCycle: { name: tr("Weather cycle"), hint: tr("When off, rain and thunder don't start automatically.") },
  keepInventory: { name: tr("Keep inventory"), hint: tr("When on, you keep your inventory on death.") },
  doFireTick: { name: tr("Fire spreads"), hint: tr("When off, fire does not spread.") },
  mobGriefing: { name: tr("Mob griefing"), hint: tr("Things like creeper explosions and endermen moving blocks.") },
  doMobSpawning: { name: tr("Natural mob spawning"), hint: tr("When off, natural spawning stops. Spawners are unaffected.") },
  doMobLoot: { name: tr("Mobs drop loot"), hint: "" },
  doTileDrops: { name: tr("Blocks drop items"), hint: tr("When off, mining drops nothing.") },
  doEntityDrops: { name: tr("Vehicles and item frames drop items"), hint: "" },
  naturalRegeneration: { name: tr("Natural regeneration"), hint: tr("When off, only items like golden apples restore health.") },
  fallDamage: { name: tr("Fall damage"), hint: "" },
  fireDamage: { name: tr("Fire damage"), hint: "" },
  drowningDamage: { name: tr("Drowning damage"), hint: "" },
  freezeDamage: { name: tr("Freeze damage"), hint: "" },
  pvp: { name: tr("PvP"), hint: tr("This option is also available in Server settings.") },
  showDeathMessages: { name: tr("Show death messages"), hint: tr("Death messages appear in chat.") },
  announceAdvancements: { name: tr("Announce advancements"), hint: "" },
  doImmediateRespawn: { name: tr("Immediate respawn"), hint: tr("When on, the death screen is skipped.") },
  spawnRadius: { name: tr("Spawn radius"), hint: tr("The radius around spawn where players can appear, in blocks.") },
  randomTickSpeed: { name: tr("Random tick speed"), hint: tr("The default is 3. Higher values increase server load.") },
  maxEntityCramming: { name: tr("Max entity cramming"), hint: tr("Exceeding this number of entities in one spot causes cramming damage. 0 disables it.") },
  doInsomnia: { name: tr("Phantoms spawn if you don't sleep"), hint: "" },
  doPatrolSpawning: { name: tr("Pillager patrols spawn"), hint: "" },
  doTraderSpawning: { name: tr("Wandering trader spawns"), hint: "" },
  doWardenSpawning: { name: tr("Wardens spawn"), hint: "" },
  disableRaids: { name: tr("Disable raids"), hint: tr("When on, village raids are disabled.") },
  playersSleepingPercentage: { name: tr("Players needed to skip the night"), hint: tr("A percentage. At 0, only one player needs to sleep to skip the night.") },
  sendCommandFeedback: { name: tr("Show command output in chat"), hint: "" },
  commandBlockOutput: { name: tr("Command block output to ops"), hint: "" },
  logAdminCommands: { name: tr("Log admin commands"), hint: "" },
  reducedDebugInfo: { name: tr("Reduce F3 debug info"), hint: tr("When on, hides details such as coordinates.") },
  doLimitedCrafting: { name: tr("Limited crafting"), hint: "" },
  spectatorsGenerateChunks: { name: tr("Spectators generate chunks"), hint: tr("When off, spectators don't generate new chunks.") },
  universalAnger: { name: tr("Universal anger"), hint: tr("Mobs attack everyone nearby, not just the attacker.") },
  forgiveDeadPlayers: { name: tr("Forgive dead players"), hint: "" },
  enderPearlsVanishOnDeath: { name: tr("Ender pearls vanish on death"), hint: "" },
  projectilesCanBreakBlocks: { name: tr("Projectiles break blocks"), hint: "" },
  tntExplodes: { name: tr("TNT explodes"), hint: "" },
  blockExplosionDropDecay: { name: tr("Explosions destroy block drops"), hint: tr("When on, only some blocks drop as items.") },
  mobExplosionDropDecay: { name: tr("Mob explosions destroy block drops"), hint: "" },
  tntExplosionDropDecay: { name: tr("TNT destroys block drops"), hint: "" },
  waterSourceConversion: { name: tr("Infinite water"), hint: "" },
  lavaSourceConversion: { name: tr("Infinite lava"), hint: "" },
  snowAccumulationHeight: { name: tr("Snow accumulation height"), hint: "" },
  globalSoundEvents: { name: tr("Global sounds"), hint: tr("Plays global sounds, like when the Ender Dragon dies, to the whole server.") },
  doVinesSpread: { name: tr("Vines spread"), hint: "" },
  maxCommandChainLength: { name: tr("Max command chain length"), hint: "" },
  spawnChunkRadius: { name: tr("Spawn chunk radius"), hint: tr("Higher values increase server load.") },
  minecartMaxSpeed: { name: tr("Max minecart speed"), hint: "" },
  locatorBar: { name: tr("Location bar"), hint: "" },
};

export function ruleKey(key: string): string {
  if (!key.includes(":")) return key;
  const bare = key.slice(key.indexOf(":") + 1);
  const renamed: Record<string, string> = {
    advance_time: "doDaylightCycle",
    advance_weather: "doWeatherCycle",
    block_drops: "doTileDrops",
    entity_drops: "doMobLoot",
    mob_griefing: "mobGriefing",
  };
  return renamed[bare] ?? bare.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
}
export function gameRuleName(key: string): string {
  return gameRuleLabels[ruleKey(key)]?.name ?? key;
}

export function ruleMatches(key: string, query: string): boolean {
  const want = query.trim().toLowerCase();
  if (!want) return true;
  const known = gameRuleLabels[ruleKey(key)];
  return `${key} ${known?.name ?? ""} ${known?.hint ?? ""}`
    .toLowerCase()
    .includes(want);
}
