import { tr, trBack } from "../../lib/i18n";
import type { AppController } from "../useAppController";

export function PrecheckModal({ app }: { app: AppController }) {
  const { findings, modal, openManage, precheckFor, setModal, setPropsTab, toggle } = app;
  const open = (kind: string) => {
    setModal("none");
    if (!precheckFor) return;
    openManage(precheckFor, kind === "port" ? "properties" : "overview");
    if (kind === "port") setPropsTab("General");
  };
  return (
<>
{modal === "precheck" && findings && (
              <>
                <h2>{tr("Before starting")}</h2>
                <p className="modal-copy">
                  {tr("Checked for common issues.")}{" "}<b>{tr("Blocked")}</b>{tr(" will keep the server from starting.")}</p>
                <div className="precheck-findings">
                  {findings.map((one) => (
                    <div className="setting-card" key={one.title}>
                      <span className="setting-title">
                        <b className={one.level === "Blocked" ? "stop" : "warn"}>
                          {trBack(one.level)}
                        </b>{" "}
                        {trBack(one.title)}
                      </span>
                      <p>{trBack(one.fix)}</p>
                      {one.kind && precheckFor && (
                        <button type="button" className={`button small precheck-go ${one.kind === "port" ? "primary" : "secondary"}`} onClick={() => open(one.kind)}>
                          {one.kind === "port" ? tr("Change port") : tr("Open startup settings")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {!findings.some((one) => one.kind === "port") && <div className="ask-buttons">
                  <button
                    className="button primary"
                    onClick={() => {
                      setModal("none");
                      if (precheckFor) void toggle(precheckFor, true);
                    }}
                  >
                    {tr("Start anyway")}</button>
                </div>}
              </>
            )}
</>
  );
}
