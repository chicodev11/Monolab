import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExtDrawing, ExtPlayer, MapPack } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { language, trBack } from "../../lib/i18n";
import type { LayerView } from "./extLayers";

const RETRY_MS = 20_000;
const TRIES = 3;
const HIDDEN_MS = 2_000;
const hiddenKey = (serverId: string) => `monolab-map-layers:${serverId}`;

function readHidden(serverId: string): string[] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(hiddenKey(serverId)) ?? "[]");
    return Array.isArray(found) ? found.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
}

export type MapExtensions = {
  packs: MapPack[];
  layers: LayerView[];
  hidden: string[];
  problems: Record<string, string>;
  flip: (key: string) => void;
  reload: () => void;
};

export function useMapExtensions(serverId: string, on: boolean, players: () => ExtPlayer[]): MapExtensions {
  const [packs, setPacks] = useState<MapPack[]>([]);
  const [drawn, setDrawn] = useState<Record<string, ExtDrawing>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState(() => readHidden(serverId));
  const [turn, setTurn] = useState(0);
  const who = useRef(players);
  useEffect(() => {
    who.current = players;
  });

  useEffect(() => setHidden(readHidden(serverId)), [serverId]);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    commands.mapPacks(serverId).then(
      (found) => !gone && setPacks(found.filter((one) => one.on && one.code?.granted)),
      () => undefined,
    );
    return () => {
      gone = true;
      setPacks([]);
    };
  }, [serverId, on, turn]);

  useEffect(() => {
    let gone = false;
    const timers = new Set<number>();
    const later = (work: () => void, ms: number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        work();
      }, ms);
      timers.add(timer);
    };
    const run = async (pack: string, failed: number): Promise<void> => {
      if (document.hidden) return later(() => void run(pack, failed), HIDDEN_MS);
      try {
        const next = await commands.runExtension(serverId, pack, language(), who.current());
        if (gone) return;
        setDrawn((was) => (JSON.stringify(was[pack]) === JSON.stringify(next) ? was : { ...was, [pack]: next }));
        setProblems(({ [pack]: _, ...rest }) => rest);
        later(() => void run(pack, 0), next.again * 1000);
      } catch (cause) {
        if (gone) return;
        setProblems((was) => ({ ...was, [pack]: trBack(String(cause)) }));
        if (failed + 1 < TRIES) later(() => void run(pack, failed + 1), RETRY_MS);
      }
    };
    for (const one of packs) void run(one.id, 0);
    return () => {
      gone = true;
      timers.forEach((timer) => window.clearTimeout(timer));
      setDrawn({});
      setProblems({});
    };
  }, [serverId, packs]);

  const layers = useMemo(
    () => packs.flatMap((one) => (drawn[one.id]?.layers ?? []).map((layer) => ({ key: `${one.id}/${layer.id}`, pack: one.id, layer }))),
    [packs, drawn],
  );
  const flip = useCallback(
    (key: string) => {
      setHidden((was) => {
        const next = was.includes(key) ? was.filter((one) => one !== key) : [...was, key];
        try {
          localStorage.setItem(hiddenKey(serverId), JSON.stringify(next));
        } catch {
          return next;
        }
        return next;
      });
    },
    [serverId],
  );
  const reload = useCallback(() => setTurn((was) => was + 1), []);
  return { packs, layers, hidden, problems, flip, reload };
}
