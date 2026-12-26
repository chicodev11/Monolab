import type { LiveState } from "../shared";
import type { Instance, CommandBook } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { useRef, useCallback, useLayoutEffect } from "react";
import { wantsPlayerName, usageSlot, ghostSuffix } from "../../lib/console/console";
import { tr } from "../../lib/i18n";
import { consoleCommands, pumpkinCommands } from "../shared";

type ConsoleInputNeeds = {
  command: string;
  heldHints: { text: string; hint: string; }[] | null;
  hintAt: number;
  live: LiveState | null;
  selected: Instance | null;
  serverCommands: CommandBook;
  setCommand: Dispatch<SetStateAction<string>>;
  setHintAt: Dispatch<SetStateAction<number>>;
};

export function useConsoleInput({ command, heldHints, hintAt, live, selected, serverCommands, setCommand, setHintAt }: ConsoleInputNeeds) {
  const commandTyped = (() => {
    const typed = command.trimStart();
    return typed.startsWith("/") ? typed.slice(1) : typed;
  })();
  const putCommand = (text: string) => setCommand(text);
  const consoleHints = (() => {
    const typed = commandTyped;
    if (!typed) return [] as { text: string; hint: string }[];
    const nodes = serverCommands.nodes;
    const flat = serverCommands.flat;
    const describe = (name: string, extra?: string | null) =>
      consoleCommands().find((one) => one.name === name)?.hint ?? extra ?? "";
    const people = (prefix: string) =>
      (live?.players ?? [])
        .filter((who) => who.name.toLowerCase().startsWith(prefix))
        .map((who) => who.name);

    if (nodes.length) {
      const parts = typed.split(" ");
      const tail = (typed.endsWith(" ") ? "" : (parts.pop() ?? "")).toLowerCase();
      const done = parts.filter((one) => one.length > 0);
      const head = typed.slice(0, typed.length - tail.length);

      let at = 0;
      let lost = false;
      for (const word of done) {
        const node = nodes[at];
        if (!node) {
          lost = true;
          break;
        }
        const kids = node.children.length
          ? node.children
          : nodes[node.redirect ?? -1]
            ? nodes[node.redirect as number].children
            : [];
        const low = word.toLowerCase();
        const literal = kids.find(
          (kid) => nodes[kid]?.kind === "literal" && nodes[kid]?.name?.toLowerCase() === low,
        );
        const argument = kids.find((kid) => nodes[kid]?.kind === "argument");
        const next = literal ?? argument;
        if (next === undefined) {
          lost = true;
          break;
        }
        at = next;
      }
      if (lost) return [];

      const node = nodes[at];
      const kids = node?.children.length
        ? node.children
        : nodes[node?.redirect ?? -1]
          ? nodes[node!.redirect as number].children
          : [];
      const out: { text: string; hint: string }[] = [];
      for (const kid of kids) {
        const child = nodes[kid];
        if (!child) continue;
        if (child.kind === "literal") {
          const name = child.name ?? "";
          if (!name.toLowerCase().startsWith(tail)) continue;
          out.push({
            text: head + name,
            hint: at === 0 ? describe(name, child.from) : (child.from ?? ""),
          });
        } else if (wantsPlayerName(child.name)) {
          for (const who of people(tail)) {
            out.push({ text: head + who, hint: tr("Online") });
          }
        }
      }
      if (!out.length && !tail) {
        for (const kid of kids) {
          const child = nodes[kid];
          if (child?.kind === "argument") {
            return [{ text: "", hint: tr("Enter <{0}>", [child.name ?? tr("value")]) }];
          }
        }
      }
      return out.slice(0, 8);
    }

    const at = typed.lastIndexOf(" ");
    if (at < 0) {
      const low = typed.toLowerCase();
      const pool = flat.length
        ? flat.map((one) => ({ name: one.name, hint: describe(one.name, one.from ?? one.usage) }))
        : (selected?.core === "Pumpkin"
            ? [...consoleCommands(), ...pumpkinCommands()]
            : consoleCommands()
          ).map((one) => ({ name: one.name, hint: one.hint }));
      return pool
        .filter((one) => one.name.startsWith(low))
        .slice(0, 8)
        .map((one) => ({ text: one.name, hint: one.hint }));
    }
    const head = typed.slice(0, at);
    const tail = typed.slice(at + 1).toLowerCase();
    const words = head.trim().split(/\s+/);
    const first = words[0].toLowerCase();
    const found = flat.find((one) => one.name === first);
    const index = words.length - 1;
    const slot = usageSlot(found?.usage, index);
    const out: { text: string; hint: string }[] = [];
    const offered = new Set<string>();
    const offer = (word: string, hint: string) => {
      if (offered.has(word) || !word.toLowerCase().startsWith(tail)) return;
      offered.add(word);
      out.push({ text: `${head} ${word}`, hint });
    };
    if (found && index === 0) {
      for (const arg of found.args) offer(arg, found.from ?? "");
    }
    for (const word of slot.words) offer(word, found?.from ?? "");
    const wantsPlayer =
      slot.players ||
      consoleCommands().some(
        (one) => one.args === "player" && words.join(" ").toLowerCase() === one.name,
      );
    if (wantsPlayer) {
      for (const who of people(tail)) {
        if (!offered.has(who)) out.push({ text: `${head} ${who}`, hint: tr("Online") });
      }
    }
    return out.slice(0, 8);
  })();
  const shownHints = heldHints ?? consoleHints;
  const commandGhost = (() => {
    if (heldHints || selected?.status !== "running") return "";
    const pick = consoleHints.filter((one) => one.text)[hintAt];
    const rest = ghostSuffix(commandTyped, pick?.text);
    if (rest) return rest;
    const only = consoleHints[0];
    if (consoleHints.length === 1 && !only.text && command.endsWith(" ")) {
      const name = /<[^>]+>/.exec(only.hint)?.[0];
      return name ?? "";
    }
    return "";
  })();
  const commandGhostTakes = !!commandGhost && !commandGhost.startsWith("<");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const commandGhostRef = useRef<HTMLDivElement>(null);
  const syncCommandGhost = useCallback(() => {
    const input = commandInputRef.current;
    const ghost = commandGhostRef.current;
    if (!input || !ghost) return;
    const look = getComputedStyle(input);
    ghost.style.font = look.font;
    ghost.style.letterSpacing = look.letterSpacing;
    ghost.style.paddingLeft = look.paddingLeft;
    ghost.style.paddingRight = look.paddingRight;
    ghost.scrollLeft = input.scrollLeft;
  }, []);
  useLayoutEffect(syncCommandGhost, [command, commandGhost, syncCommandGhost]);
  const commandColored = command.length > 0 && selected?.status === "running";
  const takeCommandGhost = () => {
    if (!commandGhostTakes) return false;
    const pick = consoleHints.filter((one) => one.text)[hintAt];
    if (!pick) return false;
    putCommand(pick.text + (consoleHints.length === 1 ? " " : ""));
    setHintAt(0);
    return true;
  };
  return { commandColored, commandGhost, commandGhostRef, commandGhostTakes, commandInputRef, commandTyped, consoleHints, putCommand, shownHints, syncCommandGhost, takeCommandGhost };
}
