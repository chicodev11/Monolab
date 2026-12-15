export const DAY = 86_400;

export function now(): number {
  return Math.floor(Date.now() / 1000);
}

export type Role = "viewer" | "developer" | "admin" | "owner";

const RANK: Record<Role, number> = { viewer: 0, developer: 1, admin: 2, owner: 3 };

export function parseRole(text: unknown): Role | null {
  return text === "viewer" || text === "developer" || text === "admin" || text === "owner" ? text : null;
}

export function rank(role: Role): number {
  return RANK[role];
}

export function manages(role: Role): boolean {
  return RANK[role] >= RANK.admin;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function crockford(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += CROCKFORD[(buffer << (5 - bits)) & 31];
  return out;
}

export function random(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function newId(): string {
  const bytes = new Uint8Array(16);
  let millis = Date.now();
  for (let at = 5; at >= 0; at--) {
    bytes[at] = millis % 256;
    millis = Math.floor(millis / 256);
  }
  bytes.set(random(10), 6);
  return crockford(bytes);
}

export function newInviteCode(): string {
  return crockford(random(16)).toLowerCase();
}

export function normalizeCode(code: string): string | null {
  let out = "";
  for (const raw of code.trim()) {
    let letter = raw.toUpperCase();
    if (letter === "O") letter = "0";
    else if (letter === "I" || letter === "L") letter = "1";
    else if (letter === "-") continue;
    if (letter.length !== 1 || !CROCKFORD.includes(letter)) return null;
    out += letter.toLowerCase();
  }
  return out.length === 26 ? out : null;
}

export function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function unhex(text: string): Uint8Array | null {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let at = 0; at < out.length; at++) out[at] = parseInt(text.slice(at * 2, at * 2 + 2), 16);
  return out;
}

export function newSecret(): string {
  return hex(random(32));
}

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await sha256(text));
}

export function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const RESERVED = [
  "admin", "administrator", "root", "system", "support", "help", "monolab", "mnlab", "monolink", "official", "staff", "mod",
  "moderator", "owner", "null", "undefined", "anonymous", "everyone", "here", "server", "console", "api", "www", "invite",
];

export type Checked = { ok: true; value: string } | { ok: false; reason: string };

export function checkHandle(text: string): Checked {
  const handle = text.trim().replace(/^@+/, "").toLowerCase();
  const size = new TextEncoder().encode(handle).length;
  if (size < 3) return { ok: false, reason: "too_short" };
  if (size > 20) return { ok: false, reason: "too_long" };
  if (!/^[a-z0-9_]+$/.test(handle)) return { ok: false, reason: "bad_letters" };
  if (RESERVED.includes(handle)) return { ok: false, reason: "reserved" };
  return { ok: true, value: handle };
}

export function suggestHandle(name: string): string {
  let handle = "";
  for (const letter of name) {
    const lower = /^[A-Za-z]$/.test(letter) ? letter.toLowerCase() : letter;
    if (/^[a-z0-9_]$/.test(lower)) handle += lower;
    if (handle.length === 20) break;
  }
  while (handle.length < 3) handle += "_";
  return handle;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function unbase32(text: string): Uint8Array | null {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const letter of text) {
    if (letter === "-") continue;
    const value = ALPHABET.indexOf(letter.toUpperCase());
    if (value < 0) return null;
    buffer = ((buffer << 5) | value) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

export async function deviceIdOf(publicKey: Uint8Array): Promise<string> {
  return base32((await sha256Bytes(publicKey)).slice(0, 16));
}

export function parseDeviceId(text: string): Uint8Array | null {
  const bytes = unbase32(text);
  return bytes && bytes.length === 16 ? bytes : null;
}

export function cleanName(name: string): string {
  const cleaned = Array.from(Array.from(name).filter((letter) => !isControl(letter)).join("").trim()).slice(0, 40).join("");
  return cleaned === "" ? "Monolab" : cleaned;
}

export function isControl(letter: string): boolean {
  const code = letter.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

export function hasControl(text: string): boolean {
  return Array.from(text).some(isControl);
}

export function charCount(text: string): number {
  return Array.from(text).length;
}

export class Limiter {
  private map = new Map<string, [number, number]>();

  allow(key: string, most: number, window: number): boolean {
    const at = now();
    if (this.map.size > 50_000) {
      for (const [one, [start]] of this.map) if (at >= start + window) this.map.delete(one);
    }
    let entry = this.map.get(key);
    if (!entry || at >= entry[0] + window) {
      entry = [at, 0];
      this.map.set(key, entry);
    }
    entry[1] += 1;
    return entry[1] <= most;
  }
}
