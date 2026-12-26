import { tr } from "../../lib/i18n";
import { relativeTime } from "../../lib/format";
import { bareId, plainName } from "../../lib/players/playerData";

export function playTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return tr("{0}d {1}h", [Math.floor(hours / 24), hours % 24]);
  if (hours > 0) return tr("{0}h {1}m", [hours, minutes % 60]);
  return tr("{0}m", [minutes]);
}

export function awayText(times: { lastSeen?: number; playSeconds?: number | null } | undefined): string {
  const seen = times?.lastSeen ? tr("Last seen {0}", [relativeTime(times.lastSeen)]) : tr("Offline");
  return times?.playSeconds && times.playSeconds >= 60 ? `${seen} · ${tr("Played {0}", [playTime(times.playSeconds)])}` : seen;
}

export function statLabel(id: string): string {
  const key = bareId(id);
  switch (key) {
    case "deaths":
      return tr("Deaths");
    case "mob_kills":
      return tr("Mobs killed");
    case "player_kills":
      return tr("Players killed");
    case "damage_dealt":
      return tr("Damage dealt");
    case "damage_taken":
      return tr("Damage taken");
    case "jump":
      return tr("Jumps");
    case "walk_one_cm":
      return tr("Walked");
    case "sprint_one_cm":
      return tr("Sprinted");
    case "crouch_one_cm":
      return tr("Sneaked");
    case "swim_one_cm":
      return tr("Swum");
    case "walk_on_water_one_cm":
      return tr("Walked on water");
    case "walk_under_water_one_cm":
      return tr("Walked under water");
    case "climb_one_cm":
      return tr("Climbed");
    case "fly_one_cm":
      return tr("Flown");
    case "fall_one_cm":
      return tr("Fallen");
    case "aviate_one_cm":
      return tr("By elytra");
    case "boat_one_cm":
      return tr("By boat");
    case "minecart_one_cm":
      return tr("By minecart");
    case "horse_one_cm":
      return tr("By horse");
    case "pig_one_cm":
      return tr("By pig");
    case "strider_one_cm":
      return tr("By strider");
    case "leave_game":
      return tr("Games quit");
    case "play_time":
    case "play_one_minute":
      return tr("Play time");
    case "total_world_time":
      return tr("Time with the world open");
    case "time_since_death":
      return tr("Time since last death");
    case "time_since_rest":
      return tr("Time since last sleep");
    case "sneak_time":
      return tr("Time sneaking");
    case "sleep_in_bed":
      return tr("Times slept");
    case "drop":
      return tr("Items dropped");
    case "open_chest":
      return tr("Chests opened");
    case "animals_bred":
      return tr("Animals bred");
    case "fish_caught":
      return tr("Fish caught");
    case "traded_with_villager":
      return tr("Villager trades");
    case "enchant_item":
      return tr("Items enchanted");
    default:
      return plainName(id);
  }
}

export function distance(centimeters: number): string {
  return centimeters >= 100_000 ? `${(centimeters / 100_000).toFixed(1)} km` : `${Math.round(centimeters / 100)} m`;
}

export function statValue(id: string, value: number): string {
  const key = bareId(id);
  if (key.endsWith("_one_cm")) return distance(value);
  if (key.startsWith("damage_")) return (value / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (/^(play_time|play_one_minute|total_world_time|sneak_time|time_since_.*)$/.test(key)) return playTime(value / 20);
  return Math.round(value).toLocaleString();
}
