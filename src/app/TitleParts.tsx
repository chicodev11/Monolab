import { CoreIcon } from "../components/ui/CoreIcon";
import { Icon } from "../components/ui/Icon";
import { t, tr } from "../lib/i18n";
import type { AppController } from "./useAppController";

function placeName({ homeView, modal, pageModal }: AppController): [string, string] {
  const here: Record<string, [string, string]> = {
    web: ["globe", tr("Web panel")],
    monolink: ["users", "Monolink"],
    tasks: ["schedule", tr("Scheduled tasks")],
    sftp: ["sftp", "SFTP"],
    trash: ["trash", tr("Trash")],
  };
  return here[modal] ?? here[pageModal] ?? (homeView === "agent" ? ["agent", tr("Agent")] : homeView === "client" ? ["play", tr("Home")] : ["server", t("nav.servers")]);
}

export function PanelTitle({ app }: { app: AppController }) {
  if (!["web", "monolink", "tasks", "sftp"].includes(app.modal)) return null;
  return <h1 className="page-title">{placeName(app)[1]}</h1>;
}

export function TitleCrumbs({ app }: { app: AppController }) {
  const { goHome, page, selected, serverIcons } = app;
  if (page === "instance" && selected)
    return (
      <>
        <button type="button" onClick={goHome}>{t("nav.servers")}</button>
        <Icon name="chevron" />
        <strong data-tauri-drag-region>
          {serverIcons[selected.id] ? <img src={serverIcons[selected.id]} alt="" /> : <CoreIcon core={selected.core} />}
          {selected.name}
        </strong>
      </>
    );
  const [icon, label] = placeName(app);
  return (
    <strong data-tauri-drag-region>
      <Icon name={icon} />
      {label}
    </strong>
  );
}

export function TitleLive({ app }: { app: AppController }) {
  const { instances, openManage, openRunMenu, selected, toggle } = app;
  const live = instances.filter((one) => one.status === "running" || one.status === "starting");
  const now = live.find((one) => one.id === selected?.id) ?? live[0];
  if (!now)
    return (
      <div className="titlebar-live">
        <span className="status-dot status-stopped" />
        {tr("No servers running")}
      </div>
    );
  return (
    <div className="titlebar-live">
      <span className={`status-dot status-${now.status}`} />
      <button type="button" className="titlebar-live-name" onClick={() => openManage(now)}>{now.name}</button>
      {live.length > 1 && (
        <button
          type="button"
          aria-label={tr("Running servers")}
          data-tip={tr("Running servers")}
          onClick={(event) => openRunMenu(event, live.map((one) => ({
            label: one.name,
            icon: "server",
            onSelect: () => openManage(one),
            tools: [
              { label: tr("Stop {0}", [one.name]), icon: "stop-circle", danger: true, onSelect: () => void toggle(one) },
              { label: tr("Console"), icon: "terminal", onSelect: () => openManage(one, "console") },
            ],
          })))}
        >
          <Icon name="chevron" />
        </button>
      )}
      <button type="button" className="danger" aria-label={tr("Stop {0}", [now.name])} data-tip={tr("Stop {0}", [now.name])} onClick={() => void toggle(now)}>
        <Icon name="stop-circle" />
      </button>
      <button type="button" aria-label={tr("Console")} data-tip={tr("Console")} onClick={() => openManage(now, "console")}>
        <Icon name="terminal" />
      </button>
    </div>
  );
}
