import type { NetPlayer } from "./bindings";
import { fileSize } from "./format";
import type { Sent } from "./sent";

export const SLOW_PING = 150;

export type PingVerdict = { kind: "none" | "good" | "few" | "all" | "some"; names: string[] };

export function pingVerdict(players: Pick<Sent<NetPlayer>, "name" | "ping">[]): PingVerdict {
  if (players.length === 0) return { kind: "none", names: [] };
  const slow = players.filter((one) => one.ping >= SLOW_PING).sort((a, b) => b.ping - a.ping);
  const names = slow.map((one) => one.name);
  if (slow.length === 0) return { kind: "good", names };
  if (players.length < 3) return { kind: "few", names };
  return { kind: slow.length * 2 > players.length ? "all" : "some", names };
}

export const speed = (bytes: number) => `${fileSize(bytes)}/s`;

export const hideIp = (ip: string) => ip.replace(/[0-9a-f]/gi, "0");

export const canBlock = (ip: string) =>
  /^[0-9a-fA-F.:]{2,45}$/.test(ip) &&
  !/^(10\.|127\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1?$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(ip);
