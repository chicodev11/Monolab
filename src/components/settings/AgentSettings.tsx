import { useState } from "react";
import type { OwnSettings } from "../../lib/settings/settingRows";
import { claudeModels, EFFORTS, effortName, rememberModel, savedModel } from "../../lib/agent/agentModels";
import { COMPACT_CHOICES, saveCompactAt, saveOwnSkills, useCompactAt, useOwnSkills } from "../../lib/agent/claudeChatStore";
import { tr } from "../../lib/i18n";
import { Switch } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { TimePicker } from "../ui/TimePicker";
import { saveEffort, savedEffort, savedMode, saveMode, type AgentMode } from "../../lib/agent/agentStart";

export function AgentSettings({ settings, update }: { settings: OwnSettings; update: (next: Partial<OwnSettings>) => void }) {
  const [model, setModel] = useState(() => savedModel("claude"));
  const [effort, setEffort] = useState(savedEffort);
  const [mode, setMode] = useState(() => savedMode("claude"));
  const compactAt = useCompactAt();
  const ownSkills = useOwnSkills();
  return (
    <>
      <section className="settings-group">
        <h3 className="settings-group-title"><Icon name="agent" />{tr("New chats")}</h3>
        <div className="settings-group-rows">
          <div className="setting-row">
            <div>
              <strong>{tr("Model for new chats")}</strong>
              <small>{tr("A lighter model costs less and is enough for simple questions. You can change it inside a chat.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown
                value={model}
                onChange={(next) => {
                  setModel(next);
                  rememberModel("claude", next);
                }}
                options={claudeModels().map((one) => ({ value: one.value, label: one.label }))}
              />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <strong>{tr("Effort")}</strong>
              <small>{tr("Higher effort thinks longer and uses more tokens.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown value={effort} onChange={(next) => { setEffort(next); saveEffort(next); }} options={["default", ...EFFORTS].map((one) => ({ value: one, label: effortName(one) }))} />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <strong>{tr("Permissions")}</strong>
              <small>{tr("What the agent may do without asking you first.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown
                value={mode}
                onChange={(next) => {
                  setMode(next as AgentMode);
                  saveMode("claude", next as AgentMode);
                }}
                options={[
                  { value: "default", label: tr("Ask for approval") },
                  { value: "acceptEdits", label: tr("Allow edits") },
                  { value: "auto", label: tr("Approve for me") },
                  ...(mode === "bypassPermissions" ? [{ value: "bypassPermissions", label: tr("Full access") }] : []),
                ]}
              />
            </div>
          </div>
        </div>
      </section>
      <section className="settings-group">
        <h3 className="settings-group-title"><Icon name="gauge" />{tr("Token use")}</h3>
        <div className="settings-group-rows">
          <div className="setting-row">
            <div>
              <strong>{tr("Summarize the chat at")}</strong>
              <small>{tr("100k tokens uses the fewest tokens in most chats.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown value={String(compactAt)} onChange={(next) => saveCompactAt(Number(next))} options={COMPACT_CHOICES.map((one) => ({ value: String(one), label: one ? tr("{0}k tokens", [one / 1000]) : tr("Claude's own default") }))} />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <strong>{tr("Claude's own skills")}</strong>
              <small>{tr("Word, PDF, code review and more. Every chat uses more tokens")}</small>
            </div>
            <Switch checked={ownSkills} aria-label={tr("Claude's own skills")} onChange={(event) => saveOwnSkills(event.target.checked)} />
          </div>
        </div>
      </section>
      <section className="settings-group">
        <h3 className="settings-group-title"><Icon name="shield" />{tr("Checks by itself")}</h3>
        <div className="settings-group-rows">
          <div className="setting-row">
            <div>
              <strong>{tr("Look into crashes")}</strong>
              <small>{tr("When a server on this PC crashes, Claude Code reads the logs and tells you why. It can only read; fixes wait for your approval. Uses your Claude plan, at most 6 times a day for each server.")}</small>
            </div>
            <Switch checked={!!settings.agentCrash} aria-label={tr("Look into crashes")} onChange={(event) => update({ agentCrash: event.target.checked })} />
          </div>
          <div className="setting-row">
            <div>
              <strong>{tr("Morning check")}</strong>
              <small>{tr("Once a day, Claude Code looks over all your servers and leaves a short note on the server list. It can only read. Uses your Claude plan. If the PC was off, it runs up to 6 hours late.")}</small>
            </div>
            {settings.agentMorning && <TimePicker value={settings.agentMorning} onChange={(agentMorning) => update({ agentMorning })} />}
            <Switch checked={!!settings.agentMorning} aria-label={tr("Morning check")} onChange={(event) => update({ agentMorning: event.target.checked ? "08:00" : "" })} />
          </div>
        </div>
      </section>
    </>
  );
}
