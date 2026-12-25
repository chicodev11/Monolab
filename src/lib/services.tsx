import { createContext, useContext } from "react";
import type { AppSettings as GenAppSettings } from "./bindings";
import type { Sent } from "./sent";
import type { AskRequest } from "../components/dialogs/AskDialog";

type AppSettings = Sent<GenAppSettings>;

export type Services = {
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  ask: (request: Omit<AskRequest, "resolve">) => Promise<string | null>;
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  askChoice: (title: string, body: string, choices: { value: string; label: string }[], value: string, confirmLabel?: string) => Promise<string | null>;
  refresh: () => Promise<void>;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onWeb: boolean;
  openAccount?: () => void;
  askAgent?: (server: string, ask: { session?: string; text?: string }) => void;
};

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const found = useContext(ServicesContext);
  if (!found) throw new Error("useServices outside ServicesContext");
  return found;
}
