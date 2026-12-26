import { lazy, Suspense, type ComponentType } from "react";

const loads: (() => Promise<unknown>)[] = [];

function later<P extends object>(load: () => Promise<ComponentType<P>>) {
  loads.push(load);
  const Page = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>;
  return function Later(props: P) {
    return (
      <Suspense fallback={null}>
        <Page {...props} />
      </Suspense>
    );
  };
}

export const StudioPage = later(() => import("../components/studio/StudioPage").then((module) => module.StudioPage));
export const DatabasesPage = later(() => import("../components/databases/DatabasesPage").then((module) => module.DatabasesPage));
export const GitPage = later(() => import("../components/servers/GitPage").then((module) => module.GitPage));
export const RewindPage = later(() => import("../components/servers/RewindPage").then((module) => module.RewindPage));
export const MemoPage = later(() => import("../components/servers/MemoPage").then((module) => module.MemoPage));
export const WorldsPage = later(() => import("../components/servers/WorldsPage").then((module) => module.WorldsPage));
export const PlayersPage = later(() => import("../components/servers/PlayersPage").then((module) => module.PlayersPage));
export const PlayersPane = later(() => import("../components/servers/PlayersPage").then((module) => module.PlayersPane));
export const ShellTab = later(() => import("../components/servers/ShellTab").then((module) => module.ShellTab));
export const NbtEditor = later(() => import("../components/files/NbtEditor").then((module) => module.NbtEditor));
export const TrashBrowser = later(() => import("../components/files/TrashBrowser").then((module) => module.TrashBrowser));
export const TeamStorage = later(() => import("../components/team/TeamStorage").then((module) => module.TeamStorage));
export const MonolinkTeams = later(() => import("../components/team/MonolinkTeams").then((module) => module.MonolinkTeams));
export const AccountSettings = later(() => import("../components/team/MonolinkTeams").then((module) => module.AccountSettings));
export const StaffSettings = later(() => import("../components/staff/StaffSettings").then((module) => module.StaffSettings));
export const TasksPage = later(() => import("../components/panels/TasksPage").then((module) => module.TasksPage));

export function loadPagesWhenIdle() {
  let next = 0;
  const step = () => {
    const load = loads[next++];
    if (!load) return;
    void load().then(
      () => requestIdleCallback(step),
      () => undefined,
    );
  };
  const timer = window.setTimeout(() => requestIdleCallback(step), 1500);
  return () => {
    window.clearTimeout(timer);
    next = loads.length;
  };
}
