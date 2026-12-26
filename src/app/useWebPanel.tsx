import { Icon } from "../components/ui/Icon";
import { useEffect, useState } from "react";
import { onWeb } from "../lib/bridge";
import { commands } from "../lib/ipc";
import { tr } from "../lib/i18n";
import { rolesChanged } from "../lib/team/roles";
import { Dropdown } from "../components/ui/Dropdown";
import { lanHost, type Modal, type WebAccount, type WebPanelView } from "./shared";

type WebPanelDeps = {
  modal: Modal;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean) => Promise<boolean>;
  setNotice: (message: string) => void;
  setError: (message: string) => void;
};

export function useWebPanel({ modal, confirmAction, setNotice, setError }: WebPanelDeps) {
  const [webPanel, setWebPanel] = useState<WebPanelView>({
    on: false,
    port: 25566,
    key: "",
    address: "",
    accounts: 0,
    viewers: 0,
    direct: false,
    https: false,
    bind: "",
    fingerprint: "",
  });
  const [webAccounts, setWebAccounts] = useState<WebAccount[]>([]);
  const [webBinds, setWebBinds] = useState<{ address: string; label: string }[]>([]);
  useEffect(() => {
    if (onWeb || modal !== "web") return;
    void commands.webBindChoices().then(setWebBinds).catch(() => {});
  }, [modal]);
  const [accountDraft, setAccountDraft] = useState<
    (WebAccount & { password: string; isNew: boolean }) | null
  >(null);
  const [webBusy, setWebBusy] = useState(false);
  const [openDirect, setOpenDirect] = useState(false);
  async function refreshWebPanel() {
    try {
      const next = await commands.webPanelState();
      setWebPanel(next);
      setOpenDirect(next.direct);
    } catch {}
  }
  function confirmInternet(port: number) {
    return confirmAction(
      tr("Open the web panel to the internet?"),
      (webPanel.https
        ? tr("Forward port {0} to this computer ({1}) in your router settings to allow external access. The app won't set this up for you. HTTPS encrypts the connection, but port-scanning bots can still find the panel, so use strong passwords.", [port, lanHost(webPanel.address)])
        : tr("Forward port {0} to this computer ({1}) in your router settings to allow external access. The app won't set this up for you. The connection isn't encrypted, so your password is sent over the internet in plain text and port-scanning bots can find the panel.", [port, lanHost(webPanel.address)])) +
        " " +
        tr("To reach your servers from elsewhere without this, use Monolink: it is encrypted and needs no open port."),
      tr("I understand, use it"),
      true,
    );
  }
  async function toggleWebPanel(on: boolean, port?: number) {
    if (on) {
      const ok = openDirect
        ? await confirmInternet(port ?? webPanel.port)
        : webPanel.https
          ? true
          : await confirmAction(
              tr("Others on the same Wi-Fi can see this"),
              tr("The web panel uses unencrypted HTTP. Anyone on the same network (Wi-Fi or router) could intercept traffic, including your login password. Only enable it on a trusted network, such as your home Wi-Fi."),
              tr("I understand, turn it on"),
            );
      if (!ok) return;
    }
    setWebBusy(on && openDirect);
    try {
      const next = await commands.setWebPanel(on, port ?? webPanel.port);
      setWebPanel(next);
      if (!on) {
        setNotice(tr("Web panel stopped."));
        return;
      }
      if (!openDirect) {
        setNotice(tr("Web panel started!"));
        return;
      }
      try {
        setWebPanel(await commands.setWebDirect(true));
        setNotice(tr("Web panel started! If port forwarding is set up on your router, it's also accessible from outside your network."));
      } catch (cause) {
        setError(String(cause));
        setNotice(tr("The web panel started, but public access failed."));
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function changeWebHttps(on: boolean) {
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebHttps(on));
      setNotice(on ? tr("HTTPS is on. Each browser warns about the certificate once.") : tr("HTTPS is off."));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function changeWebBind(bind: string) {
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebBind(bind));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  function webOptions() {
    const known = webBinds.some((one) => one.address === webPanel.bind);
    return (
      <>
        <div className="ov-row">
          <span className="ov-mark" aria-hidden><Icon name="network" /></span>
          <div className="ov-name">
            <strong>{tr("Listen on")}</strong>
            <small>{tr("Which network can open the panel. This PC only works with a browser on this computer.")}</small>
          </div>
          <div className="ov-control">
            <Dropdown
              value={webPanel.bind}
              disabled={webBusy} why={tr("Wait until it finishes.")}
              onChange={(next) => void changeWebBind(next)}
              options={[
                { value: "", label: tr("All networks") },
                { value: "127.0.0.1", label: tr("This PC only") },
                ...webBinds.map((one) => ({ value: one.address, label: `${one.label} · ${one.address}` })),
                ...(webPanel.bind && webPanel.bind !== "127.0.0.1" && !known
                  ? [{ value: webPanel.bind, label: tr("{0} (not connected)", [webPanel.bind]) }]
                  : []),
              ]}
            />
          </div>
        </div>
        <div className="ov-row">
          <span className="ov-mark" aria-hidden><Icon name="shield" /></span>
          <div className="ov-name">
            <strong>{tr("HTTPS")}</strong>
            <small>
              {webPanel.https
                ? tr("Encrypted with a certificate this app made. Browsers warn about it once; check that the fingerprint matches.")
                : tr("Encrypts the connection with a certificate this app makes when you turn this on. Each browser warns about it once.")}
            </small>
            {webPanel.https && webPanel.fingerprint && (
              <code className="web-fingerprint" aria-label={tr("Certificate fingerprint (SHA-256)")}>{webPanel.fingerprint}</code>
            )}
          </div>
          <div className="ov-control">
            <label className="switch">
              <input
                type="checkbox"
                aria-label={tr("HTTPS")}
                checked={webPanel.https}
                disabled={webBusy}
                onChange={(event) => void changeWebHttps(event.target.checked)}
              />
              <span />
            </label>
          </div>
        </div>
      </>
    );
  }
  async function toggleDirect(on: boolean) {
    if (on && !(await confirmInternet(webPanel.port))) return;
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebDirect(on));
      setNotice(on ? tr("Port-forwarding mode is on.") : tr("Port-forwarding mode is off."));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function refreshWebAccounts() {
    rolesChanged();
    try {
      setWebAccounts(await commands.listWebAccounts());
    } catch {}
  }
  async function saveWebAccount() {
    if (!accountDraft) return;
    try {
      await commands.saveWebAccount(accountDraft.name, accountDraft.password, accountDraft.role, accountDraft.servers);
      setAccountDraft(null);
      await refreshWebAccounts();
      await refreshWebPanel();
      setNotice(tr("Saved account {0}!", [accountDraft.name]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function deleteWebAccount(name: string) {
    const ok = await confirmAction(
      tr("Delete account {0}?", [name]),
      tr("This account will no longer be able to sign in. Anyone signed in with it will be signed out."),
      tr("Delete"),
      true,
    );
    if (!ok) return;
    try {
      await commands.deleteWebAccount(name);
      await refreshWebAccounts();
      await refreshWebPanel();
      setNotice(tr("Deleted account {0}.", [name]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  return {
    webPanel,
    setWebPanel,
    webAccounts,
    setWebAccounts,
    webBinds,
    setWebBinds,
    accountDraft,
    setAccountDraft,
    webBusy,
    setWebBusy,
    openDirect,
    setOpenDirect,
    refreshWebPanel,
    toggleWebPanel,
    changeWebHttps,
    changeWebBind,
    webOptions,
    toggleDirect,
    refreshWebAccounts,
    saveWebAccount,
    deleteWebAccount,
    confirmInternet,
  };
}
