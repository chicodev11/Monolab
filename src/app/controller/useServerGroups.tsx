import type { Dispatch, SetStateAction } from "react";
import { atPlace } from "../../lib/listSummary";
import { useState, useEffect, useMemo } from "react";
import { commands } from "../../lib/ipc";
import { onMonolink } from "../../lib/bridge";
import { type ContextItem } from "../../components/ui/ContextMenu";
import { tr, trBack } from "../../lib/i18n";
import { isOff } from "../../lib/format";
import { Finding, Instance, NO_GROUP } from "../shared";

type ServerGroupsNeeds = {
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  filter: string;
  homeView: "client" | "servers" | "agent";
  instances: Instance[];
  page: "home" | "instance";
  place: string;
  setError: Dispatch<SetStateAction<string | null>>;
};

export function useServerGroups({ askText, call, confirmAction, filter, homeView, instances, page, place, setError }: ServerGroupsNeeds) {
  const [shownGroup, setShownGroup] = useState(() => {
    if (onMonolink) return "";
    try {
      return localStorage.getItem("monolab-group-filter") ?? "";
    } catch {
      return "";
    }
  });
  const serverGroups = useMemo(
    () => [...new Set(instances.map((one) => one.group).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [instances],
  );
  const groupShown = shownGroup && (shownGroup === NO_GROUP || serverGroups.includes(shownGroup)) ? shownGroup : "";
  const list = useMemo(
    () =>
      instances.filter(
        (item) =>
          item.name.toLowerCase().includes(filter.toLowerCase()) &&
          (!groupShown || (groupShown === NO_GROUP ? !item.group : item.group === groupShown)) &&
          (onMonolink ||
          atPlace(item, place)),
      ),
    [instances, filter, place, groupShown],
  );
  function showGroup(next: string) {
    setShownGroup(next);
    if (onMonolink) return;
    try {
      localStorage.setItem("monolab-group-filter", next);
    } catch {
    }
  }
  async function moveToGroup(instance: Instance, group: string) {
    await call(
      () => commands.setServerGroup(instance.id, group),
      group ? tr("Moved {0} to {1}.", [instance.name, group]) : tr("Took {0} out of its group.", [instance.name]),
    );
  }
  async function moveToNewGroup(instance: Instance) {
    const named = (await askText(tr("New group"), tr("Group name"), "", tr("Create")))?.trim();
    if (named) await moveToGroup(instance, named);
  }
  const [pickingServers, setPickingServers] = useState(false);
  const [pickedServerIds, setPickedServerIds] = useState<string[]>([]);
  const pickedServers = instances.filter((one) => pickedServerIds.includes(one.id));
  function pickServer(id: string) {
    setPickingServers(true);
    setPickedServerIds((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
  }
  function pickServers(ids: string[]) {
    setPickingServers(true);
    setPickedServerIds(ids);
  }
  function dropServerPicks() {
    setPickingServers(false);
    setPickedServerIds([]);
  }
  useEffect(() => {
    setPickingServers(false);
    setPickedServerIds([]);
  }, [page, place, homeView]);
  async function movePickedToGroup(group: string | null) {
    const named = group ?? (await askText(tr("New group"), tr("Group name"), "", tr("Create")))?.trim();
    if (named === undefined || (group === null && !named)) return;
    const members = pickedServers;
    const ok = await call(
      async () => {
        for (const one of members) await commands.setServerGroup(one.id, named);
      },
      named
        ? tr("Moved {0, plural, one {# server} other {# servers}} to {1}.", [members.length, named])
        : tr("Took {0, plural, one {# server} other {# servers}} out of their groups.", [members.length]),
    );
    if (ok) dropServerPicks();
  }
  function pickedGroupItems() {
    return [
      ...serverGroups.map((one) => ({ label: one, icon: "layers", onSelect: () => void movePickedToGroup(one) })),
      { label: tr("New group…"), icon: "plus", onSelect: () => void movePickedToGroup(null) },
      ...(pickedServers.some((one) => one.group) ? [{ label: tr("Remove from group"), icon: "close", onSelect: () => void movePickedToGroup("") }] : []),
    ];
  }
  function groupItem(instance: Instance): ContextItem {
    return {
      label: tr("Group"),
      icon: "layers",
      sub: [
        ...serverGroups.map((one) => ({ label: one, icon: one === instance.group ? "check" : "layers", disabled: one === instance.group, onSelect: () => void moveToGroup(instance, one) })),
        "-",
        { label: tr("New group…"), icon: "plus", onSelect: () => void moveToNewGroup(instance) },
        ...(instance.group ? [{ label: tr("Remove from group"), icon: "close", onSelect: () => void moveToGroup(instance, "") }] : []),
      ],
    };
  }
  async function startGroup(members: Instance[]) {
    const waiting = members.filter((one) => isOff(one.status) && !one.checking && !one.missing && !one.unreachable);
    const skipped: string[] = [];
    await call(async () => {
      for (const one of waiting) {
        const found = await commands.precheckInstance(one.id).catch(() => [] as Finding[]);
        if (found.length) {
          skipped.push(`${one.name} (${trBack(found[0].title)})`);
          continue;
        }
        await commands.startInstance(one.id);
      }
    });
    if (skipped.length) setError(tr("{0} need a check before starting. Start them one by one.", [skipped.join(", ")]));
  }
  async function stopGroup(members: Instance[]) {
    const running = members.filter((one) => one.status === "running");
    if (!running.length) return;
    if (!(await confirmAction(
      tr("Stop {0, plural, one {# server} other {# servers}}?", [running.length]),
      tr("{0} will be stopped. Players on them are disconnected.", [running.map((one) => one.name).join(", ")]),
      tr("Stop"),
      true,
    ))) return;
    await call(async () => {
      for (const one of running) await commands.stopInstance(one.id);
    });
  }
  async function renameGroup(group: string) {
    const next = (await askText(tr("Rename group"), tr("Group name"), group, tr("Rename")))?.trim();
    if (next === undefined || next === group) return;
    if (await call(() => commands.renameServerGroup(group, next), next ? tr("Renamed the group to {0}.", [next]) : tr("Removed the group."))) showGroup(next);
  }
  return { dropServerPicks, groupItem, groupShown, list, pickedGroupItems, pickedServerIds, pickedServers, pickingServers, pickServer, pickServers, renameGroup, serverGroups, setShownGroup, showGroup, shownGroup, startGroup, stopGroup };
}
