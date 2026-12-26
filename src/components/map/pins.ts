import { useEffect, useMemo, useRef, useState } from "react";
import type { WatchPlayer } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { worldOfRealm } from "./blockArea";

const FEED_MS = 150;
const FEED_RETRY_MS = 3000;

export type MapPin = {
  key: string;
  x: number;
  z: number;
  y?: number;
  label: string;
  kind: "player" | "spawn" | "death" | "mark";
  icon?: string | null;
  online?: boolean;
  savedAt?: number;
  note?: string;
  realm?: string;
};

export function useSmoothPins(pins: MapPin[], on: boolean): MapPin[] {
  const [shown, setShown] = useState(pins);
  const drawn = useRef(pins);

  useEffect(() => {
    if (!on) {
      drawn.current = pins;
      setShown(pins);
      return;
    }
    let frame = 0;
    const step = () => {
      const byKey = new Map(drawn.current.map((one) => [one.key, one]));
      let moving = false;
      const next = pins.map((want) => {
        const had = byKey.get(want.key);
        if (!had) return want;
        const dx = want.x - had.x;
        const dz = want.z - had.z;
        if (Math.abs(dx) < 0.5 && Math.abs(dz) < 0.5) return want;
        moving = true;
        return { ...want, x: had.x + dx * 0.18, z: had.z + dz * 0.18 };
      });
      drawn.current = next;
      setShown(next);
      if (moving) {
        frame = requestAnimationFrame(step);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [on, pins]);

  return on ? shown : pins;
}

export function pinsAt(pins: MapPin[], spots: WatchPlayer[] | null, realm: string): MapPin[] {
  if (!spots?.length) return pins;
  const world = worldOfRealm(realm);
  const byName = new Map(spots.map((one) => [one.name, one]));
  return pins.map((pin) => {
    const spot = pin.kind === "player" && pin.online ? byName.get(pin.label) : undefined;
    if (!spot || spot.x === null || spot.z === null || spot.world !== world) return pin;
    return { ...pin, x: spot.x, z: spot.z };
  });
}

export function useLivePins(pins: MapPin[], serverId: string | null, realm: string): MapPin[] {
  const [spots, setSpots] = useState<WatchPlayer[] | null>(null);
  useEffect(() => {
    if (!serverId) return;
    let closed = false;
    let timer = 0;
    const ask = async () => {
      const state = document.hidden ? null : await commands.watchWorld(serverId, "", -1).catch(() => null);
      if (closed) return;
      setSpots(state?.players ?? null);
      timer = window.setTimeout(() => void ask(), state ? FEED_MS : FEED_RETRY_MS);
    };
    void ask();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      setSpots(null);
    };
  }, [serverId]);
  return useMemo(() => pinsAt(pins, spots, realm), [pins, spots, realm]);
}
