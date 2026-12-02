import { createContext, useContext } from "react";

/** What every screen of a server needs from the app around it: messages, questions and the shared "do this, then refresh" step. */
export type Services = {
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
  askText: (title: string, label: string, value: string, confirmLabel: string) => Promise<string | null>;
  /** Runs `work`, shows `success` (after `pending` while it runs) or the error, then refreshes the server list. */
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
};

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const found = useContext(ServicesContext);
  if (!found) throw new Error("useServices outside ServicesContext");
  return found;
}
