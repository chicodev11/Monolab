import { createContext, useContext } from "react";
import type { AppSettings as GenAppSettings } from "./bindings";
import type { Sent } from "./sent";

type AppSettings = Sent<GenAppSettings>;

/** What every screen of a server needs from the app around it: messages, questions and the shared "do this, then refresh" step. */
export type Services = {
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  askChoice: (title: string, body: string, choices: { value: string; label: string }[], value: string, confirmLabel?: string) => Promise<string | null>;
  /** Reads the server list again. */
  refresh: () => Promise<void>;
  /** Runs `work`, shows `success` (after `pending` while it runs) or the error, then refreshes the server list. */
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  /** The app's settings (this PC) and a way to change some of them. */
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  /** Running as the web panel in a browser, not the app. */
  onWeb: boolean;
};

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const found = useContext(ServicesContext);
  if (!found) throw new Error("useServices outside ServicesContext");
  return found;
}
