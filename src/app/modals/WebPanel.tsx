import { Icon } from "../../components/ui/Icon";
import { tr } from "../../lib/i18n";
import { List, ListRow, Banner, IconButton } from "../../components/primitives";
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
  return (
<>
{modal === "web" && (
              <>
                <div className="panel-head">
                  <div>
                    <h2>{tr("Web panel")}</h2>
                    <p className="modal-copy">{tr("View and manage this app's servers from your phone or laptop browser.")}</p>
                  </div>
                </div>
                <div className="web-layout">
                  <section className={`web-card ${webPanel.on ? "live" : ""}`}>
                    <header className="web-card-head">
                      <span className="web-mark">
                        <Icon name="cloud" />
                      </span>
                      <div>
                        <strong>{webPanel.on ? tr("The web panel is running") : tr("The web panel is off")}</strong>
                        <small>
                          {webPanel.on
                            ? tr("{0} viewing", [webPanel.viewers])
                            : tr("Turn it on to check servers from a browser. Sign in to start, stop and send commands.")}
                        </small>
                      </div>
                    </header>
                    {webPanel.on ? (
                      <>
                        <div className="web-live">
                          <div className="web-links">
                            <button
                              className={`web-link copy-mark ${copiedKey === "web-in" ? "done" : ""}`}
                              onClick={() => {
                                flashCopied("web-in");
                                void navigator.clipboard.writeText(webPanel.address);
                                setNotice(tr("Address copied!"));
                              }}
                            >
                              <span>{tr("Local")}</span>
                              <code>{webPanel.address}</code>
                              <Icon name={copiedKey === "web-in" ? "check" : "copy"} />
                            </button>
                            {webPanel.direct && (
                              <span className="web-link web-link-note" data-tip={tr("You can find your public IP in your router's admin settings.")}>
                                <span>{tr("Direct")}</span>
                                <code>{webPanel.https ? "https" : "http"}://{tr("Public IP")}:{webPanel.port}/</code>
                              </span>
                            )}
                            {!webPanel.accounts && <p className="muted web-note">{tr("No accounts yet. You can only view the panel.")}</p>}
                          </div>
                          <QrCode text={webPanel.address} />
                        </div>
                        {webPanel.direct && (
                          <Banner tone={webPanel.https ? "warn" : "danger"}>
                            {webPanel.https
                              ? tr("If your router forwards port {0} to {1}, the panel is accessible from the internet. HTTPS encrypts it; use strong passwords.", [webPanel.port, lanHost(webPanel.address)])
                              : tr("If your router forwards port {0} to {1}, the panel is accessible from the internet. The connection isn't encrypted, so your password is sent in plain text.", [webPanel.port, lanHost(webPanel.address)])}
                          </Banner>
                        )}
                        {webOptions()}
                        <div className="web-actions">
                          <label className="switch-line">
                            <span>{tr("Port forwarding")}</span>
                            <span className="switch">
                              <input type="checkbox" aria-label={tr("Port forwarding")} checked={webPanel.direct} disabled={webBusy} onChange={(event) => void toggleDirect(event.target.checked)} />
                              <span />
                            </span>
                          </label>
                          <span className="live-spacer" />
                          <button className="button danger" onClick={() => void toggleWebPanel(false)}>
                            <Icon name="stop" />
                            {tr("Disable")}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        {/* Three steps in order (P4): a login first, then who can open it, then start. */}
                        <ol className="web-steps">
                          <li className={webAccounts.length ? "done" : ""}>
                            <b>{tr("Make an admin login")}</b>
                            {webAccounts.length ? (
                              <small>{tr("{0, plural, one {# login} other {# logins}} ready", [webAccounts.length])}</small>
                            ) : (
                              <button type="button" className="button primary small" onClick={() => setAccountDraft({ name: "", role: "Admin", servers: [], password: "", isNew: true })}>
                                <Icon name="plus" />
                                {tr("Make one")}
                              </button>
                            )}
                          </li>
                          <li>
                            <b>{tr("Who can open it?")}</b>
                          </li>
                        </ol>
                        <div className="web-ways" role="radiogroup" aria-label={tr("Who can open it?")}>
                          {[
                            { id: "local", icon: "monitor", label: tr("This PC only"), hint: tr("Only a browser on this computer.") },
                            { id: "wifi", icon: "home", label: tr("Same Wi-Fi"), hint: tr("Only devices at home can open it.") },
                            { id: "internet", icon: "globe", label: tr("Anywhere on the internet"), hint: tr("Needs port forwarding on your router. Use HTTPS and strong passwords.") },
                          ].map((way) => {
                            const current = openDirect ? "internet" : webPanel.bind === "127.0.0.1" ? "local" : "wifi";
                            const on = way.id === current;
                            return (
                              <label className={`web-way ${on ? "on" : ""}`} key={way.id}>
                                <input
                                  type="radio"
                                  name="web-way"
                                  checked={on}
                                  disabled={webBusy}
                                  onChange={() => {
                                    setOpenDirect(way.id === "internet");
                                    if (way.id === "local") void changeWebBind("127.0.0.1");
                                    else if (webPanel.bind === "127.0.0.1") void changeWebBind("");
                                  }}
                                />
                                <i className="web-way-icon">
                                  <Icon name={way.icon} />
                                </i>
                                <span>
                                  <b>{way.label}</b>
                                  <small>{way.hint}</small>
                                </span>
                                <span className="web-way-radio" aria-hidden />
                              </label>
                            );
                          })}
                        </div>
                        <ol className="web-steps" start={3}>
                          <li>
                            <b>{tr("Start")}</b>
                          </li>
                        </ol>
                        {webOptions()}
                        <div className="web-actions">
                          <label className="web-port">
                            {tr("Port")}
                            <input
                              type="number"
                              min={1024}
                              max={65535}
                              value={webPanel.port}
                              onChange={(event) => setWebPanel({ ...webPanel, port: Number(event.target.value) || 25566 })}
                            />
                          </label>
                          <span className="live-spacer" />
                          <button className="button primary" disabled={webBusy || webAccounts.length === 0} data-tip={webAccounts.length === 0 ? tr("Make an admin login first (step 1).") : undefined} onClick={() => void toggleWebPanel(true)}>
                            <Icon name="play" />
                            {webBusy ? tr("Connecting…") : tr("Start web panel")}
                          </button>
                        </div>
                      </>
                    )}
                  </section>
                  <section className="web-card web-accounts">
                    <header className="web-card-head">
                      <div>
                        <strong>{tr("Web panel logins")}</strong>
                        <small>{webAccounts.length ? tr("{0, plural, one {# account} other {# accounts}} · sign in with these", [webAccounts.length]) : tr("None yet")}</small>
                      </div>
                      <button
                        className={`button ${webAccounts.length ? "secondary" : "primary"} small`}
                        onClick={() => setAccountDraft({ name: "", role: "Admin", servers: [], password: "", isNew: true })}
                      >
                        <Icon name="plus" />
                        {webAccounts.length ? tr("Add") : tr("Create admin account")}
                      </button>
                    </header>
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
                  </section>
                  <RolesEditor onError={setError} onNotice={setNotice} confirm={confirmAction} />
                </div>
              </>
            )}
</>
  );
}
