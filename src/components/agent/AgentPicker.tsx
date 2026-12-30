import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { acpModels, refreshAcpAgents, usableAgents, useAcpAgents } from "../../lib/agent/acpAgents";
import { claudeModels, claudeVersion, EFFORTS, effortName, effortStep, isOlder, takesEffort, takesFast, takesUltracode, type AgentModel } from "../../lib/agent/agentModels";
import type { CodexModel } from "../../lib/bindings";
import { checkClaudeVersion, updateClaude, useClaudeUpdate } from "../../lib/agent/claudeUpdate";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { stepFocus } from "../../lib/ui/stepFocus";
import { Icon } from "../ui/Icon";
import { AgentMark } from "./AgentMark";

type Row = AgentModel & { agent: string; from?: string; off?: boolean };

const WIDTH = 380;
const HEIGHT = 430;
const EDGE = 8;

export function AgentPicker({
  server = "",
  agent,
  models,
  model,
  onModel,
  effort,
  onEffort,
  fast = false,
  onFast,
  ultra = false,
  onUltra,
  onAgent,
}: {
  server?: string;
  agent: string;
  models?: AgentModel[];
  model: string;
  onModel: (model: string) => void;
  effort?: string;
  onEffort?: (effort: string) => void;
  fast?: boolean;
  onFast?: (on: boolean) => void;
  ultra?: boolean;
  onUltra?: (on: boolean) => void;
  onAgent: (agent: string, model?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(agent);
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");
  const update = useClaudeUpdate();
  const [codex, setCodex] = useState<CodexModel[]>([]);
  const [spot, setSpot] = useState<CSSProperties | null>(null);
  const holder = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const acp = useAcpAgents();
  const others = useMemo(() => usableAgents(acp), [acp]);

  const [reading, setReading] = useState(false);
  const [offline, setOffline] = useState(false);
  const request = useRef(0);
  const refreshModels = useCallback(async () => {
    const token = ++request.current;
    setReading(true);
    try {
      const rows = await commands.codexLiveModels(server);
      if (token !== request.current) return;
      setCodex(rows);
      setOffline(false);
    } catch {
      const cached = await commands.codexModels(server).catch(() => []);
      if (token !== request.current) return;
      if (cached.length) setCodex(cached);
      setOffline(true);
    } finally {
      if (token === request.current) setReading(false);
    }
  }, [server]);
  const needsCodex = agent === "codex" || (open && (tab === "codex" || Boolean(query.trim())));
  useEffect(() => {
    if (!needsCodex) return;
    const timer = window.setTimeout(() => void refreshModels(), 100);
    return () => window.clearTimeout(timer);
  }, [needsCodex, refreshModels]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = holder.current?.getBoundingClientRect();
      if (!box) return;
      const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
      const above = box.top - EDGE * 2;
      const below = window.innerHeight - box.bottom - EDGE * 2;
      setSpot({
        left: Math.max(EDGE, Math.min(box.left, window.innerWidth - width - EDGE)),
        ...(above >= Math.min(HEIGHT, below) ? { bottom: window.innerHeight - box.top + EDGE } : { top: box.bottom + EDGE }),
        width,
        height: Math.min(HEIGHT, Math.max(above, below)),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const at = event.target as Node;
      if (!menu.current?.contains(at) && !holder.current?.contains(at)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        holder.current?.focus();
        return;
      }
      const list = menu.current?.querySelector<HTMLElement>(".agent-picker-list");
      if (list && !(event.target instanceof HTMLInputElement && event.target.type === "range") && menu.current?.contains(event.target as Node)) stepFocus(event, list);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const placed = spot !== null;
  useLayoutEffect(() => {
    if (open && placed) menu.current?.querySelector(".agent-picker-list > .chosen")?.scrollIntoView({ block: "nearest" });
  }, [open, placed, tab]);

  const version = open ? update.version || claudeVersion() : "";
  const names = useMemo(
    () => new Map([["claude", "Claude"], ["codex", "Codex"], ...others.map((one) => [`acp:${one.id}`, one.name === "Codex" ? "Codex (ACP)" : one.name] as [string, string])]),
    [others],
  );
  const rowsOf = (one: string): Row[] => {
    if (one === "claude") return claudeModels().map((row) => ({ ...row, agent: one, off: !!row.since && isOlder(version, row.since) }));
    if (one === "codex")
      return [
        { value: "default", label: tr("Default model"), hint: tr("Use the model selected by Codex."), agent: one },
        ...codex.map((row) => ({ value: row.slug, label: row.name, hint: row.description, agent: one })),
      ];
    const list = one === agent && models?.length ? models : one.startsWith("acp:") ? acpModels(one.slice(4)) : [];
    if (list.length) return list.map((row) => ({ ...row, agent: one }));
    return [{ value: "", label: names.get(one) ?? one.replace(/^acp:/, ""), agent: one, hint: acp.find((row) => `acp:${row.id}` === one)?.description }];
  };
  const needle = query.trim().toLowerCase();
  const rail = [...new Set(["claude", "codex", ...(agent.startsWith("acp:") ? [agent] : []), ...others.map((one) => `acp:${one.id}`)])];
  const rows = needle
    ? rail.flatMap((one) => rowsOf(one).map((row) => ({ ...row, from: names.get(one) }))).filter((row) => `${row.label} ${row.from ?? ""}`.toLowerCase().includes(needle))
    : rowsOf(tab);
  const locked = rows.filter((row) => row.off);
  const free = rows.filter((row) => !row.off);
  const label = rowsOf(agent).find((row) => row.value === model)?.label ?? (model || names.get(agent) || "");
  const levels = agent === "codex" ? (model === "default" ? codex[0] : codex.find((one) => one.slug === model))?.efforts ?? [] : EFFORTS;
  const thinks = effort !== undefined && (agent === "codex" ? levels.length > 1 : agent === "claude" && takesEffort(model));
  const step = agent === "codex" ? Math.max(0, levels.indexOf(effort ?? "")) : effortStep(effort ?? "default", model);

  const choose = (row: Row) => {
    setOpen(false);
    if (row.agent !== agent) onAgent(row.agent, row.value || undefined);
    else if (row.value && row.value !== model) onModel(row.value);
  };
  const draw = (row: Row) => {
    const on = row.agent === agent && (row.value === model || !row.value);
    return (
      <button key={`${row.agent}/${row.value}`} type="button" role="option" aria-selected={on} className={on ? "chosen" : ""} disabled={row.off} data-tip={row.hint || undefined} onClick={() => choose(row)}>
        {needle && <AgentMark agent={row.agent} />}
        <span>{row.label}</span>
        {on && <Icon name="check" />}
      </button>
    );
  };

  return (
    <>
      <button
        ref={holder}
        type="button"
        className={`agent-pick${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={tr("Agent and model")}
        onClick={() => {
          setTab(agent);
          setQuery("");
          setNote("");
          setSpot(null);
          if (!open) {
            refreshAcpAgents();
            checkClaudeVersion();
          }
          setOpen(!open);
        }}
      >
        <AgentMark agent={agent} />
        <strong>{label}</strong>
        {thinks && <span>{effortName(effort)}</span>}
        {ultra && <Icon name="workflow" />}
        {fast && <Icon name="zap" />}
        <Icon name="chevron" />
      </button>
      {open &&
        spot &&
        createPortal(
          <div ref={menu} className={`dropdown-menu agent-picker${spot.bottom === undefined ? "" : " up"}`} style={spot}>
            <label className="agent-picker-search">
              <Icon name="search" />
              <input
                autoFocus
                value={query}
                placeholder={tr("Search all models and agents")}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || !free[0]) return;
                  event.preventDefault();
                  if (needle) choose(free[0]);
                }}
              />
            </label>
            <div className="agent-picker-body">
              <div className="agent-picker-rail" role="tablist" aria-label={tr("Agent")} aria-orientation="vertical">
                {rail.map((one) => (
                  <button
                    key={one}
                    type="button"
                    role="tab"
                    aria-selected={!needle && tab === one}
                    aria-label={names.get(one) ?? one}
                    data-tip={names.get(one) ?? one}
                    data-tip-side="right"
                    className={!needle && tab === one ? "on" : ""}
                    onClick={() => {
                      setQuery("");
                      setTab(one);
                    }}
                  >
                    <AgentMark agent={one} />
                  </button>
                ))}
              </div>
              <div className="agent-picker-list" role="listbox" aria-label={tr("Model")}>
                {!needle && tab !== agent && <p>{tr("{0} opens in a new chat.", [names.get(tab) ?? tab])}</p>}
                {!needle && tab === "codex" && (
                  <div className="agent-picker-need">
                    <span>{offline ? tr("Could not refresh Codex models.") : tr("Codex models")}</span>
                    <button type="button" disabled={reading} onClick={() => void refreshModels()}>
                      {reading ? <span className="chat-spin" /> : <Icon name="refresh" />}
                      {tr("Refresh")}
                    </button>
                  </div>
                )}
                {locked.length > 0 && (
                  <>
                    <div className="agent-picker-need">
                      <span>{tr("Needs Claude Code {0} or later", [locked[0].since ?? ""])}</span>
                      <button
                        type="button"
                        disabled={update.busy}
                        onClick={() => {
                          setNote("");
                          void updateClaude().then(
                            ({ version: next, changed }) => setNote(changed ? "" : tr("Claude Code {0} is the newest version it can get right now.", [next])),
                            (cause) => setNote(String(cause)),
                          );
                        }}
                      >
                        {update.busy ? <span className="chat-spin" /> : <Icon name="refresh" />}
                        {update.busy ? tr("Updating…") : tr("Update")}
                      </button>
                    </div>
                    {note && <p>{note}</p>}
                    {locked.map(draw)}
                    <hr />
                  </>
                )}
                {free.map(draw)}
                {!needle && tab.startsWith("acp:") && !(tab === agent && models?.length) && !acpModels(tab.slice(4)).length && <p>{tr("Its models show up here after its first chat starts.")}</p>}
                {!needle && tab === "codex" && !reading && !offline && !codex.length && <p>{tr("Sign in to Codex to see its models.")}</p>}
                {!rows.length && <p>{tr("No matches.")}</p>}
              </div>
            </div>
            {thinks && onEffort && (
              <div className="agent-picker-effort">
                <strong>{effortName(effort)}</strong>
                <span className="agent-picker-track" style={{ "--at": step / (levels.length - 1) } as CSSProperties}>
                {levels.map((one) => <i key={one} />)}
                <input
                  type="range"
                  min={0}
                  max={levels.length - 1}
                  step={1}
                  value={step}
                  aria-label={tr("Effort")}
                  aria-valuetext={effortName(levels[step])}
                  onChange={(event) => onEffort(levels[Number(event.target.value)])}
                />
                </span>
                <button type="button" disabled={effort === "default"} data-tip={agent === "codex" ? tr("Default") : tr("What Claude Code picks for the model")} onClick={() => onEffort("default")}>
                  {tr("Default")}
                </button>
              </div>
            )}
            {agent === "claude" && onFast && onUltra && (
              <div className="agent-picker-boost">
                <button
                  type="button"
                  aria-pressed={ultra}
                  disabled={!takesUltracode(model)}
                  data-tip={takesUltracode(model) ? tr("Claude splits big tasks between many agents. Uses more of your plan. Lasts for this chat.") : tr("This model can't use Ultracode.")}
                  onClick={() => onUltra(!ultra)}
                >
                  <Icon name="workflow" />
                  Ultracode
                </button>
                <button
                  type="button"
                  aria-pressed={fast}
                  disabled={!takesFast(model)}
                  data-tip={takesFast(model) ? tr("Up to 2.5x faster replies at twice the price, paid from usage credits. Lasts for this chat.") : tr("Fast works with Opus 5.5 and Opus 5.")}
                  onClick={() => {
                    if (!fast) setOpen(false);
                    onFast(!fast);
                  }}
                >
                  <Icon name="zap" />
                  {tr("Fast")}
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
