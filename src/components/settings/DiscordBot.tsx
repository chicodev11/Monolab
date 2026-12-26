import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { listenTo } from "../../lib/bridge";
import { copyText } from "../../lib/ui/copy";
import { language, tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { useServices } from "../../lib/services";
import { CopyIcon } from "../ui/CopyIcon";
import "./DiscordBot.css";

type Link = { channel: string; guild: string; serverId: string; name: string; anyoneStart: boolean; here: boolean };
type Info = { on: boolean; invite: string | null; links: Link[] };
type Code = { server: string; code: string };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  return JSON.parse(await commands.accountApi(method, path, body === undefined ? null : JSON.stringify(body))) as T;
}

export function botProblem(cause: unknown): string {
  const code = /"error":\s*"([a-z_]+)"/.exec(String(cause))?.[1];
  if (code === "signed_out") return tr("Sign in to Monolink first.");
  if (code === "bot_off") return tr("The Discord bot isn't available right now.");
  if (code === "slow_down") return tr("Too many changes. Wait a minute and try again.");
  if (code === "unreachable") return tr("Couldn't reach mnlab.cc. Check the internet connection.");
  return tr("Something went wrong. Try again.");
}

export function DiscordBot({ servers, onNotice, onError }: { servers: { id: string; name: string }[]; onNotice: (text: string) => void; onError: (text: string) => void }) {
  const { openAccount } = useServices();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    const load = async () => {
      const account = await commands.accountState().catch(() => null);
      if (gone || !account) return;
      setSignedIn(!!account.user);
      if (!account.user) {
        setInfo(null);
        return;
      }
      const next = await call<Info>("GET", "/v2/me/discord").catch(() => null);
      if (gone) return;
      setInfo(next);
      setCode((was) => (was && next?.links.some((one) => one.here && one.serverId === was.server) ? null : was));
    };
    void load();
    const live = listenTo<{ type?: string }>("account-live", (message) => {
      if (message.type === "discord_links") void load();
    });
    const changed = listenTo("account-changed", () => void load());
    return () => {
      gone = true;
      void live.then((stop) => stop());
      void changed.then((stop) => stop());
    };
  }, []);

  if (signedIn === null || (signedIn && !info?.on && !info?.links.length)) return null;

  const run = async (work: () => Promise<unknown>, notice?: string) => {
    setBusy(true);
    try {
      await work();
      if (notice) onNotice(notice);
    } catch (cause) {
      onError(botProblem(cause));
    } finally {
      setBusy(false);
    }
  };
  const makeCode = (server: { id: string; name: string }) =>
    void run(async () => {
      const made = await call<{ code: string }>("POST", "/v2/me/discord", { serverId: server.id, name: server.name, lang: language() });
      setCopied(false);
      setCode({ server: server.id, code: made.code });
    });
  const typed = code ? `/link code:${code.code}` : "";
  const wait = busy ? tr("Wait until it finishes.") : undefined;
  const elsewhere = info?.links.filter((one) => !one.here || !servers.some((server) => server.id === one.serverId)) ?? [];
  const controls = (link: Link) => (
    <>
      <label className="discord-bot-anyone">
        <input
          type="checkbox"
          className="role-check"
          checked={link.anyoneStart}
          disabled={busy}
          data-tip={wait}
          onChange={(event) => void run(() => call("PATCH", `/v2/me/discord/${link.channel}`, { anyoneStart: event.target.checked }))}
        />
        {tr("Anyone there can use /start")}
      </label>
      <button type="button" className="button small ghost" disabled={busy} data-tip={wait} onClick={() => void run(() => call("DELETE", `/v2/me/discord/${link.channel}`), tr("Discord channel unlinked."))}>
        {tr("Unlink")}
      </button>
    </>
  );

  return (
    <div className="setting-row discord-bot">
      <div>
        <strong>{tr("Discord bot")}</strong>
        <small>{tr("Link a server to a Discord channel: game chat and channel chat go both ways, and people there can use /status and /start. The chat of linked servers passes through mnlab.cc and isn't stored there.")}</small>
      </div>
      {!signedIn ? (
        <button type="button" className="button small secondary" onClick={() => openAccount?.()}>
          {tr("Sign in to Monolink")}
        </button>
      ) : (
        <>
          {info?.invite && (
            <button type="button" className="button small secondary" onClick={() => void openUrl(info.invite ?? "")}>
              {tr("Add the bot to Discord")}
            </button>
          )}
          <ul className="discord-bot-list">
            {servers.map((server) => {
              const link = info?.links.find((one) => one.here && one.serverId === server.id);
              return (
                <li key={server.id}>
                  <span className="discord-bot-name">
                    <strong>{server.name}</strong>
                    {link && <small>{tr("Linked to a channel")}</small>}
                  </span>
                  {link
                    ? controls(link)
                    : info?.on && (
                        <button type="button" className="button small secondary" disabled={busy} data-tip={wait} onClick={() => makeCode(server)}>
                          {tr("Link a channel")}
                        </button>
                      )}
                  {code?.server === server.id && !link && (
                    <div className="discord-bot-code" role="status">
                      <p>{tr("Add the bot to your Discord server, then type this in the channel. The code works once, for 10 minutes.")}</p>
                      <button
                        type="button"
                        className="button small secondary"
                        onClick={() => void copyText(typed).then(() => setCopied(true), () => onError(tr("Couldn't copy.")))}
                      >
                        <code>{typed}</code>
                        <CopyIcon done={copied} />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            {elsewhere.map((link) => (
              <li key={link.channel}>
                <span className="discord-bot-name">
                  <strong>{link.name}</strong>
                  <small>{link.here ? tr("No longer in Monolab") : tr("On another PC")}</small>
                </span>
                {controls(link)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
