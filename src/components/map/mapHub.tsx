import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MapArea } from "./WorldMap";

export type DockTab = "places" | "records" | "time" | "build" | "view";
export type Watch = { name: string; eyes: boolean; drive?: boolean };
export type MapStage = { sight: () => MapArea | null; leave: (() => void) | null; watch: ((next: Watch | null) => void) | null; shot: (() => void) | null };
export type MapHub = { bar: HTMLElement | null; docks: Partial<Record<DockTab, HTMLElement | null>>; tabs: DockTab[]; open: (tab: DockTab) => void; tell: (stage: MapStage) => void };

const HubContext = createContext<MapHub | null>(null);

export const MapHubProvider = HubContext.Provider;
export const useMapHub = () => useContext(HubContext);

export function BarPart({ children }: { children: ReactNode }) {
  const hub = useMapHub();
  return hub?.bar ? createPortal(children, hub.bar) : null;
}

export function DockPart({ tab, children }: { tab: DockTab; children: ReactNode }) {
  const hub = useMapHub();
  const dock = hub?.tabs.includes(tab) ? hub.docks[tab] : null;
  return dock ? createPortal(children, dock) : null;
}
