import { useState } from "react";
import { tr } from "../lib/i18n";
import { Icon } from "./ui/Icon";

const KEY = "monolab.firstRunDone";

/** First run (F5): make a server, start it, send friends the address. Shown once, until all three are done or it's closed. */
export function FirstRunGuide({ made, started, onCreate, onStart, onAddress }: { made: boolean; started: boolean; onCreate: () => void; onStart: (() => void) | null; onAddress: (() => void) | null }) {
  const [gone, setGone] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  });
  if (gone) return null;
  const close = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {}
    setGone(true);
  };
  const steps = [
    { done: made, title: tr("Make a server"), action: tr("Create a new server"), run: onCreate },
    { done: started, title: tr("Start it"), action: tr("Start"), run: onStart },
    { done: false, title: tr("Send friends the address"), action: tr("See the address"), run: onAddress ? () => { close(); onAddress(); } : null },
  ];
  const now = steps.findIndex((one) => !one.done);
  return (
    <section className="first-run" aria-label={tr("Getting started")}>
      <strong>{tr("Getting started")}</strong>
      <ol>
        {steps.map((one, index) => (
          <li key={one.title} className={one.done ? "done" : index === now ? "now" : ""}>
            <b>{one.done ? <Icon name="check" /> : index + 1}</b>
            <span>{one.title}</span>
            {index === now && one.run && (
              <button type="button" className="button primary small" onClick={one.run}>
                {one.action}
              </button>
            )}
          </li>
        ))}
      </ol>
      <button type="button" className="icon-button first-run-close" aria-label={tr("Close")} data-tip={tr("Close")} onClick={close}>
        <Icon name="close" />
      </button>
    </section>
  );
}
