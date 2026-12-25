import { useCallback, useEffect, useState } from "react";
import type { Miner, MiningReport, OreFind } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { List, ListRow } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { MapPanel } from "./MapPanel";

const SHOWN = 30;

const oreName = (ore: string) => (ore === "emerald" ? tr("Emerald ore") : ore === "debris" ? tr("Ancient debris") : tr("Diamond ore"));

function when(at: number) {
  return new Date(at).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function MiningPanel({ serverId, onOpen }: { serverId: string; onOpen: (miner: Miner, find: OreFind) => Promise<void> }) {
  const [days, setDays] = useState("7");
  const [report, setReport] = useState<MiningReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState("");
  const load = useCallback(
    async (over: string) => {
      setBusy(true);
      try {
        setReport(await commands.miningReport(serverId, Number(over)));
        setError("");
      } catch (cause) {
        setError(trBack(String(cause)));
      } finally {
        setBusy(false);
      }
    },
    [serverId],
  );
  useEffect(() => {
    void load(days);
  }, [load, days]);
  const open = async (miner: Miner, find: OreFind) => {
    if (busy) return;
    setBusy(true);
    try {
      await onOpen(miner, find);
    } catch (cause) {
      setError(trBack(String(cause)));
    } finally {
      setBusy(false);
    }
  };
  const miner = report?.miners.find((one) => one.player === picked);
  return (
    <MapPanel
      title={tr("Suspicious mining")}
      tools={
        <button className="world-side-icon" data-tip={tr("Refresh")} aria-label={tr("Refresh")} disabled={busy} onClick={() => void load(days)}>
          <Icon name="refresh" />
        </button>
      }
    >
      <Dropdown
        value={days}
        options={[
          { value: "1", label: tr("Last recorded day") },
          { value: "7", label: tr("Last 7 recorded days") },
          { value: "14", label: tr("Last 14 recorded days") },
        ]}
        onChange={setDays}
      />
      {error && <p className="build-error">{error}</p>}
      {!report ? (
        !error && <p>{tr("Reading the block log…")}</p>
      ) : !report.miners.length ? (
        <p>{tr("Nobody dug up diamonds, emeralds or ancient debris in these days.")}</p>
      ) : miner ? (
        <>
          <button type="button" className="dock-back" onClick={() => setPicked("")}>
            <Icon name="chevron-left" />
            <strong>{miner.player}</strong>
          </button>
          <p>{tr("Pick a find to see the path they dug.")}</p>
          <List variant="plain" density="compact" className="world-side-list">
            {miner.finds.slice(0, SHOWN).map((one) => (
              <ListRow
                key={`${one.at} ${one.x} ${one.y} ${one.z}`}
                onClick={() => void open(miner, one)}
                leading={<span className="block-log-mark"><Icon name="pickaxe" /></span>}
                title={`${oreName(one.ore)} × ${one.blocks}`}
                subtitle={`${tr("{0} blocks dug before it", [one.dug.toLocaleString()])} · ${when(one.at)}`}
              />
            ))}
          </List>
        </>
      ) : (
        <>
          <List variant="plain" density="compact" className="world-side-list">
            {report.miners.map((one) => (
              <ListRow
                key={one.player}
                onClick={() => setPicked(one.player)}
                title={one.player}
                subtitle={one.typical === null ? tr("Mostly found in the open") : tr("One vein per {0} blocks dug", [one.typical.toLocaleString()])}
                actions={one.level === "usual" ? undefined : <span className={`chip ${one.level === "high" ? "danger" : "warn"}`}>{one.level === "high" ? tr("Suspicious") : tr("Worth a look")}</span>}
              />
            ))}
          </List>
          <p className="muted">{tr("Straight tunnels to ore stand out here, but luck can look the same. Watch the path before you decide.")}</p>
        </>
      )}
      {report?.more && <p className="muted">{tr("Some days had too many changes, so only their newest part was checked.")}</p>}
    </MapPanel>
  );
}
