import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { InstanceView, LauncherInstance, MatchView } from "../../lib/bindings";
import { isOff } from "../../lib/format";
import { linkedInstance, linkInstance } from "../../lib/instanceLink";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { firstPicks, matchGroups, picksOf, type MatchTarget } from "../../lib/matchMods";
import { Checkbox, EmptyState, SegmentedControl, Skeleton } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import "./MatchDialog.css";

export function MatchDialog({ server, onClose, onDone }: { server: InstanceView; onClose: () => void; onDone: (message: string) => void }) {
  const [all, setAll] = useState<LauncherInstance[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [view, setView] = useState<MatchView | null>(null);
  const [target, setTarget] = useState<MatchTarget>("server");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const groups = useMemo(() => matchGroups(view?.rows ?? [], target), [view, target]);
  const instance = all?.find((one) => one.id === chosen);

  useEffect(() => {
    let gone = false;
    commands.listLauncherInstances().then(
      (found) => {
        if (gone) return;
        const fits = found.filter((one) => one.core === server.core && one.version === server.version);
        const linked = linkedInstance(server.id);
        setAll(fits);
        setChosen(fits.find((one) => one.id === linked)?.id ?? fits[0]?.id ?? "");
      },
      (cause) => {
        if (gone) return;
        setAll([]);
        setTrouble(trBack(String(cause)));
      },
    );
    return () => {
      gone = true;
    };
  }, [server.id, server.core, server.version]);

  useEffect(() => {
    if (!chosen) return;
    let gone = false;
    setView(null);
    setTrouble("");
    commands.compareWithLauncher(server.id, chosen).then(
      (found) => !gone && setView(found),
      (cause) => !gone && setTrouble(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [server.id, chosen]);

  useEffect(() => setPicked(firstPicks(groups)), [groups]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !busy && !document.querySelector('[role="listbox"]')) onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [busy, onClose]);

  const toggle = (key: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  async function match() {
    setBusy(true);
    setTrouble("");
    try {
      await commands.matchWithLauncher({ id: server.id, instance: chosen, toServer: target === "server", ...picksOf(groups, picked) });
      linkInstance(server.id, chosen);
      onDone(running ? tr("The mods match when {0} starts next.", [server.name]) : target === "server" ? tr("{0} now has the instance's mods.", [server.name]) : tr("{0} now has the server's mods.", [instance?.name ?? ""]));
    } catch (cause) {
      setTrouble(trBack(String(cause)));
      setBusy(false);
    }
  }

  const running = target === "server" && !isOff(server.status);
  const why = busy ? tr("Wait until it finishes.") : !picked.size ? tr("Pick at least one first.") : undefined;
  const lists = [
    { key: "change", title: tr("Different version"), rows: groups.change },
    { key: "add", title: tr("Add"), rows: groups.add },
    { key: "remove", title: tr("Remove"), rows: groups.remove },
  ].filter((one) => one.rows.length);

  return createPortal(
    <div className="modal-backdrop roomy" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="add-modal match-dialog" role="dialog" aria-modal="true" aria-label={tr("Match mods with the Modrinth App")}>
        <h2>{tr("Match mods with the Modrinth App")}</h2>
        <button type="button" className="close" aria-label={tr("Close")} disabled={busy} onClick={onClose}>
          <Icon name="close" />
        </button>
        <div className="match-body">
          {!all ? (
            <Skeleton height={40} />
          ) : !all.length ? (
            <EmptyState
              icon={trouble ? "alert" : "package"}
              title={trouble ? tr("The Modrinth App's instances could not be read.") : tr("No instance fits this server")}
              hint={trouble || tr("An instance needs the same loader and version: {0}.", [`${server.core} ${server.version}`])}
            />
          ) : (
            <>
              <div className="match-top">
                <Dropdown value={chosen} label="Modrinth" disabled={busy} options={all.map((one) => ({ value: one.id, label: one.name }))} onChange={setChosen} />
                <SegmentedControl<MatchTarget>
                  value={target}
                  onChange={setTarget}
                  options={[
                    { value: "server", label: tr("Change the server") },
                    { value: "instance", label: tr("Change the instance") },
                  ]}
                />
              </div>
              {trouble && <p className="bring-failed" role="alert">{trouble}</p>}
              {!view && !trouble && <div className="pack-skeletons">{[1, 2, 3].map((k) => <Skeleton height={44} key={k} />)}</div>}
              {view && !view.rows.length && <EmptyState icon="check" title={tr("The mods match")} hint={tr("Mods that only the game or only the server needs are left out.")} />}
              {view?.guessed && <p className="muted create-guess">{tr("Modrinth could not be reached, so some mods may be sorted wrongly.")}</p>}
              {lists.map((list) => (
                <div className="create-field" key={list.key} role="group" aria-label={list.title}>
                  <span>{list.title}</span>
                  <div className="create-mods">
                    {list.rows.map((one) => (
                      <Checkbox
                        key={one.key}
                        checked={picked.has(one.key)}
                        disabled={busy}
                        onChange={() => toggle(one.key)}
                        label={<span className="create-mod"><strong>{one.name}</strong><small>{one.from && one.to ? `${one.from} → ${one.to}` : one.from || one.to}</small></span>}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
        {!!view?.rows.length && (
          <div className="match-foot">
            <span>{running ? tr("The server is on, so this applies on the next start.") : target === "server" ? tr("Replaced files go to the server's trash.") : tr("Close the game first. Replaced files are kept in Monolab's data folder.")}</span>
            <button type="button" className="button primary" disabled={!!why} data-tip={why} onClick={() => void match()}>
              {busy ? tr("Matching…") : tr("Match")}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
