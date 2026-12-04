import { tr, trBack } from "../../lib/i18n";
import type { AppController } from "../useAppController";

export function PrecheckModal({ app }: { app: AppController }) {
  const { findings, modal, selected, setModal, toggle } = app;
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
                    </div>
                  ))}
                </div>
                <div className="ask-buttons">
                  <button
                    className="button primary"
                    onClick={() => {
                      setModal("none");
                      const go = selected;
                      if (go) void toggle(go, true);
                    }}
                  >
                    {tr("Start anyway")}</button>
                </div>
              </>
            )}
</>
  );
}
