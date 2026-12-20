import { tr } from "./i18n";

export type TroubleKind =
  | "port"
  | "eula"
  | "java-old"
  | "java-new"
  | "java-flag"
  | "heap"
  | "memory"
  | "jar"
  | "lock"
  | "client-mod"
  | "mod-needs"
  | "mixin"
  | "world-newer"
  | "disk-full"
  | "denied"
  | "watchdog"
  | "plugin-needs"
  | "plugin-load";

export type Trouble = { kind: TroubleKind; detail: string; more: string };
export type TroublePlace = "port" | "startup" | "addons" | "files" | "backups" | "monitor";

const RECENT = 600;
const READY = /Done \([^)]*s\)!|started server;/i;
const CHATTER = /^(?:\[[^\]]*\](?:\s*\[[^\]]*\])*:?\s*)?(?:\[Not Secure\]\s*)?<[^>]{1,40}>/;

type Rule = { kind: TroubleKind; test: RegExp; detail?: (found: RegExpMatchArray) => [string, string?] };

const javaOf = (classVersion: string) => String(Number(classVersion) - 44);

const FATAL: Rule[] = [
  { kind: "port", test: /FAILED TO BIND TO PORT|Perhaps a server is already running on that port|Can't bind to \S+:\d+/i },
  { kind: "eula", test: /You need to agree to the EULA/i },
  { kind: "java-new", test: /Unsupported Java detected.*Only up to Java (\d+)/i, detail: (found) => [found[1]] },
  { kind: "java-old", test: /UnsupportedClassVersionError.*class file version (\d+)/i, detail: (found) => [javaOf(found[1])] },
  { kind: "java-old", test: /(?:requires (?:running the server with )?Java|minimum Java version (?:is|of)) (\d+)/i, detail: (found) => [found[1]] },
  { kind: "heap", test: /Could not reserve enough space|insufficient memory for the Java Runtime|Initial heap size set to a larger value|Invalid maximum heap size|Too small maximum heap/i },
  { kind: "java-flag", test: /Unrecognized (?:VM )?option:?\s*'?([^'\s]+)'?/i, detail: (found) => [found[1]] },
  { kind: "memory", test: /OutOfMemoryError/ },
  { kind: "jar", test: /Unable to access jarfile\s*(.*)|Invalid or corrupt jarfile\s*(.*)/i, detail: (found) => [(found[1] || found[2] || "").trim()] },
  { kind: "lock", test: /session\.lock|already locked \(possibly by other Minecraft instance/i },
  { kind: "client-mod", test: /for invalid dist DEDICATED_SERVER|in environment type SERVER/i },
  { kind: "mod-needs", test: /Mod (?:'([^']+)'|ID: '([^']+)').*?(?:requires|Requested by)/i, detail: (found) => [found[1] || found[2] || ""] },
  { kind: "mod-needs", test: /Some of your mods are incompatible|Incompatible mods found|Missing or unsupported mandatory dependencies/i },
  { kind: "mixin", test: /Mixin apply for mod (\S+) failed|Mixin apply failed.*from mod ([\w-]+)/i, detail: (found) => [found[1] || found[2]] },
  { kind: "world-newer", test: /saved with newer version of minecraft|world was (?:saved|created) (?:with|by|in) a newer/i },
  { kind: "disk-full", test: /No space left on device|There is not enough space on the disk/i },
  { kind: "watchdog", test: /The server has stopped responding!|A single server tick took/i },
  { kind: "denied", test: /AccessDeniedException:?\s*(.*)/, detail: (found) => [found[1].trim()] },
  { kind: "port", test: /Address already in use|Only one usage of each socket address/i },
];

const NEEDS = /(?:Unknown|Unknown\/missing) dependency plugins?:? \[([^\]]+)\]|UnknownDependencyException:?\s*(?:Unknown\/missing dependency plugins: )?\[?([\w, -]+)\]?/i;
const NO_LOAD = /Could not load (?:plugin )?'([^']+\.jar)'/i;
const NO_ENABLE = /Error occurred while enabling (\S+)/i;

export function lastRun(lines: readonly string[]): string[] {
  const recent = lines.slice(-RECENT).filter((line) => !CHATTER.test(line));
  const ready = recent.map((line) => READY.test(line)).lastIndexOf(true);
  return recent.slice(ready + 1);
}

export function findTrouble(lines: readonly string[]): Trouble | null {
  const run = lastRun(lines);
  for (const rule of FATAL) {
    for (const line of run) {
      const found = line.match(rule.test);
      if (!found) continue;
      const [detail = "", more = ""] = rule.detail?.(found) ?? [];
      return { kind: rule.kind, detail, more };
    }
  }
  return null;
}

export function findPluginTroubles(lines: readonly string[]): Trouble[] {
  const out = new Map<string, Trouble>();
  const recent = lines.filter((line) => !CHATTER.test(line));
  recent.forEach((line, at) => {
    const load = line.match(NO_LOAD);
    if (load) {
      const name = load[1].split(/[\\/]/).pop() ?? load[1];
      const near = recent.slice(at, at + 3).map((one) => one.match(NEEDS)).find(Boolean);
      const needs = (near?.[1] ?? near?.[2] ?? "").trim();
      out.set(name, { kind: needs ? "plugin-needs" : "plugin-load", detail: name, more: needs });
      return;
    }
    const enable = line.match(NO_ENABLE);
    if (enable && !out.has(enable[1])) out.set(enable[1], { kind: "plugin-load", detail: enable[1], more: "" });
  });
  return [...out.values()];
}

export function explainTrouble({ kind, detail, more }: Trouble, port?: number): { title: string; fix: string; place?: TroublePlace } {
  switch (kind) {
    case "port":
      return {
        title: port ? tr("Port conflict: port {0} is already in use", [String(port)]) : tr("Port conflict"),
        fix: tr("Another server or program is using the same port. Stop it, or change the connection port in server settings."),
        place: "port",
      };
    case "eula":
      return { title: tr("The Minecraft EULA isn't accepted"), fix: tr("Open eula.txt in the server folder and change eula=false to eula=true."), place: "files" };
    case "java-old":
      return { title: tr("This server needs a newer Java"), fix: tr("It needs Java {0} or newer. Pick or install it in startup settings.", [detail]), place: "startup" };
    case "java-new":
      return { title: tr("Java is too new for this version"), fix: tr("This server works up to Java {0}. Pick an older Java in startup settings.", [detail]), place: "startup" };
    case "java-flag":
      return { title: tr("Java doesn't know a startup option"), fix: tr("Remove {0} from the Java options in startup settings.", [detail]), place: "startup" };
    case "heap":
      return { title: tr("Java couldn't get the memory it asked for"), fix: tr("The memory limit is higher than this computer can give. Lower it in startup settings."), place: "startup" };
    case "memory":
      return { title: tr("The server ran out of memory"), fix: tr("Raise the memory limit in startup settings, or lower the view distance and remove heavy add-ons."), place: "startup" };
    case "jar":
      return { title: tr("The server file is missing or broken"), fix: tr("Check that the server jar is in the folder, or download the version again in startup settings."), place: "startup" };
    case "lock":
      return { title: tr("The world is already open"), fix: tr("The same world is open in another server process. Close that process, then start again.") };
    case "client-mod":
      return { title: tr("A client-only mod is installed"), fix: tr("Mods for shaders, minimaps or menus don't run on a server. Turn off the mod you added last."), place: "addons" };
    case "mod-needs":
      return {
        title: detail ? tr("{0} is missing something it needs", [detail]) : tr("Some mods don't fit together"),
        fix: tr("Install the missing mod or match its version. The console lists which mod and version it needs."),
        place: "addons",
      };
    case "mixin":
      return { title: tr("The mod {0} doesn't work here", [detail]), fix: tr("It may not match this Minecraft version, or it clashes with another mod. Update it or turn it off."), place: "addons" };
    case "world-newer":
      return { title: tr("The world is from a newer Minecraft version"), fix: tr("An older version can't open it. Go back to the newer version, or restore a backup made before the change."), place: "backups" };
    case "disk-full":
      return { title: tr("The disk is full"), fix: tr("Free up space, for example by deleting old backups, then start again."), place: "backups" };
    case "watchdog":
      return { title: tr("The server froze and was shut down"), fix: tr("One tick took too long. Check which add-on or chunk caused it in the report, or lower the view distance."), place: "monitor" };
    case "denied":
      return { title: tr("A file couldn't be opened"), fix: detail ? tr("Another program may be using it, or there's no permission: {0}", [detail]) : tr("Another program may be using it, or there's no permission."), place: "files" };
    case "plugin-needs":
      return { title: tr("{0} didn't load", [detail]), fix: tr("It needs {0}. Install that first, then restart the server.", [more]), place: "addons" };
    case "plugin-load":
      return { title: tr("{0} didn't load", [detail]), fix: tr("It may not match this server's version. Update it or turn it off."), place: "addons" };
  }
}

export function placeLabel(place: TroublePlace): string {
  switch (place) {
    case "port":
      return tr("Change port");
    case "startup":
      return tr("Open startup settings");
    case "addons":
      return tr("Open mods & plugins");
    case "files":
      return tr("Open files");
    case "backups":
      return tr("Open backups");
    case "monitor":
      return tr("Open resources");
  }
}
