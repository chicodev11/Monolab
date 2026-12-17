import { Icon } from "../../components/ui/Icon";
import { tr } from "../../lib/i18n";
import { useState } from "react";
import { List, ListRow, Banner, IconButton, FilterTabs, SegmentedControl, EmptyState } from "../../components/primitives";
import { QrCode } from "../../components/panels/QrCode";
import { RolePicker, RolesEditor } from "../../components/settings/RolesEditor";
import { roleName } from "../../lib/roles";
import { lanHost } from "../shared";
import type { AppController } from "../useAppController";

export function WebAccountModal({ app }: { app: AppController }) {
  const { accountDraft, instances, modal, saveWebAccount, setAccountDraft } = app;
  return (
<>
{modal === "web" && accountDraft && (
              <div className="modal-backdrop roomy" onClick={() => setAccountDraft(null)}>
              <div
                className="add-modal web-account-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={accountDraft.isNew ? tr("Add account") : tr("Edit account")}
                onClick={(event) => event.stopPropagation()}
              >
                <button className="close" data-tip={tr("Close")} aria-label={tr("Close")} onClick={() => setAccountDraft(null)}>
                  <Icon name="close" />
                </button>
                <h2>{accountDraft.isNew ? tr("Add account") : tr("Edit account")}</h2>
                <p className="modal-copy">
                  {tr("Sign in on the web with this account.")}</p>
                <div className="task-form">
                  <label className="field-block">
                    <span className="field-label">{tr("Name")}</span>
                    <input
                      autoFocus
                      value={accountDraft.name}
                      disabled={!accountDraft.isNew}
                      placeholder={tr("e.g. friend")}
                      onChange={(event) =>
                        setAccountDraft({ ...accountDraft, name: event.target.value })
                      }
                    />
                  </label>
                  <label className="field-block">
                    <span className="field-label">{tr("Password")}</span>
                    <input
                      type="password"
                      value={accountDraft.password}
                      placeholder={
                        accountDraft.isNew
                          ? tr("At least 8 characters")
                          : tr("Leave empty to keep the current password")
                      }
                      onChange={(event) =>
                        setAccountDraft({ ...accountDraft, password: event.target.value })
                      }
                    />
                  </label>
                  <div className="field-block">
                    <span className="field-label">{tr("Web panel permissions")}</span>
                    <RolePicker admin value={accountDraft.role} onChange={(role) => setAccountDraft({ ...accountDraft, role })} />
                  </div>
                  {accountDraft.role !== "Admin" && (
                    <div className="field-block">
                      <span className="field-label">{tr("Assigned servers")}</span>
                      {instances.length ? (
                        <List variant="box" density="compact" className="check-list">
                          {instances.map((instance) => {
                            const flipServer = (on: boolean) =>
                              setAccountDraft({
                                ...accountDraft,
                                servers: on ? [...accountDraft.servers, instance.id] : accountDraft.servers.filter((one) => one !== instance.id),
                              });
                            const on = accountDraft.servers.includes(instance.id);
                            return (
                              <ListRow
                                key={instance.id}
                                leading={<input type="checkbox" checked={on} aria-label={instance.name} onChange={(event) => flipServer(event.target.checked)} />}
                                onClick={() => flipServer(!on)}
                                mainProps={{ tabIndex: -1 }}
                                title={instance.name}
                                meta={<>{instance.core} {instance.version}</>}
                              />
                            );
                          })}
                        </List>
                      ) : (
                        <p className="tool-empty">{tr("No servers added yet.")}</p>
                      )}
                    </div>
                  )}
                </div>
                <div className="modal-actions">
                  <button
                    className="button secondary"
                    onClick={() => setAccountDraft(null)}
                  >
                    {tr("Cancel")}</button>
                  <button className="button primary" onClick={() => void saveWebAccount()}>
                    {tr("Save")}</button>
                </div>
              </div>
              </div>
            )}
</>
  );
}

export function WebPanelModal({ app }: { app: AppController }) {
  const { changeWebBind, confirmAction, copiedKey, deleteWebAccount, flashCopied, modal, openDirect, roleList, setAccountDraft, setError, setNotice, setOpenDirect, setWebPanel, toggleDirect, toggleWebPanel, webAccounts, webBusy, webOptions, webPanel } = app;
  const [tab, setTab] = useState<"open" | "logins" | "roles">("open");
  if (modal !== "web") return null;
  const ways = [
    { value: "local", label: tr("This PC only"), hint: tr("Only a browser on this computer.") },
    { value: "wifi", label: tr("Same Wi-Fi"), hint: tr("Only devices at home can open it.") },
    { value: "internet", label: tr("Anywhere on the internet"), hint: tr("Needs port forwarding on your router. Use HTTPS and strong passwords.") },
  ];
  const way = openDirect ? "internet" : webPanel.bind === "127.0.0.1" ? "local" : "wifi";
  const pickWay = (next: string) => {
    setOpenDirect(next === "internet");
    if (next === "local") void changeWebBind("127.0.0.1");
    else if (webPanel.bind === "127.0.0.1") void changeWebBind("");
  };
  const addLogin = () => setAccountDraft({ name: "", role: "Admin", servers: [], password: "", isNew: true });
  return (
    <div className="web-page">
      <div className="web-top">
        <FilterTabs
          label={tr("Web panel")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "open", label: tr("Access") },
            { value: "logins", label: tr("Web panel logins") },
            { value: "roles", label: tr("Roles") },
          ]}
        />
        {tab === "open" &&
          (webPanel.on ? (
            <button className="button danger" onClick={() => void toggleWebPanel(false)}>
              <Icon name="stop" />
              {tr("Disable")}
            </button>
          ) : (
            <button className="button primary" disabled={webBusy || webAccounts.length === 0} data-tip={webAccounts.length === 0 ? tr("Make an admin login first (step 1).") : undefined} onClick={() => void toggleWebPanel(true)}>
              <Icon name="play" />
              {webBusy ? tr("Connecting…") : tr("Start web panel")}
            </button>
          ))}
        {tab === "logins" && (
          <button className="button secondary" onClick={addLogin}>
            <Icon name="plus" />
            {tr("Add")}
          </button>
        )}
      </div>
      {tab === "open" && (
        <>
          {webPanel.on && webPanel.direct && (
            <Banner tone={webPanel.https ? "warn" : "danger"}>
              {webPanel.https
                ? tr("If your router forwards port {0} to {1}, the panel is accessible from the internet. HTTPS encrypts it; use strong passwords.", [webPanel.port, lanHost(webPanel.address)])
                : tr("If your router forwards port {0} to {1}, the panel is accessible from the internet. The connection isn't encrypted, so your password is sent in plain text.", [webPanel.port, lanHost(webPanel.address)])}
            </Banner>
          )}
          <section className="ov-list" aria-label={tr("Web panel")}>
            <div className="ov-row">
              <span className="ov-mark" aria-hidden><Icon name="cloud" /></span>
              <div className="ov-name">
                <strong>{webPanel.on ? tr("The web panel is running") : tr("The web panel is off")}</strong>
                <small>
                  {webPanel.on
                    ? webPanel.accounts
                      ? tr("{0} viewing", [webPanel.viewers])
                      : tr("No accounts yet. You can only view the panel.")
                    : tr("Turn it on to check servers from a browser. Sign in to start, stop and send commands.")}
                </small>
              </div>
              {webPanel.on && (
                <div className="ov-control">
                  <button
                    type="button"
                    className={`reach-address${copiedKey === "web-in" ? " done" : ""}`}
                    data-tip={tr("Click to copy")}
                    onClick={() => {
                      flashCopied("web-in");
                      void navigator.clipboard.writeText(webPanel.address);
                      setNotice(tr("Address copied!"));
                    }}
                  >
                    <code>{webPanel.address}</code>
                    <Icon name={copiedKey === "web-in" ? "check" : "copy"} />
                  </button>
                </div>
              )}
            </div>
            {webPanel.on && (
              <div className="ov-row">
                <span className="ov-mark" aria-hidden><Icon name="monitor" /></span>
                <div className="ov-name">
                  <strong>{tr("Open on a phone")}</strong>
                  <small>{tr("Scan the code with a phone on the same Wi-Fi.")}</small>
                </div>
                <div className="ov-control web-qr">
                  <QrCode text={webPanel.address} />
                </div>
              </div>
            )}
            {webPanel.on && webPanel.direct && (
              <div className="ov-row">
                <span className="ov-mark" aria-hidden><Icon name="globe" /></span>
                <div className="ov-name">
                  <strong>{tr("Direct")}</strong>
                  <small>{tr("You can find your public IP in your router's admin settings.")}</small>
                </div>
                <div className="ov-control">
                  <span className="reach-address empty"><code>{webPanel.https ? "https" : "http"}://{tr("Public IP")}:{webPanel.port}/</code></span>
                </div>
              </div>
            )}
            {!webPanel.on && (
              <div className="ov-row">
                <span className="ov-mark" aria-hidden><Icon name="home" /></span>
                <div className="ov-name">
                  <strong>{tr("Who can open it?")}</strong>
                  <small>{ways.find((one) => one.value === way)?.hint}</small>
                </div>
                <div className="ov-control">
                  <SegmentedControl value={way} onChange={pickWay} options={ways.map(({ value, label }) => ({ value, label }))} />
                </div>
              </div>
            )}
            {webOptions()}
            {webPanel.on ? (
              <div className="ov-row">
                <span className="ov-mark" aria-hidden><Icon name="globe" /></span>
                <div className="ov-name">
                  <strong>{tr("Port forwarding")}</strong>
                  <small>{tr("Needs port forwarding on your router. Use HTTPS and strong passwords.")}</small>
                </div>
                <div className="ov-control">
                  <label className="switch">
                    <input type="checkbox" aria-label={tr("Port forwarding")} checked={webPanel.direct} disabled={webBusy} onChange={(event) => void toggleDirect(event.target.checked)} />
                    <span />
                  </label>
                </div>
              </div>
            ) : (
              <div className="ov-row">
                <span className="ov-mark" aria-hidden><Icon name="plug" /></span>
                <div className="ov-name">
                  <strong>{tr("Port")}</strong>
                </div>
                <div className="ov-control">
                  <input
                    className="web-port-input"
                    type="number"
                    min={1024}
                    max={65535}
                    aria-label={tr("Port")}
                    value={webPanel.port}
                    onChange={(event) => setWebPanel({ ...webPanel, port: Number(event.target.value) || 25566 })}
                  />
                </div>
              </div>
            )}
          </section>
        </>
      )}
      {tab === "logins" &&
        (webAccounts.length ? (
          <List variant="box" empty={null}>
            {webAccounts.map((account) => (
              <ListRow
                key={account.name}
                leading={<span className="web-account-mark">{account.name.slice(0, 1).toUpperCase()}</span>}
                title={account.name}
                subtitle={
                  <>
                    {roleName(account.role, roleList)}
                    {account.role !== "Admin"
                      ? ` · ${account.servers.length ? tr("{0, plural, one {# server} other {# servers}}", [account.servers.length]) : tr("No servers assigned")}`
                      : tr(" · all servers")}
                  </>
                }
                actions={
                  <>
                    <IconButton label={tr("Edit")} icon="pencil" onClick={() => setAccountDraft({ ...account, password: "", isNew: false })} />
                    <IconButton label={tr("Delete")} icon="trash" className="danger" onClick={() => void deleteWebAccount(account.name)} />
                  </>
                }
              />
            ))}
          </List>
        ) : (
          <EmptyState
            icon="users"
            title={tr("None yet")}
            action={<button className="button primary" onClick={addLogin}><Icon name="plus" />{tr("Create admin account")}</button>}
          />
        ))}
      {tab === "roles" && <RolesEditor onError={setError} onNotice={setNotice} confirm={confirmAction} />}
    </div>
  );
}
