import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { worldOfRealm } from "./blockArea";

const POLL_MS = 2000;

export type Pregen = NonNullable<
  Awaited<ReturnType<typeof commands.chunkyProgress>>
>;

export function pregenIn(world: string, realm: string) {
  if (world.includes(":")) return world === worldOfRealm(realm);
  if (world.endsWith("_nether")) return realm === "nether";
  if (world.endsWith("_the_end")) return realm === "end";
  return realm === "overworld";
}

export function usePregen(serverId: string, on: boolean): Pregen | null {
  const [got, setGot] = useState<{
    id: string;
    progress: Pregen | null;
  } | null>(null);
  useEffect(() => {
    if (!on) return;
    let closed = false;
    const load = () => {
      if (document.hidden) return;
      commands.chunkyProgress(serverId).then(
        (progress) => !closed && setGot({ id: serverId, progress }),
        () => {},
      );
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      closed = true;
      window.clearInterval(timer);
    };
  }, [serverId, on]);
  return on && got?.id === serverId ? got.progress : null;
}
