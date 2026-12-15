import { hex, unhex } from "./util";

const PKCS8_PREFIX = unhex("302e020100300506032b657004220420")!;

export async function verify(publicKey: Uint8Array, message: string | Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const data = typeof message === "string" ? new TextEncoder().encode(message) : message;
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, data);
  } catch {
    return false;
  }
}

export interface GrantKey {
  sign(data: Uint8Array): Promise<Uint8Array>;
  publicHex: string;
}

export async function grantKey(secretHex: string): Promise<GrantKey> {
  const secret = unhex(secretHex.trim());
  if (!secret || secret.length !== 32) throw new Error("GRANT_KEY must be 64 hex letters");
  const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + 32);
  pkcs8.set(PKCS8_PREFIX);
  pkcs8.set(secret, PKCS8_PREFIX.length);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = (await crypto.subtle.exportKey("jwk", privateKey)) as JsonWebKey;
  const publicBytes = Uint8Array.from(atob((jwk.x ?? "").replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
  return {
    publicHex: hex(publicBytes),
    async sign(data: Uint8Array) {
      return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, data));
    },
  };
}

type Pack = string | number | Uint8Array | Pack[] | { [key: string]: Pack };

function packUint(out: number[], value: number) {
  if (value < 0x80) out.push(value);
  else if (value < 0x100) out.push(0xcc, value);
  else if (value < 0x10000) out.push(0xcd, value >> 8, value & 0xff);
  else if (value < 0x100000000) out.push(0xce, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
  else {
    const high = Math.floor(value / 0x100000000);
    const low = value >>> 0;
    out.push(0xcf, (high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
    out.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);
  }
}

function packString(out: number[], text: string) {
  const bytes = new TextEncoder().encode(text);
  const size = bytes.length;
  if (size < 32) out.push(0xa0 | size);
  else if (size < 0x100) out.push(0xd9, size);
  else if (size < 0x10000) out.push(0xda, size >> 8, size & 0xff);
  else out.push(0xdb, (size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff);
  for (const byte of bytes) out.push(byte);
}

function packLength(out: number[], size: number, fix: number, sixteen: number, thirtyTwo: number) {
  if (size < 16) out.push(fix | size);
  else if (size < 0x10000) out.push(sixteen, size >> 8, size & 0xff);
  else out.push(thirtyTwo, (size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff);
}

function pack(out: number[], value: Pack) {
  if (typeof value === "number") packUint(out, value);
  else if (typeof value === "string") packString(out, value);
  else if (value instanceof Uint8Array) {
    packLength(out, value.length, 0x90, 0xdc, 0xdd);
    for (const byte of value) packUint(out, byte);
  } else if (Array.isArray(value)) {
    packLength(out, value.length, 0x90, 0xdc, 0xdd);
    for (const one of value) pack(out, one);
  } else {
    const keys = Object.keys(value);
    packLength(out, keys.length, 0x80, 0xde, 0xdf);
    for (const key of keys) {
      packString(out, key);
      pack(out, value[key]);
    }
  }
}

export interface Grant {
  v: number;
  kid: number;
  user: string;
  handle: string;
  device: Uint8Array;
  team: string;
  team_version: number;
  role: string;
  host: Uint8Array;
  servers: string[];
  iat: number;
  exp: number;
}

export function encodeGrant(grant: Grant): Uint8Array {
  const out: number[] = [];
  pack(out, {
    v: grant.v,
    kid: grant.kid,
    user: grant.user,
    handle: grant.handle,
    device: grant.device,
    team: grant.team,
    team_version: grant.team_version,
    role: grant.role,
    host: grant.host,
    servers: grant.servers,
    iat: grant.iat,
    exp: grant.exp,
  });
  return new Uint8Array(out);
}

const CONTEXT = new TextEncoder().encode("monolab-grant-v1");

export async function signGrant(grant: Grant, key: GrantKey): Promise<string> {
  const body = encodeGrant(grant);
  const message = new Uint8Array(CONTEXT.length + body.length);
  message.set(CONTEXT);
  message.set(body, CONTEXT.length);
  return `${hex(body)}.${hex(await key.sign(message))}`;
}
