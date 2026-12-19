import { useEffect, useState } from "react";
import { commands } from "./ipc";
import { listenTo, onWeb } from "./bridge";
import { tr } from "./i18n";

export type ServiceState = {
  maintenance: boolean;
  message: string;
  relay_paused: boolean;
  min_app: string;
  notice: string;
};

export const NO_SERVICE: ServiceState = { maintenance: false, message: "", relay_paused: false, min_app: "", notice: "" };

export function readService(text: string | null | undefined): ServiceState {
  if (!text) return NO_SERVICE;
  try {
    const value = JSON.parse(text) as Partial<ServiceState>;
    return {
      maintenance: value.maintenance === true,
      message: typeof value.message === "string" ? value.message : "",
      relay_paused: value.relay_paused === true,
      min_app: typeof value.min_app === "string" ? value.min_app : "",
      notice: typeof value.notice === "string" ? value.notice : "",
    };
  } catch {
    return NO_SERVICE;
  }
}

export function useService(): ServiceState {
  const [service, setService] = useState<ServiceState>(NO_SERVICE);
  useEffect(() => {
    if (onWeb) return;
    let gone = false;
    let stop: (() => void) | undefined;
    void commands.serviceState().then((text) => {
      if (!gone) setService(readService(text));
    }, () => {});
    void listenTo<string | null>("service-state", (text) => setService(readService(text))).then((off) => {
      if (gone) off();
      else stop = off;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  return service;
}

function parts(text: string): number[] | null {
  const core = text.trim().replace(/^v/, "").split(/[-+]/)[0];
  if (!core) return null;
  const numbers = core.split(".").map((one) => (/^\d+$/.test(one) ? Number(one) : NaN));
  return numbers.some(Number.isNaN) ? null : numbers;
}

export function olderThan(have: string, least: string): boolean {
  const want = parts(least);
  if (!want) return false;
  const got = parts(have);
  if (!got) return false;
  const width = Math.max(got.length, want.length);
  for (let at = 0; at < width; at++) {
    const a = got[at] ?? 0;
    const b = want[at] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}

export function staffError(cause: unknown): string {
  const text = String(cause);
  let code: string;
  try {
    code = (JSON.parse(text) as { error?: string }).error ?? "";
  } catch {
    code = "";
  }
  switch (code) {
    case "forbidden":
      return tr("Only Monolab staff can do this.");
    case "signed_out":
      return tr("Sign in to Monolab first.");
    case "self":
      return tr("You can't suspend your own account.");
    case "bad_limit":
      return tr("Enter a number above 0.");
    case "bad_version":
      return tr("Write the version like 1.2.0.");
    case "too_long":
      return tr("That text is too long.");
    case "no_relay":
      return tr("The relay isn't running on this server.");
    case "dns_failed":
      return tr("Couldn't remove the DNS record. Try again.");
    case "not_found":
      return tr("It's already gone.");
    case "slow_down":
      return tr("Too many requests. Wait a moment and try again.");
    case "unreachable":
      return tr("Couldn't reach mnlab.cc.");
    default:
      return text;
  }
}

export async function staffApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const text = await commands.accountApi(method, path, body === undefined ? null : JSON.stringify(body));
  return JSON.parse(text) as T;
}

export function useStaff(): boolean {
  const [staff, setStaff] = useState(false);
  useEffect(() => {
    if (onWeb) return;
    let gone = false;
    let stop: (() => void) | undefined;
    const look = () =>
      void commands.accountState().then((account) => {
        if (gone) return;
        try {
          setStaff(account.status === "signed_in" && (JSON.parse(account.user ?? "{}") as { staff?: boolean }).staff === true);
        } catch {
          setStaff(false);
        }
      }, () => {});
    look();
    void listenTo("account-changed", look).then((off) => {
      if (gone) off();
      else stop = off;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  return staff;
}
