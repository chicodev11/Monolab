import { copyText } from "../../lib/ui/copy";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { LiveState_Serialize, PlayerEntry as GenPlayer, PlayerActivityEntry as GenPlayerActivity, PlayerSnapshot as GenPlayerSnapshot } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { onWeb } from "../../lib/bridge";
import { setAgentPlayer } from "../../lib/agent/agentScreen";
import { keepSameLive } from "../../lib/same";
import { period, useAttention } from "../../lib/polling";
import { useServices } from "../../lib/services";
import type { PlayerInfo, PlayerDataFile, PlayerHistory } from "../../lib/bindings";
import { dropPlayerJump, usePlayerJump } from "../../lib/players/playerJump";
import { Button, EmptyState, ListRow, DropdownMenu, SegmentedControl, List, SearchField, FilterTabs, Badge } from "../primitives";
import { fileSize, relativeTime, isOff } from "../../lib/format";
import { Icon } from "../ui/Icon";
import { enchantLevel, maxDurability } from "../../lib/players/items";
import { giveLine, takeLine } from "../../lib/players/handItems";
import { ContextMenu } from "../ui/ContextMenu";
import { GiveDialog } from "./GiveDialog";
import { PlayerPermissions } from "../panels/PlayerPermissions";
import { SharedListDialog } from "../dialogs/SharedListDialog";
import { PlayerAdvancements } from "./PlayerAdvancements";
import { BanDialog, ConductPage, PlayerMarks, type BanChoice } from "./PlayerConduct";
import { PlayerCalendar } from "./PlayerCalendar";
import { PlayerRanks } from "./PlayerRanks";
import { PlayerSaves } from "./PlayerSaves";
import { Meter, PlayerStats } from "./PlayerStats";
import { awayText, playTime } from "./playerText";

const TAKE_SETTLE_MS = 20_000;
const inSession = (info: PlayerInfo) => info.sessions.length > 0 && !info.sessions[info.sessions.length - 1].left;

function playerFileKind(kind: string): string {
  if (kind === "data") return tr("Player data");
  if (kind === "stats") return tr("Statistics");
  if (kind === "advancements") return tr("Advancements");
  return kind;
}

const HISTORY_ICONS: Record<string, string> = { first_join: "sparkles", death: "skull", advancement: "shield-check", kick: "ban", world: "mountain", gamemode: "wand" };

function PlayerHistoryView({ history, online }: { history: PlayerHistory; online: boolean }) {
  const when = (seconds: number) => new Date(seconds * 1000).toLocaleString();
  const rows = [
    ...history.sessions.map((one, at) => ({ at: one.start, key: `s${at}`, session: one })),
    ...history.events.map((one, at) => ({ at: one.at, key: `e${at}`, event: one })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 300);
  const eventTitle = (kind: string, text: string) => {
    switch (kind) {
      case "first_join":
        return tr("First join");
      case "death":
        return text || tr("Died");
      case "advancement":
        return tr("Advancement: {0}", [text]);
      case "kick":
        return text ? tr("Kicked: {0}", [text]) : tr("Kicked");
      case "world":
        return tr("World: {0}", [text]);
      case "gamemode":
        return tr("Game mode: {0}", [text]);
      default:
        return text ? `${kind} · ${text}` : kind;
    }
  };
  return (
    <>
      <div className="monitor-grid">
        <div>
          <span>{tr("First seen")}</span>
          <strong className="text-value">{history.firstSeen ? new Date(history.firstSeen * 1000).toLocaleDateString() : "—"}</strong>
        </div>
        <div>
          <span>{tr("Last seen")}</span>
          <strong className="text-value">{online ? tr("Online now") : history.lastSeen ? relativeTime(history.lastSeen) : "—"}</strong>
        </div>
        <div>
          <span>{tr("Play time")}</span>
          <strong>{playTime(history.playSeconds)}</strong>
        </div>
        <div>
          <span>{tr("Sessions")}</span>
          <strong>{history.sessions.length}</strong>
        </div>
      </div>
      {history.sessions.length > 0 && <PlayerCalendar history={history} online={online} />}
      {rows.length ? (
        <List variant="box" density="compact" className="player-sessions">
          {rows.map((row) =>
            "session" in row && row.session ? (
              <ListRow
                key={row.key}
                leading={<Icon name="clock" />}
                title={
                  <>
                    <span>{when(row.session.start)}</span> <span className="muted">→</span>{" "}
                    <span>{row.session.end ? new Date(row.session.end * 1000).toLocaleTimeString() : online ? tr("Now") : "?"}</span>
                  </>
                }
                subtitle={[row.session.end ? playTime(row.session.end - row.session.start) : "", row.session.world].filter(Boolean).join(" · ")}
              />
            ) : "event" in row && row.event ? (
              <ListRow key={row.key} leading={<Icon name={HISTORY_ICONS[row.event.kind] ?? "tag"} />} title={eventTitle(row.event.kind, row.event.text)} subtitle={when(row.event.at)} />
            ) : null,
          )}
        </List>
      ) : (
        <p className="muted player-note">{tr("Nothing kept yet.")}</p>
      )}
    </>
  );
}

type Player = Sent<GenPlayer>;
type PlayerActivity = Sent<GenPlayerActivity>;
type PlayerSnapshot = Sent<GenPlayerSnapshot>;
type Held = PlayerSnapshot["inventory"][number];
type PlayerAction = "whitelist" | "operator" | "ban" | "kick";
type PlayerTab = "online" | "all" | "whitelist" | "operator" | "ban" | "reports" | "ranks" | "permissions";
type PlayersServer = { id: string; name: string; core: string; version: string; status: string; panelHost?: string; remoteHost?: string };

export function PlayersPage({
  server,
  tab: playerTab,
  onTab: setPlayerTab,
  onOpenFile,
}: {
  server: PlayersServer;
  tab: PlayerTab;
  onTab: (tab: PlayerTab) => void;
  onOpenFile?: (path: string) => void;
}) {
  const { onError, onNotice, confirm, askText, askChoice, call } = useServices();
  const attention = useAttention();
  const [loaded, setLoaded] = useState(false);
  const [players, setPlayers] = useState<Player[]>([]);
  const [playerActivity, setPlayerActivity] = useState<PlayerActivity[]>([]);
  const [playerSnapshot, setPlayerSnapshot] = useState<PlayerSnapshot | null>(null);
  const [times, setTimes] = useState<Record<string, { lastSeen: number; playSeconds: number | null }>>({});
  const [heads, setHeads] = useState<Record<string, string>>({});
  const [itemNames, setItemNames] = useState<Record<string, string>>({});
  const tookAt = useRef(0);
  const [itemIcons, setItemIcons] = useState<Record<string, string>>({});
  const [enchantNames, setEnchantNames] = useState<Record<string, string>>({});
  const [playerName, setPlayerName] = useState("");
  const [playerQuery, setPlayerQuery] = useState("");
  const [playerAdding, setPlayerAdding] = useState(false);
  const [live, setLive] = useState<LiveState_Serialize | null>(null);
  const useRcon = false;

  async function reload() {
    try {
      const entries = await commands.listPlayers(server.id);
      setPlayers(entries);
      setPlayerSnapshot(null);
      void commands.listPlayerActivity(server.id).then(setPlayerActivity).catch(() => setPlayerActivity([]));
      void commands
        .playerTimes(server.id)
        .then((found) => setTimes(Object.fromEntries(found.map((one) => [one.uuid, one]))))
        .catch(() => undefined);
      const uuids = entries.map((player) => player.uuid).filter((uuid) => uuid.length === 36);
      if (uuids.length)
        void commands
          .getPlayerHeads(uuids)
          .then((found) => setHeads((current) => ({ ...current, ...found })))
          .catch(() => undefined);
    } catch (cause) {
      onError(String(cause));
    } finally {
      setLoaded(true);
    }
  }
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  const livePeriod = period(1_000, attention);
  useEffect(() => {
    const id = server.id;
    const read = () =>
      void commands
        .readLive(id)
        .then((next) => setLive((old) => keepSameLive(old, next)))
        .catch(() => setLive(null));
    read();
    if (livePeriod === null) return;
    const timer = window.setInterval(read, livePeriod);
    return () => window.clearInterval(timer);
  }, [server.id, livePeriod]);

  const liveInvPeriod = period(5_000, attention);
  const liveInvUuid = playerSnapshot?.live ? playerSnapshot.uuid : null;
  useEffect(() => {
    if (!liveInvUuid || liveInvPeriod === null) return;
    const id = server.id;
    const uuid = liveInvUuid;
    const timer = window.setInterval(() => {
      void commands.readPlayerNbt(id, uuid).then(
        (next) => {
          const since = Date.now() - tookAt.current;
          if (since < TAKE_SETTLE_MS && (next.modifiedAt + 1) * 1000 < tookAt.current) return;
          setPlayerSnapshot((was) => (was && was.uuid === uuid ? next : was));
        },
        () => undefined,
      );
    }, liveInvPeriod);
    return () => window.clearInterval(timer);
  }, [server.id, liveInvUuid, liveInvPeriod]);
  const newItems = playerSnapshot ? [...playerSnapshot.inventory, ...playerSnapshot.enderItems].map((one) => one.id).filter((id) => !(id in itemIcons)).sort().join() : "";
  const showArt = useRef((_: PlayerSnapshot) => {});
  useEffect(() => {
    showArt.current = loadSnapshotArt;
  });
  useEffect(() => {
    if (playerSnapshot && newItems) showArt.current(playerSnapshot);
  }, [playerSnapshot, newItems]);

  const actionLabels: Record<PlayerAction, string> = {
    whitelist: tr("Whitelist"),
    operator: "OP",
    ban: tr("Ban"),
    kick: tr("Kick"),
  };
  function askAbout(name: string, action: PlayerAction, off: boolean) {
    if (action === "kick") return tr("Kick {0} from the server?", [name]);
    if (action === "ban")
      return off ? tr("Unban {0}?", [name]) : tr("Ban {0}?", [name]);
    if (action === "whitelist")
      return off
        ? tr("Remove {0} from the whitelist?", [name])
        : tr("Add {0} to the whitelist?", [name]);
    return off ? tr("Remove operator status from {0}?", [name]) : tr("Give {0} operator status?", [name]);
  }
  async function applyPlayerAccess(
    name: string,
    uuid: string,
    action: PlayerAction,
    current?: boolean,
    ban?: BanChoice,
  ) {
    if (!server) return false;
    const live = server.status === "running";
    const label = actionLabels[action];
    const turningOff = action !== "kick" && current === true;
    const body = live
      ? tr("The server is running, so this is applied right away with a console command.") + (action === "kick" ? "" : " " + tr("The server updates its list file as well."))
      : tr("The server is stopped, so the list file is edited directly.");
    if (
      action !== "whitelist" &&
      !ban &&
      !(await confirm(
        askAbout(name, action, turningOff),
        body,
        action === "kick"
          ? tr("Kick")
          : action === "ban"
            ? turningOff
              ? tr("Unban")
              : tr("Ban")
            : turningOff
              ? tr("Remove")
              : tr("Add"),
        action === "kick" || action === "ban",
      ))
    )
      return false;
    const ok = await call(
      () =>
        commands.togglePlayerAccess({ id: server.id, name, uuid, action, ...(ban && { reason: ban.reason, minutes: ban.minutes }) }).then((result) => {
          if (result.failed.length) onError(tr("Couldn't change it on {0}.", [result.failed.join(", ")]));
          return result;
        }),
      action === "kick"
        ? tr("Kicked {0}.", [name])
        : action === "ban"
          ? turningOff
            ? tr("Unbanned {0}.", [name])
            : tr("Banned {0}.", [name])
          : tr("Changed {1} for {0}.", [name, label]),
    );
    if (ok) void reload();
    return ok;
  }
  async function updatePlayer(player: Player, action: PlayerAction) {
    const current =
      action === "whitelist"
        ? player.whitelisted
        : action === "operator"
          ? player.operator
          : player.banned;
    await applyPlayerAccess(player.name, player.uuid, action, current);
  }
  const [itemMenu, setItemMenu] = useState<{ x: number; y: number; player: string; item: Held; ender: boolean } | null>(null);
  const [giving, setGiving] = useState<{ player: string; item: string } | null>(null);
  const [playerAddKind, setPlayerAddKind] = useState<"whitelist" | "operator" | "ban">("whitelist");
  const [sharing, setSharing] = useState<"whitelist" | "ban" | null>(null);
  const [hasLuckPerms, setHasLuckPerms] = useState(false);
  const luckPermsServer = server?.id;
  useEffect(() => {
    if (!luckPermsServer) return;
    let live = true;
    commands.pluginIntegrations(luckPermsServer).then(
      (found) => live && setHasLuckPerms(Boolean(found.luckperms)),
      () => live && setHasLuckPerms(false),
    );
    return () => {
      live = false;
    };
  }, [luckPermsServer]);
  const [banning, setBanning] = useState<{ name: string; ban: (choice: BanChoice) => Promise<unknown> } | null>(null);
  async function addPlayerHere() {
    if (playerAddKind === "ban") setBanning({ name: playerName.trim(), ban: (choice) => addPlayer("ban", choice) });
    else await addPlayer(playerAddKind);
  }
  async function banPlayer(player: Player) {
    if (player.banned) await updatePlayer(player, "ban");
    else setBanning({ name: player.name, ban: (choice) => applyPlayerAccess(player.name, player.uuid, "ban", false, choice) });
  }
  const openNamed = (name: string) => {
    const player = players.find((one) => one.name.toLowerCase() === name.toLowerCase());
    if (player) void openPlayerInfo(player);
    else onError(tr("{0} isn't in the player list.", [name]));
  };
  async function addPlayer(action: PlayerAction, ban?: BanChoice) {
    if (!server || !playerName.trim()) return;
    const live = server.status === "running";
    let uuid = "";
    if (!live) {
      uuid = await findUuid(playerName.trim());
      if (!uuid) {
        onError(
          tr("Couldn't find {0} on Mojang. Check the name and try again. If the server is running, you can use just the name.", [playerName.trim()]),
        );
        return;
      }
    }
    const ok = await applyPlayerAccess(
      playerName.trim(),
      uuid,
      action,
      false,
      ban,
    );
    if (ok) setPlayerName("");
  }
  const [playerInfo, setPlayerInfo] = useState<{ player: Player; info: PlayerInfo | null; failed: string } | null>(null);
  const shownPlayer = playerInfo?.player.name ?? "";
  useEffect(() => {
    setAgentPlayer(shownPlayer);
    return () => setAgentPlayer("");
  }, [shownPlayer]);
  const [infoTab, setInfoTab] = useState<"status" | "data" | "stats" | "advancements" | "sessions" | "conduct" | "files">("status");
  async function openPlayerInfo(player: Player, keepTab = false) {
    const instance = server;
    if (!keepTab) setInfoTab("status");
    setSavedView(null);
    setPlayerInfo((was) => ({ player, info: keepTab && was?.player.uuid === player.uuid ? was.info : null, failed: "" }));
    void loadPlayerSnapshot(player, true);
    try {
      const info = await commands.playerInfo(instance.id, player.uuid, player.name);
      setPlayerInfo((was) => (was && was.player.uuid === player.uuid ? { ...was, info } : was));
    } catch (cause) {
      setPlayerInfo((was) => (was && was.player.uuid === player.uuid ? { ...was, failed: String(cause) } : was));
    }
  }
  const jump = usePlayerJump();
  const jumpReady = !!jump && jump.server === server.id && loaded;
  useEffect(() => {
    if (!jumpReady || !jump) return;
    dropPlayerJump();
    const found = players.find((one) => one.name.toLowerCase() === jump.name.toLowerCase());
    if (found) void openPlayerInfo(found);
    else onError(tr("{0} isn't in the player list yet.", [jump.name]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpReady]);
  async function advancementsChanged(player: Player, ids: string[], grant: boolean, sent: boolean) {
    if (!sent) {
      const info = await commands.playerInfo(server.id, player.uuid, player.name);
      setPlayerInfo((was) => (was && was.player.uuid === player.uuid ? { ...was, info } : was));
      return;
    }
    if (!live && !inSession(await commands.playerInfo(server.id, player.uuid, player.name)))
      throw tr("{0} is no longer online.", [player.name]);
    setPlayerInfo((was) => {
      if (!was?.info || was.player.uuid !== player.uuid) return was;
      const rest = (was.info.advancements ?? []).filter((one) => !ids.includes(one.id));
      const given = grant ? ids.map((id) => ({ id, done: true, at: "", got: [] })) : [];
      return { ...was, info: { ...was.info, advancements: [...rest, ...given] } };
    });
  }
  async function refreshPlayer(player: Player) {
    const instance = server;
    try {
      setPlayers(await commands.listPlayers(instance.id));
      const found = await commands.getPlayerHeads([player.uuid]).catch(() => ({}));
      setHeads((current) => ({ ...current, ...found }));
      onNotice(tr("Refreshed {0}.", [player.name]));
    } catch (cause) {
      onError(String(cause));
    }
  }
  function closePlayerInfo() {
    setPlayerInfo(null);
    setPlayerSnapshot(null);
    setSavedView(null);
  }
  async function deletePlayerData(player: Player, info: PlayerInfo | null) {
    const instance = server;
    if ((live?.players ?? []).some((one) => one.name === player.name)) {
      onError(tr("{0} is online. Kick them or stop the server first.", [player.name]));
      return;
    }
    const files = (info?.files ?? []).filter((one) => one.kind === "data" || one.kind === "stats" || one.kind === "advancements");
    if (!files.length) {
      onNotice(tr("There is no saved data for {0}.", [player.name]));
      return;
    }
    const ok = await confirm(
      tr("Move {0}'s data to the trash?", [player.name]),
      tr("Their inventory, position, statistics and advancements in this world go to the server's trash. They start fresh the next time they join. Plugin files stay."),
      tr("Move to trash"),
      true,
    );
    if (!ok) return;
    const done = await call(async () => {
      for (const one of files) await commands.trashServerPath(instance.id, one.path);
    }, tr("Moved {0}'s data to the trash.", [player.name]));
    if (done) void openPlayerInfo(player, true);
  }
  function loadSnapshotArt(snapshot: PlayerSnapshot) {
    const items = [...snapshot.inventory, ...snapshot.enderItems];
    const ids = items.map((one) => one.id);
    void loadItemNames(server, ids);
    void loadItemIcons(server, ids);
    void loadEnchantNames(server, items.flatMap((one) => one.enchantments.map((e) => e.id)));
  }
  async function loadPlayerSnapshot(player: Player, quiet = false) {
    try {
      const snapshot = await commands.readPlayerNbt(server.id, player.uuid);
      setPlayerSnapshot(snapshot);
      loadSnapshotArt(snapshot);
    } catch (cause) {
      setPlayerSnapshot(null);
      if (!quiet) onError(String(cause));
    }
  }
  async function editSavedItem(item: { slot: number; count: number }, ender: boolean) {
    if (!server || !playerSnapshot) return;
    const text = await askText(tr("Change item count"), tr("Count (0 deletes it)"), String(item.count), tr("Change"));
    if (text == null) return;
    const count = Number(text.trim());
    if (!Number.isInteger(count) || count < 0 || count > 99) {
      onError(tr("Enter a number from 0 to 99."));
      return;
    }
    if (count === item.count) return;
    try {
      await commands.editPlayerItem(server.id, playerSnapshot.uuid, ender, item.slot, count);
      setPlayerSnapshot(await commands.readPlayerNbt(server.id, playerSnapshot.uuid));
      onNotice(count === 0 ? tr("Deleted the item.") : tr("Changed the item count."));
    } catch (cause) {
      onError(String(cause));
    }
  }
  async function runOnServer(line: string | null, done: string) {
    if (!line) {
      onError(tr("This server version can't do that from the app."));
      return false;
    }
    return await call(() => commands.sendConsoleCommand(server.id, line), done);
  }
  async function takeItem(player: string, item: Held, ender: boolean, all: boolean) {
    const label = item.name || itemNames[item.id] || item.id.replace("minecraft:", "");
    let count = item.count;
    if (all) {
      const ok = await confirm(
        tr("Take {0} ×{1} from {2}?", [label, item.count, player]),
        tr("It is deleted from the inventory. Enchantments and names on it are lost."),
        tr("Take back"),
        true,
      );
      if (!ok) return;
    } else {
      const text = await askText(tr("Take {0} from {1}", [label, player]), tr("Count (1 to {0})", [item.count]), "1", tr("Take back"), true);
      if (text == null) return;
      count = Number(text.trim());
      if (!Number.isInteger(count) || count < 1 || count > item.count) {
        onError(tr("Enter a number from 1 to {0}.", [item.count]));
        return;
      }
    }
    const sent = await runOnServer(takeLine(server, player, item, ender, count), tr("Asked the server to take {0} ×{1} from {2}.", [label, count, player]));
    if (!sent) return;
    tookAt.current = Date.now();
    const less = (list: Held[]) => list.flatMap((one) => (one.slot !== item.slot ? [one] : one.count > count ? [{ ...one, count: one.count - count }] : []));
    setPlayerSnapshot((was) => (was?.live ? { ...was, [ender ? "enderItems" : "inventory"]: less(ender ? was.enderItems : was.inventory) } : was));
  }
  async function findUuid(name: string): Promise<string> {
    try {
      const profile = await commands.lookupMojangProfile(name);
      setPlayerName(profile.name);
      if (profile.head)
        setHeads((current) => ({ ...current, [profile.uuid]: profile.head }));
      return profile.uuid;
    } catch {
      return "";
    }
  }
  async function loadItemNames(instance: { version: string }, ids: string[]) {
    const fresh = [...new Set(ids)].filter((id) => !(id in itemNames));
    if (!fresh.length) return;
    const found = await commands.itemNames(instance.version, fresh).catch(() => ({}) as Record<string, string>);
    if (Object.keys(found).length) setItemNames((was) => ({ ...was, ...found }));
  }
  async function loadEnchantNames(instance: { version: string }, ids: string[]) {
    const fresh = [...new Set(ids)].filter((id) => !(id in enchantNames));
    if (!fresh.length) return;
    const found = await commands.enchantmentNames(instance.version, fresh).catch(() => ({}) as Record<string, string>);
    if (Object.keys(found).length) setEnchantNames((was) => ({ ...was, ...found }));
  }
  async function loadItemIcons(instance: { id: string }, ids: string[]) {
    const fresh = [...new Set(ids)].filter((id) => !(id in itemIcons));
    if (!fresh.length) return;
    const { icons: found, waiting } = await commands.serverItemIcons(instance.id, fresh).catch(() => ({ icons: {} as Record<string, string>, waiting: false }));
    setItemIcons((was) => {
      const next = { ...was };
      for (const id of fresh) if (found[id] || !waiting) next[id] = found[id] ?? "";
      return next;
    });
  }

  function needItems(ids: string[]) {
    void loadItemNames(server, ids);
    void loadItemIcons(server, ids);
  }
  const [rankTurn, setRankTurn] = useState(0);
  const [savedView, setSavedView] = useState<PlayerSnapshot | null>(null);
  function showSaved(snapshot: PlayerSnapshot | null) {
    setSavedView(snapshot);
    if (snapshot) loadSnapshotArt(snapshot);
  }

  if (!loaded)
    return (
      <div className="tool-loading">
        <div className="skeleton-row" />
      </div>
    );
  return (
        <div className="tool-content player-page">
          <div className="page-body">
          {itemMenu && (
            <ContextMenu
              x={itemMenu.x}
              y={itemMenu.y}
              onClose={() => setItemMenu(null)}
              items={[
                { label: tr("Give more"), icon: "plus", onSelect: () => setGiving({ player: itemMenu.player, item: itemMenu.item.id }) },
                ...(itemMenu.item.count > 1 ? [{ label: tr("Take some…"), icon: "minus", onSelect: () => void takeItem(itemMenu.player, itemMenu.item, itemMenu.ender, false) }] : []),
                { label: tr("Take back"), icon: "trash", danger: true, onSelect: () => void takeItem(itemMenu.player, itemMenu.item, itemMenu.ender, true) },
              ]}
            />
          )}
          {giving && (
            <GiveDialog
              server={server}
              player={giving.player}
              start={giving.item}
              onClose={() => setGiving(null)}
              onGive={async (id, count) => {
                if (await runOnServer(giveLine(server, giving.player, id, count), tr("Asked the server to give {0} ×{1} to {2}.", [itemNames[id] ?? id.replace("minecraft:", ""), count, giving.player]))) setGiving(null);
              }}
            />
          )}
          {playerInfo && (() => {
            const who = playerInfo.player;
            const info = playerInfo.info;
            const snap = playerSnapshot && playerSnapshot.uuid === who.uuid ? playerSnapshot : null;
            const here = (live?.players ?? []).some((one) => one.name === who.name);
            const recent = playerActivity.find((one) => one.name === who.name);
            const lastSeen = here ? 0 : Math.max(info?.lastSavedAt ?? 0, snap?.modifiedAt ?? 0);
            const plugins = (info?.files ?? []).filter((one) => !["data", "stats", "advancements"].includes(one.kind));
            const worldFiles = (info?.files ?? []).filter((one) => ["data", "stats", "advancements"].includes(one.kind));
            const tabs = [
              { value: "status", label: tr("Status") },
              { value: "data", label: tr("Inventory") },
              { value: "stats", label: tr("Statistics") },
              { value: "advancements", label: tr("Advancements") },
              { value: "sessions", label: tr("History") },
              { value: "conduct", label: tr("Bans and notes") },
              { value: "files", label: tr("Files") },
            ] as const;
            const fileRow = (one: PlayerDataFile) => (
              <ListRow
                key={one.path}
                leading={<span className="player-file-kind">{playerFileKind(one.kind)}</span>}
                title={<code title={one.path}>{one.path}</code>}
                subtitle={<>{fileSize(one.size)}{one.modifiedAt ? ` · ${relativeTime(one.modifiedAt)}` : ""}</>}
                actions={!server.panelHost && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={tr("Open {0}", [one.path])}
                    data-tip={tr("Open in Files")}
                    onClick={() => {
                      closePlayerInfo();
                      onOpenFile?.(one.path);
                    }}
                  >
                    <Icon name="arrow" />
                  </button>
                )}
              />
            );
            return (
            <div
              className="modal-backdrop roomy"
              onClick={closePlayerInfo}
            >
            <div
              className="add-modal player-detail"
              role="dialog"
              aria-modal="true"
              aria-label={tr("{0} info", [who.name])}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="player-detail-head">
                {heads[who.uuid] && (
                  <img
                    className="player-head large"
                    src={heads[who.uuid]}
                    alt=""
                  />
                )}
                <div>
                  <strong>{who.name}</strong>
                  <small>
                    {here ? tr("Online now") : lastSeen ? tr("Last seen {0}", [relativeTime(lastSeen)]) : tr("Offline")}
                    {snap?.live && <> · {tr("Refreshes every 5 seconds")}</>}
                  </small>
                </div>
                <DropdownMenu
                  trigger={
                    <button className="icon-button" aria-label={tr("{0} menu", [who.name])}>
                      <Icon name="dots" />
                    </button>
                  }
                  items={[
                    { label: tr("Refresh"), icon: "refresh", onSelect: () => void openPlayerInfo(who, true) },
                    {
                      label: tr("Copy UUID"),
                      icon: "copy",
                      onSelect: () => {
                        void copyText(who.uuid);
                        onNotice(tr("UUID copied."));
                      },
                    },
                    ...(server.panelHost ? [] : [{ label: tr("Delete player data"), icon: "trash", danger: true, onSelect: () => void deletePlayerData(who, info) }]),
                  ]}
                />
                <button
                  className="close in-flow"
                  data-tip={tr("Close")}
                  aria-label={tr("Close")}
                  onClick={closePlayerInfo}
                >
                  <Icon name="close" />
                </button>
              </div>
              <SegmentedControl value={infoTab} onChange={(next) => {
                setInfoTab(next as typeof infoTab);
                setSavedView(null);
              }} options={tabs.filter((one) => !onWeb || one.value === "status" || one.value === "data" || one.value === "conduct").map((one) => ({ value: one.value, label: one.label }))} />
              <div className="player-detail-body">
              {playerInfo.failed && <p className="modal-error">{playerInfo.failed}</p>}
              {infoTab === "status" && (
                <>
                  <div className="player-flags">
                    <span className={`player-flag${here ? " on" : ""}`}>{here ? tr("Online now") : tr("Offline")}</span>
                    {who.operator && <span className="player-flag on">OP</span>}
                    {who.whitelisted && <span className="player-flag on">{tr("Whitelist")}</span>}
                    {who.banned && <span className="player-flag danger">{tr("Banned")}</span>}
                    <button
                      type="button"
                      className="player-uuid"
                      data-tip={tr("Click to copy")}
                      onClick={() => {
                        void copyText(who.uuid);
                        onNotice(tr("UUID copied."));
                      }}
                    >
                      {who.uuid}
                    </button>
                  </div>
                  {snap && (
                    <div className="player-vitals">
                      {([
                        ["heart", tr("Health"), (snap.health ?? 0) / Math.max(20, snap.health ?? 0), String(Math.round((snap.health ?? 0) * 10) / 10)],
                        ["utensils", tr("Hunger"), snap.food / 20, String(snap.food)],
                        ["sparkles", tr("XP level"), snap.experienceProgress ?? 0, String(snap.experienceLevel)],
                      ] as const).map(([icon, label, part, value]) => (
                        <div className="player-vital" key={icon}>
                          <div>
                            <Icon name={icon} />
                            <span>{label}</span>
                            <b>{value}</b>
                          </div>
                          <Meter part={part} />
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="monitor-grid">
                    {snap && (
                      <>
                        <div className="player-world">
                          <span>{tr("World")}</span>
                          <strong className="text-value" data-tip={snap.dimension || undefined}>{snap.dimension || "—"}</strong>
                        </div>
                        <div>
                          <span>{tr("Coordinates")}</span>
                          <strong className="text-value">{snap.position.map((value) => Math.round(value ?? 0)).join(", ")}</strong>
                        </div>
                        <div>
                          <span>{tr("Game mode")}</span>
                          <strong className="text-value">{snap.gameMode}</strong>
                        </div>
                      </>
                    )}
                    <div>
                      <span>{tr("Last saved")}</span>
                      <strong className="text-value">{info?.lastSavedAt ? relativeTime(info.lastSavedAt) : "—"}</strong>
                    </div>
                    <div>
                      <span>{tr("Joins in today's log")}</span>
                      <strong className="text-value">{recent?.sessions ?? info?.sessions.filter((one) => one.joined).length ?? 0}</strong>
                    </div>
                    <div>
                      <span>{tr("Chat messages today")}</span>
                      <strong className="text-value">{info?.chats ?? "—"}</strong>
                    </div>
                    <div>
                      <span>{tr("Commands today")}</span>
                      <strong className="text-value">{info?.commands ?? "—"}</strong>
                    </div>
                  </div>
                  {!snap && info && <p className="muted player-note">{tr("No saved data. The server creates the file after a player joins and leaves once.")}</p>}
                </>
              )}
              {infoTab === "data" && !snap && <p className="muted player-note">{tr("No saved data. The server creates the file after a player joins and leaves once.")}</p>}
              {infoTab === "data" && snap && playerSnapshot && (() => {
                const view = savedView && savedView.uuid === who.uuid ? savedView : playerSnapshot;
                const shown = [...view.inventory, ...view.enderItems];
                const editable = isOff(server.status) && !server.panelHost && !playerSnapshot.live && view === playerSnapshot;
                const takes = server.status === "running" && here && !!playerSnapshot.live && view === playerSnapshot;
                const bagSlots = new Map(view.inventory.map((one) => [one.slot, one]));
                const enderSlots = new Map(view.enderItems.map((one) => [one.slot, one]));
                const row = (from: number, count: number) =>
                  Array.from({ length: count }, (_, at) => from + at);
                const slot = (at: number, mark?: string, ender = false) => {
                  const item = (ender ? enderSlots : bagSlots).get(at);
                  if (!item) {
                    return (
                      <div className="inv-slot empty" key={at}>
                        {mark && <span className="inv-mark">{mark}</span>}
                      </div>
                    );
                  }
                  const name =
                    itemNames[item.id] ?? item.id.replace("minecraft:", "");
                  const icon = itemIcons[item.id];
                  const lines = [
                    `${item.name || name}${item.count > 1 ? ` ×${item.count}` : ""}`,
                    ...(item.name ? [`(${name})`] : []),
                    ...item.enchantments.map((one) =>
                      [enchantNames[one.id] ?? one.id.replace("minecraft:", ""), enchantLevel(one.id, one.level)]
                        .filter(Boolean)
                        .join(" "),
                    ),
                  ];
                  const most = item.maxDamage || maxDurability(item.id);
                  if (editable) lines.push(tr("Click to change the count"));
                  if (takes) lines.push(tr("Click to take it back or give more"));
                  if (item.damage > 0) {
                    lines.push(
                      most
                        ? tr("Durability: {0} / {1}", [Math.max(most - item.damage, 0), most])
                        : tr("Damage: {0}", [item.damage]),
                    );
                  }
                  return (
                    <div
                      className={`inv-slot${item.enchantments.length ? " enchanted" : ""}${editable || takes ? " editable" : ""}`}
                      key={at}
                      onClick={editable ? () => void editSavedItem(item, ender) : takes ? (event) => setItemMenu({ x: event.clientX, y: event.clientY, player: who.name, item, ender }) : undefined}
                      data-tip={lines.join("\n")}
                    >
                      {icon ? (
                        <img src={icon} alt="" />
                      ) : (
                        <span className="inv-unknown">?</span>
                      )}
                      {item.count > 1 && <b>{item.count}</b>}
                      {most > 0 && item.damage > 0 && (() => {
                        const left = Math.max(0, most - item.damage) / most;
                        return <i className={`inv-dura ${left > 0.5 ? "ok" : left > 0.2 ? "warn" : "danger"}`} style={{ "--left": left } as CSSProperties} aria-hidden />;
                      })()}
                    </div>
                  );
                };
                const unknown = shown
                  .filter((one) => !itemIcons[one.id])
                  .map(
                    (one) => itemNames[one.id] ?? one.id.replace("minecraft:", ""),
                  );
                return (
                  <>
                  {!server.panelHost && !onWeb && (
                    <PlayerSaves
                      key={who.uuid}
                      serverId={server.id}
                      uuid={who.uuid}
                      name={who.name}
                      stopped={isOff(server.status)}
                      shown={view === playerSnapshot ? null : view}
                      onShow={showSaved}
                      onRestored={() => loadPlayerSnapshot(who)}
                    />
                  )}
                  {server.status === "running" && here && (
                    <div className="inv-tools">
                      <Button icon="plus" onClick={() => setGiving({ player: who.name, item: "" })}>{tr("Give item")}</Button>
                    </div>
                  )}
                  <div className="inv-pair">
                  <div className="inv-screen">
                    <span className="inv-title">{tr("Inventory")}</span>
                    <div className="inv-gear">
                      <div className="inv-row four">
                        {[
                          [103, tr("Head")],
                          [102, tr("Chest")],
                          [101, tr("Legs")],
                          [100, tr("Feet")],
                        ].map(([at, mark]) => slot(at as number, mark as string))}
                      </div>
                      <div className="inv-row one">{slot(-106, tr("Offhand"))}</div>
                    </div>
                    <div className="inv-bag">
                      {row(9, 27).map((at) => slot(at))}
                    </div>
                    <div className="inv-hotbar">
                      {row(0, 9).map((at) => slot(at))}
                    </div>
                  </div>
                  <div className="inv-screen">
                    <span className="inv-title">{tr("Ender chest")}</span>
                    <div className="inv-bag">
                      {row(0, 27).map((at) => slot(at, undefined, true))}
                    </div>
                  </div>
                  </div>
                  {unknown.length > 0 && (
                    <p className="inv-unknown-list">
                      <b>?</b> {[...new Set(unknown)].join(" · ")}
                    </p>
                  )}
                  </>
                );
              })()}
              {infoTab === "stats" && (info ? <PlayerStats info={info} names={itemNames} icons={itemIcons} need={needItems} /> : <p className="muted player-note">{tr("Loading…")}</p>)}
              {infoTab === "advancements" && (info ? <PlayerAdvancements
                key={who.uuid}
                serverId={server.id}
                name={who.name}
                mode={server.status === "running" && (live ? here : inSession(info)) ? "online" : isOff(server.status) && !server.panelHost && info.advancements ? "saved" : "blocked"}
                onChanged={(ids, grant) => advancementsChanged(who, ids, grant, server.status === "running")}
                info={info} icons={itemIcons} need={(ids) => void loadItemIcons(server, ids)} /> : <p className="muted player-note">{tr("Loading…")}</p>)}
              {infoTab === "sessions" && (
                info ? (
                  info.history ? (
                    <PlayerHistoryView history={info.history} online={here} />
                  ) : info.sessions.length ? (
                    <List variant="box" density="compact" className="player-sessions">
                      {[...info.sessions].reverse().map((one, at) => (
                        <ListRow
                          key={at}
                          leading={<Icon name="clock" />}
                          title={
                            <>
                              <span>{one.joined || "?"}</span> <span className="muted">→</span> <span>{one.left || (here && at === 0 ? tr("Now") : "?")}</span>
                            </>
                          }
                        />
                      ))}
                    </List>
                  ) : (
                    <p className="muted player-note">{tr("No joins in today's log (latest.log).")}</p>
                  )
                ) : (
                  <p className="muted player-note">{tr("Loading…")}</p>
                )
              )}
              {infoTab === "conduct" && <PlayerMarks key={who.uuid || who.name} serverId={server.id} name={who.name} uuid={who.uuid} onError={onError} />}
              {infoTab === "files" && (
                info ? (
                  <>
                    <h4 className="player-files-title">{tr("World data")}</h4>
                    {worldFiles.length ? <List variant="box" className="player-files">{worldFiles.map(fileRow)}</List> : <p className="muted player-note">{tr("No files yet.")}</p>}
                    <h4 className="player-files-title">{tr("Plugin data")}</h4>
                    {plugins.length ? (
                      <List variant="box" className="player-files">{plugins.map(fileRow)}</List>
                    ) : (
                      <p className="muted player-note">{server.remoteHost ? tr("Plugin files are only looked up on this PC's servers.") : tr("No plugin keeps a file for this player.")}</p>
                    )}
                  </>
                ) : (
                  <p className="muted player-note">{tr("Loading…")}</p>
                )
              )}
              </div>
            </div>
            </div>
            );
          })()}
          {(() => {
            const onlineNames = new Set((live?.players ?? []).map((one) => one.name));
            const tabs = [
              ...(server.status === "running" ? [{ id: "online" as const, label: tr("Online"), count: players.filter((one) => onlineNames.has(one.name)).length }] : []),
              { id: "all" as const, label: tr("All"), count: players.length },
              { id: "whitelist" as const, label: tr("Whitelist"), count: players.filter((one) => one.whitelisted).length },
              { id: "operator" as const, label: tr("Admins (OP)"), count: players.filter((one) => one.operator).length },
              { id: "ban" as const, label: tr("Ban"), count: players.filter((one) => one.banned).length },
              { id: "reports" as const, label: tr("Reports"), count: null },
              ...(onWeb ? [] : [{ id: "ranks" as const, label: tr("Rankings"), count: null }]),
              ...(hasLuckPerms ? [{ id: "permissions" as const, label: tr("Permissions"), count: null }] : []),
            ];
            const needle = playerQuery.trim().toLowerCase();
            const picked =
              playerTab === "online"
                ? players.filter((one) => onlineNames.has(one.name))
                : playerTab === "whitelist"
                ? players.filter((one) => one.whitelisted)
                : playerTab === "operator"
                  ? players.filter((one) => one.operator)
                  : playerTab === "ban"
                    ? players.filter((one) => one.banned)
                    : players;
            const shown = needle ? picked.filter((one) => one.name.toLowerCase().includes(needle)) : picked;
            const emptyTitle =
              needle
                ? tr("No matching players.")
                : playerTab === "online"
                ? tr("No one is online.")
                : playerTab === "whitelist"
                ? tr("The whitelist is empty")
                : playerTab === "operator"
                  ? tr("No operators")
                  : playerTab === "ban"
                    ? tr("No banned players")
                    : tr("No player data yet");
            return (
              <>
              <div className="list-filters list-toolbar">
                {playerTab !== "permissions" && playerTab !== "reports" && <SearchField className="list-search" value={playerQuery} onChange={setPlayerQuery} placeholder={tr("Find a player")} />}
                <FilterTabs
                  value={playerTab}
                  onChange={setPlayerTab}
                  label={tr("Player lists")}
                  options={tabs.map((one) => ({ value: one.id, label: one.label }))}
                />
                <span className="live-spacer" />
                {(playerTab === "whitelist" || playerTab === "ban") && (
                  <button type="button" className="button ghost small" onClick={() => setSharing(playerTab)}>
                    <Icon name="link" />
                    {tr("Share with other servers")}
                  </button>
                )}
                <button type="button" className="button ghost small" onClick={() => {
                  setRankTurn((now) => now + 1);
                  void reload();
                }}>
                  <Icon name="refresh" />
                  {tr("Refresh")}
                </button>
                <button type="button" className="button secondary wb-pill" aria-expanded={playerAdding} onClick={() => setPlayerAdding((now) => !now)}>
                  <Icon name={playerAdding ? "close" : "plus"} />
                  {playerAdding ? tr("Cancel") : tr("Add player")}
                </button>
              </div>
              {sharing && <SharedListDialog serverId={server.id} kind={sharing} onClose={() => setSharing(null)} onError={onError} onNotice={onNotice} />}
              {playerAdding && (
                <form
                  className="player-add-card"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (playerName.trim()) void addPlayerHere();
                  }}
                >
                  <div className="player-add-row">
                    <input
                      autoFocus
                      value={playerName}
                      onChange={(event) => setPlayerName(event.target.value)}
                      placeholder={tr("Player name")}
                      aria-label={tr("Player name")}
                      spellCheck={false}
                    />
                    <FilterTabs
                      value={playerAddKind}
                      onChange={setPlayerAddKind}
                      label={tr("Add to")}
                      options={[
                        { value: "whitelist", label: tr("Whitelist") },
                        { value: "operator", label: tr("Admins (OP)") },
                        { value: "ban", label: tr("Ban") },
                      ]}
                    />
                    <button type="submit" className={`button wb-pill ${playerAddKind === "ban" ? "danger" : "primary"}`} disabled={!playerName.trim()} data-tip={(!playerName.trim()) ? tr("Fill this in first.") : undefined}>
                      {playerAddKind === "ban" ? tr("Ban") : tr("Add")}
                    </button>
                  </div>
                  {server.status === "running" && (
                    <small className="muted">{tr("The server is running, so changes apply through a console command. Only the name is needed.")}</small>
                  )}
                </form>
              )}
              {banning && (
                <BanDialog
                  name={banning.name}
                  onClose={() => setBanning(null)}
                  onBan={(choice) => {
                    setBanning(null);
                    void banning.ban(choice);
                  }}
                />
              )}
              {playerTab === "reports" ? (
                <ConductPage key={`${server.id}:${rankTurn}`} serverId={server.id} onPlayer={openNamed} onError={onError} />
              ) : playerTab === "permissions" ? (
                <PlayerPermissions
                  key={server.id}
                  serverId={server.id}
                  running={server.status === "running"}
                  online={(live?.players ?? []).map((one) => one.name)}
                  run={async (line) => {
                    if (useRcon) await commands.sendRconCommand(server.id, line);
                    else await commands.sendConsoleCommand(server.id, line);
                  }}
                  confirm={confirm}
                  askText={askText}
                  askChoice={askChoice}
                  onError={onError}
                  onNotice={onNotice}
                />
              ) : playerTab === "ranks" ? (
                <PlayerRanks
                  serverId={server.id}
                  players={players}
                  heads={heads}
                  query={playerQuery}
                  turn={rankTurn}
                  onOpen={(uuid) => {
                    const player = players.find((one) => one.uuid.toLowerCase() === uuid);
                    if (player) void openPlayerInfo(player);
                  }}
                  onNeedHeads={(uuids) =>
                    void commands.getPlayerHeads(uuids).then(
                      (found) => setHeads((current) => ({ ...current, ...found })),
                      () => undefined,
                    )
                  }
                />
              ) : shown.length ? (
                <List className="players-list" label={tr("Players")}>
                  {shown.map((player) => {
                    const here = (live?.players ?? []).some((one) => one.name === player.name);
                    return (
                      <ListRow
                        className={here ? "here" : undefined}
                        key={player.uuid}
                        data-player-uuid={player.uuid}
                        data-player-name={player.name}
                        onClick={() => void openPlayerInfo(player)}
                        leading={
                          <span
                            className={`player-face ${here ? "on" : "off"}`}
                            data-tip={here ? tr("Online now") : tr("Offline")}
                          >
                            {heads[player.uuid] ? (
                              <img className="player-head" src={heads[player.uuid]} alt="" />
                            ) : (
                              <span className="player-head empty" />
                            )}
                            <i />
                          </span>
                        }
                        title={player.name}
                        subtitle={here ? tr("Online now") : awayText(times[player.uuid.toLowerCase()])}
                        meta={
                          <span className="player-roles">
                            {player.banned && <Badge tone="danger">{tr("Banned")}</Badge>}
                            {player.operator && <Badge>OP</Badge>}
                            {player.whitelisted && <Badge tone="subtle">{tr("Whitelist")}</Badge>}
                          </span>
                        }
                        actions={
                        <>
                        <span className="player-quick">
                          <button
                            type="button"
                            className={`player-quick-button ${player.whitelisted ? "on" : ""}`}
                            aria-pressed={player.whitelisted}
                            aria-label={player.whitelisted ? tr("Remove from whitelist") : tr("Add to whitelist")}
                            onClick={() => void updatePlayer(player, "whitelist")}
                            data-tip={player.whitelisted ? tr("Remove from whitelist") : tr("Add to whitelist")}
                          >
                            <Icon name="list" />
                          </button>
                          <button
                            type="button"
                            className={`player-quick-button ${player.operator ? "on" : ""}`}
                            aria-pressed={player.operator}
                            aria-label={player.operator ? tr("Remove operator") : tr("Make operator")}
                            onClick={() => void updatePlayer(player, "operator")}
                            data-tip={player.operator ? tr("Remove operator") : tr("Make operator")}
                          >
                            <Icon name="shield" />
                          </button>
                          {server.status === "running" && here && (
                            <button
                              type="button"
                              className="player-quick-button"
                              aria-label={tr("Kick from server")}
                              onClick={() => void applyPlayerAccess(player.name, player.uuid, "kick")}
                              data-tip={tr("Kick from server")}
                            >
                              <Icon name="exit" />
                            </button>
                          )}
                          <button
                            type="button"
                            className={`player-quick-button danger ${player.banned ? "on" : ""}`}
                            aria-pressed={player.banned}
                            aria-label={player.banned ? tr("Unban") : tr("Ban from server")}
                            onClick={() => void banPlayer(player)}
                            data-tip={player.banned ? tr("Unban") : tr("Ban from server")}
                          >
                            <Icon name="ban" />
                          </button>
                        </span>
                        <DropdownMenu
                          trigger={
                            <button className="icon-button" aria-label={tr("{0} menu", [player.name])}>
                              <Icon name="dots" />
                            </button>
                          }
                          items={[
                            {
                              label: tr("Copy UUID"),
                              icon: "copy",
                              onSelect: () => {
                                void copyText(player.uuid);
                                onNotice(tr("UUID copied."));
                              },
                            },
                            { label: tr("Refresh"), icon: "refresh", onSelect: () => void refreshPlayer(player) },
                            ...(server.panelHost ? [] : [{
                              label: tr("Delete player data"),
                              icon: "trash",
                              danger: true,
                              onSelect: () => {
                                const uuid = player.uuid;
                                void commands.playerInfo(server.id, uuid, player.name).then(
                                  (info) => void deletePlayerData(player, info),
                                  (cause) => onError(String(cause)),
                                );
                              },
                            }]),
                          ]}
                        />
                        </>
                        }
                      />
                    );
                  })}
                </List>
              ) : (
                <EmptyState
                  icon="list"
                  title={emptyTitle}
                  hint={
                    playerTab === "all"
                      ? tr("Players appear here when they join. You can also add them in advance with Add player.")
                      : tr("Use Add player to put someone on this list.")
                  }
                />
              )}
              </>
            );
          })()}
          </div>
        </div>
  );
}

export function PlayersPane({ server }: { server: PlayersServer }) {
  const [tab, setTab] = useState<PlayerTab>("all");
  return <PlayersPage server={server} tab={tab} onTab={setTab} />;
}
