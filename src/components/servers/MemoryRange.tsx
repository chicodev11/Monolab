import { useRef, useState } from "react";
import { tr } from "../../lib/i18n";
import { memoryMarks, snapMemory } from "../../lib/memoryMarks";

const FLOOR = 512;

function GbBox({ mib, top, label, onChange }: { mib: number; top: number; label: string; onChange: (mib: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = Number(draft);
    setDraft(null);
    if (draft === null || !draft.trim() || !Number.isFinite(typed)) return;
    onChange(Math.min(top, Math.max(FLOOR, Math.round(typed * 2) * 512)));
  };
  return (
    <input
      className="memory-box"
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={draft ?? String(mib / 1024)}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

export function MemoryRange({ low, high, top, warn, onChange }: { low: number; high: number; top: number; warn: boolean; onChange: (low: number, high: number) => void }) {
  const [swapped, setSwapped] = useState(false);
  const [lowOnTop, setLowOnTop] = useState(false);
  const held = useRef(false);
  const share = (mib: number) => (mib - FLOOR) / (top - FLOOR);
  const spot = (mib: number) => `calc(${share(mib)} * (100% - var(--knob)) + var(--knob) / 2)`;
  const same = low === high;
  const move = (value: string, isHigh: boolean) => {
    const next = held.current ? snapMemory(Number(value), top) : Number(value);
    if (isHigh && next < low) {
      setSwapped((now) => !now);
      setLowOnTop(true);
      onChange(next, low);
    } else if (!isHigh && next > high) {
      setSwapped((now) => !now);
      setLowOnTop(false);
      onChange(high, next);
    } else onChange(isHigh ? low : next, isHigh ? next : high);
  };
  const handle = (first: boolean) => {
    const isHigh = first === swapped;
    return (
      <input
        className={`memory-slider ${isHigh ? "high" : "low"} ${!isHigh && lowOnTop ? "on-top" : ""}`}
        type="range"
        min={FLOOR}
        max={top}
        step={512}
        aria-label={isHigh ? tr("Max memory") : tr("Initial memory")}
        value={isHigh ? high : low}
        onChange={(event) => move(event.target.value, isHigh)}
      />
    );
  };
  return (
    <>
      <div className="range-box">
        <div
          className="range-pair"
          onPointerDownCapture={(event) => {
            held.current = true;
            window.addEventListener("pointerup", () => (held.current = false), { once: true });
            const box = event.currentTarget.getBoundingClientRect();
            const at = FLOOR + ((event.clientX - box.left) / box.width) * (top - FLOOR);
            setLowOnTop(!same && Math.abs(at - low) <= Math.abs(at - high));
          }}
        >
          {memoryMarks(top).map((mib) => (
            <i key={mib} className={`range-mark ${mib <= high ? "in" : ""}`} style={{ left: spot(mib) }} aria-hidden />
          ))}
          {!same && <div className="range-base" style={{ right: `calc(100% - ${spot(low)})` }} aria-hidden />}
          <div className="range-fill" style={{ left: same ? 0 : spot(low), right: `calc(100% - ${spot(high)})` }} aria-hidden />
          <span className="range-knob low" style={{ left: `calc(${share(low)} * (100% - var(--knob)))` }} aria-hidden />
          <span className="range-knob high" style={{ left: `calc(${share(high)} * (100% - var(--knob)))` }} aria-hidden />
          {handle(true)}
          {handle(false)}
        </div>
        <div className="range-ends" aria-hidden>
          <span>0.5 GB</span>
          <span>{top / 1024} GB</span>
        </div>
      </div>
      <div className={`memory-boxes ${warn ? "warn" : ""}`}>
        <GbBox mib={low} top={top} label={tr("Initial memory")} onChange={(next) => onChange(next, Math.max(next, high))} />
        <span aria-hidden>~</span>
        <GbBox mib={high} top={top} label={tr("Max memory")} onChange={(next) => onChange(Math.min(low, next), next)} />
        <span>GB</span>
      </div>
    </>
  );
}
