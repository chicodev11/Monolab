import { useEffect, useRef, useState } from "react";
import { commands } from "../../lib/ipc";
import type { ResourceSample, ResourceSnapshot } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr } from "../../lib/i18n";
import { bytes, used } from "../../lib/format";
import { has } from "../../lib/kinds";
import { readStats } from "../../lib/liveStats";
import { keepSame } from "../../lib/same";
import { period, useAttention } from "../../lib/polling";
import { Icon } from "../ui/Icon";
import "./ResourceCards.css";

const HIGH = 0.9;
const POINTS = 60;
const WIDTH = 300;
const HEIGHT = 100;

function Trace({ values, top }: { values: number[]; top: number }) {
  if (values.length < 2) return null;
  const step = WIDTH / (values.length - 1);
  const line = values.map((value, at) => `${at ? "L" : "M"}${(at * step).toFixed(1)},${(HEIGHT - 4 - Math.min(1, value / top) * (HEIGHT - 12)).toFixed(1)}`).join(" ");
  const high = values[values.length - 1] / top >= HIGH;
  return (
    <svg className={`res-trace ${high ? "high" : ""}`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden>
      <path className="res-area" d={`${line} L${WIDTH},${HEIGHT} L0,${HEIGHT} Z`} />
      <path className="res-line" d={line} />
    </svg>
  );
}

export function ResourceCards({ server, onMonitor }: { server: { id: string; core: string; maxMemoryMib: number; remoteHost?: string | null }; onMonitor?: () => void }) {
  const attention = useAttention();
  const [now, setNow] = useState<Sent<ResourceSnapshot> | null>(() => readStats().loads[server.id] ?? null);
  const [history, setHistory] = useState<Sent<ResourceSample>[]>([]);
  const busy = useRef(false);
  const every = period(server.remoteHost ? 3_000 : 2_000, attention);
  useEffect(() => {
    let gone = false;
    const read = () => {
      if (busy.current) return;
      busy.current = true;
      void Promise.all([commands.getResourceSnapshot(server.id), commands.getResourceHistory(server.id)])
        .then(([snapshot, samples]) => {
          if (gone) return;
          setNow((old) => keepSame(old, snapshot));
          setHistory((old) => keepSame(old, samples));
        })
        .catch(() => undefined)
        .finally(() => {
          busy.current = false;
        });
    };
    read();
    const timer = every === null ? undefined : window.setInterval(read, every);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [server.id, every]);

  const recent = history.slice(-POINTS);
  const numbers = (key: "cpuPercent" | "memoryMib") => recent.map((one) => one[key]).filter((one): one is number => one != null);
  const cpu = numbers("cpuPercent");
  const memory = numbers("memoryMib");
  const held = now && now.memoryMib > 0 ? memory.at(-1) ?? now.memoryMib : 0;
  const capped = has(server.core, "java") && server.maxMemoryMib > 0;
  const memoryTop = capped ? server.maxMemoryMib : Math.max(1, ...memory) * 1.25;
  const disk = now && now.diskTotalMib > 0 ? { used: now.diskTotalMib - now.diskFreeMib, total: now.diskTotalMib } : null;
  const cards = [
    { id: "cpu", icon: "cpu", title: "CPU", value: now?.cpuPercent == null ? "—" : `${Math.round(now.cpuPercent)}%`, side: "", back: <Trace values={cpu} top={100} /> },
    { id: "memory", icon: "memory", title: tr("Memory"), value: held > 0 ? used(held) : "—", side: capped ? `/ ${bytes(server.maxMemoryMib)}` : "", back: <Trace values={memory} top={memoryTop} /> },
    {
      id: "disk",
      icon: "disk",
      title: tr("Disk"),
      value: disk ? used(disk.used) : "—",
      side: disk ? `/ ${bytes(disk.total)}` : "",
      back: disk && (
        <span className={`res-fill ${disk.used / disk.total >= HIGH ? "high" : ""}`} aria-hidden>
          <i style={{ width: `${Math.min(100, (disk.used / disk.total) * 100)}%` }} />
        </span>
      ),
    },
  ];
  return (
    <div className="res-cards">
      {cards.map((one) => (
        <button key={one.id} type="button" className="res-card" disabled={!onMonitor} data-tip={onMonitor ? tr("Open the monitor") : undefined} onClick={onMonitor}>
          <span className="res-head">
            <Icon name={one.icon} />
            {one.title}
          </span>
          <span className="res-value">
            <strong>{one.value}</strong>
            {one.side && <small>{one.side}</small>}
          </span>
          {one.back}
        </button>
      ))}
    </div>
  );
}
