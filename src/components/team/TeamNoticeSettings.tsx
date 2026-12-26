import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { readSwitches, saveSwitches, type NoticeSwitches } from "../../lib/team/teamNotice";
import { Switch } from "../primitives";
import { Icon } from "../ui/Icon";

export function TeamNoticeSettings() {
  const [switches, setSwitches] = useState<NoticeSwitches>(readSwitches);
  const [inTeam, setInTeam] = useState(false);
  useEffect(() => {
    let gone = false;
    commands
      .accountApi("GET", "/v2/me", null)
      .then((text) => {
        const teams = (JSON.parse(text) as { teams?: unknown[] }).teams;
        if (!gone) setInTeam(Array.isArray(teams) && teams.length > 0);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  const rows: { key: keyof NoticeSwitches; title: string; hint: string }[] = [
    { key: "assigned", title: tr("A to-do given to me"), hint: tr("On a shared server's Memo board.") },
    { key: "savedOver", title: tr("A file I have open was saved"), hint: tr("Someone else saved it; reload to see their change.") },
    { key: "assetAdded", title: tr("New studio pictures and models"), hint: tr("Someone added one to a shared server's studio.") },
    { key: "proposals", title: tr("Change proposals"), hint: tr("New proposals to review, and answers to mine.") },
  ];
  if (!inTeam) return null;
  return (
    <section className="settings-group">
      <h3 className="settings-group-title"><Icon name="users" />{tr("Team")}</h3>
      <div className="settings-group-rows">
      {rows.map((row) => (
        <div className="setting-row" key={row.key}>
          <div>
            <strong>{row.title}</strong>
            <small>{row.hint}</small>
          </div>
          <Switch
            checked={switches[row.key]}
            onChange={(event) => {
              const next = { ...switches, [row.key]: event.target.checked };
              setSwitches(next);
              saveSwitches(next);
            }}
          />
        </div>
      ))}
      </div>
    </section>
  );
}
