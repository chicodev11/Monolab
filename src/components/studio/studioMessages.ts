import { tr } from "../../lib/i18n";

export type MessageRow = { key: string; label: string; start: string; tags: string[]; sample?: string; screen?: boolean; paper?: boolean };

export function messageRows(): MessageRow[] {
  return [
    { key: "join", label: tr("Join"), start: "<player> joined", tags: ["<player>"] },
    { key: "firstJoin", label: tr("First join"), start: "Welcome, <player>!", tags: ["<player>"] },
    { key: "leave", label: tr("Leave"), start: "<player> left", tags: ["<player>"] },
    { key: "death", label: tr("Death"), start: "<gray><message>", sample: "Steve fell from a high place", tags: ["<message>", "<player>"] },
    { key: "deathByPlayer", label: tr("Killed by a player"), start: "<gray><player> was killed by <killer>", sample: "Steve was slain by Alex", tags: ["<killer>", "<player>", "<message>"], paper: true },
    { key: "advancement", label: tr("Advancement"), start: "<player> earned <advancement>", sample: "Steve has made the advancement [Stone Age]", tags: ["<advancement>", "<player>", "<message>"], paper: true },
    { key: "unknownCommand", label: tr("Unknown command"), start: "<red>There is no such command.", tags: ["<command>", "<player>"], paper: true },
    { key: "kick", label: tr("Kicked"), start: "<reason>", tags: ["<reason>", "<player>"], screen: true, paper: true },
    { key: "ban", label: tr("Banned"), start: "<red>You are banned.</red><newline><reason>", tags: ["<reason>", "<player>"], screen: true, paper: true },
    { key: "whitelist", label: tr("Not on the whitelist"), start: "You are not on the whitelist, <player>.", tags: ["<player>"], screen: true, paper: true },
    { key: "full", label: tr("Server is full"), start: "The server is full. Try again later.", tags: ["<player>"], screen: true, paper: true },
  ];
}
