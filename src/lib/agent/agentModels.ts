import { tk, tr } from "../i18n";

export type AgentModel = { value: string; label: string; hint?: string; since?: string };

const MODEL_KEY = "monolab-claude-model-v2";
const VERSION_KEY = "monolab-claude-version";
const CLAUDE_MODELS: (AgentModel & { word?: boolean })[] = [
  { value: "default", label: tk("Auto"), word: true },
  { value: "opusplan", label: tk("Plan: Opus, work: Sonnet"), word: true },
  { value: "claude-opus-5-6", label: "Opus 5.6", since: "2.1.354" },
  { value: "claude-fable-5-2", label: "Fable 5.2" },
  { value: "claude-sonnet-5-6", label: "Sonnet 5.6", since: "2.1.354" },
  { value: "claude-haiku-5-5", label: "Haiku 5.5" },
  { value: "claude-opus-5-5", label: "Opus 5.5" },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { value: "claude-opus-5", label: "Opus 5" },
  { value: "claude-opus-4-8", label: "Opus 4.8" },
  { value: "claude-sonnet-5", label: "Sonnet 5" },
  { value: "claude-sonnet-4-6", label: "Sonnet 4.6" },
  { value: "claude-haiku-4-5", label: "Haiku 4.5" },
];
const OLD_MODELS: Record<string, string> = { fable: "claude-fable-5-2", opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5" };
const START_MEDIUM = new Set(["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-haiku-5-5"]);

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function read(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
const keyOf = (engine: string) => (engine === "codex" ? `${MODEL_KEY}:codex` : MODEL_KEY);

export function claudeModels(): AgentModel[] {
  return CLAUDE_MODELS.map(({ word, ...one }) => (word ? { ...one, label: tr(one.label) } : one));
}

export function savedModel(engine: string) {
  const value = read(keyOf(engine));
  if (engine === "codex") return /^[\w.-]{1,63}$/.test(value) ? value : "default";
  const named = OLD_MODELS[value] ?? value;
  return CLAUDE_MODELS.some((one) => one.value === named) ? named : "default";
}

export function rememberModel(engine: string, value: string) {
  keep(keyOf(engine), value);
}

export function claudeVersion() {
  return read(VERSION_KEY);
}

export function rememberClaudeVersion(value: string) {
  keep(VERSION_KEY, value);
}

export function isOlder(version: string, since: string) {
  if (!/^\d+\.\d+\.\d+/.test(version)) return false;
  const have = version.split(".").map((one) => parseInt(one, 10));
  const need = since.split(".").map((one) => parseInt(one, 10));
  for (let at = 0; at < need.length; at += 1) if (have[at] !== need[at]) return have[at] < need[at];
  return false;
}

export function takesEffort(model: string) {
  return model !== "claude-haiku-4-5";
}

const FAST = new Set(["claude-opus-5-5", "claude-opus-5"]);
const NO_ULTRACODE = new Set(["claude-sonnet-4-6", "claude-haiku-4-5"]);

export function takesFast(model: string) {
  return FAST.has(model);
}

export function takesUltracode(model: string) {
  return !NO_ULTRACODE.has(model);
}

export function fastBlocked(reason: string) {
  if (!reason || reason === "pending" || reason === "sdk_opt_in_required") return "";
  if (reason === "extra_usage_disabled" || reason === "free") return tr("Fast needs usage credits, and this Claude account has them turned off. Fast is off again.");
  if (reason === "preference") return tr("Your organization has turned Fast off.");
  return tr("Fast isn't available right now. Fast is off again.");
}

export function effortStep(effort: string, model: string) {
  const at = EFFORTS.indexOf(effort);
  return at >= 0 ? at : START_MEDIUM.has(model) ? 1 : 2;
}

export function effortName(effort: string) {
  if (effort === "low") return tr("Low effort");
  if (effort === "medium") return tr("Medium effort");
  if (effort === "high") return tr("High effort");
  if (effort === "xhigh") return tr("Extra high effort");
  if (effort === "max") return tr("Maximum effort");
  return tr("Default");
}
