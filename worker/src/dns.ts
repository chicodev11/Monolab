export const ZONE = "mnlab.cc";

const RESERVED = [
  "www", "api", "admin", "relay", "mail", "join", "invite", "updates", "status", "proxy", "play", "mc", "auth", "app", "ns", "ftp",
  "smtp", "cdn", "static", "docs", "help", "support", "mnlab", "monolab", "monolink",
];

export function nameOk(text: string): { ok: true; value: string } | { ok: false; reason: string } {
  const lower = text.trim().replace(/\.+$/, "").toLowerCase();
  const name = lower.endsWith(".mnlab.cc") ? lower.slice(0, -".mnlab.cc".length) : lower;
  const fits = name.length >= 3 && name.length <= 20 && !name.startsWith("-") && !name.endsWith("-") && /^[a-z0-9-]+$/.test(name);
  if (!fits) return { ok: false, reason: "bad_name" };
  if (RESERVED.includes(name)) return { ok: false, reason: "reserved_name" };
  return { ok: true, value: name };
}

export function publicIp(text: string): boolean {
  const v4 = text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((one) => one > 255)) return false;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 172 && b >= 16 && b < 32) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    if (a === 255 && b === 255 && c === 255 && d === 255) return false;
    if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false;
    if (a === 100 && b >= 64 && b < 128) return false;
    return true;
  }
  if (!text.includes(":") || !/^[0-9a-fA-F:.]+$/.test(text)) return false;
  const lower = text.toLowerCase();
  if (lower === "::1" || lower === "::") return false;
  const first = parseInt(lower.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return false;
  return true;
}

export class Cloudflare {
  constructor(
    private token: string,
    private zone: string,
  ) {}

  private records(): string {
    return `https://api.cloudflare.com/client/v4/zones/${this.zone}/dns_records`;
  }

  private async call(url: string, init: RequestInit = {}): Promise<unknown> {
    const answer = await fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await answer.json()) as { success?: boolean; result?: unknown; errors?: { message?: string }[] };
    if (body.success === true) return body.result;
    throw new Error(`Cloudflare: ${body.errors?.[0]?.message ?? "unknown error"}`);
  }

  private async find(kind: string, fqdn: string): Promise<string[]> {
    const result = await this.call(`${this.records()}?type=${kind}&name=${encodeURIComponent(fqdn)}`);
    return Array.isArray(result) ? result.map((one) => (one as { id?: string }).id).filter((id): id is string => typeof id === "string") : [];
  }

  private async upsert(kind: string, fqdn: string, body: unknown) {
    const [first, ...rest] = await this.find(kind, fqdn);
    if (first) {
      await this.call(`${this.records()}/${first}`, { method: "PUT", body: JSON.stringify(body) });
      for (const id of rest) await this.call(`${this.records()}/${id}`, { method: "DELETE" });
    } else {
      await this.call(this.records(), { method: "POST", body: JSON.stringify(body) });
    }
  }

  private async dropAll(kind: string, fqdn: string) {
    for (const id of await this.find(kind, fqdn)) await this.call(`${this.records()}/${id}`, { method: "DELETE" });
  }

  async point(name: string, ip: string, port: number) {
    const fqdn = `${name}.${ZONE}`;
    const [kind, other] = ip.includes(":") ? ["AAAA", "A"] : ["A", "AAAA"];
    await this.upsert(kind, fqdn, { type: kind, name: fqdn, content: ip, ttl: 60, proxied: false });
    await this.dropAll(other, fqdn);
    const srv = `_minecraft._tcp.${fqdn}`;
    if (port === 25565) await this.dropAll("SRV", srv);
    else await this.upsert("SRV", srv, { type: "SRV", name: srv, ttl: 60, data: { priority: 0, weight: 5, port, target: fqdn } });
  }

  async clear(name: string) {
    const fqdn = `${name}.${ZONE}`;
    await this.dropAll("A", fqdn);
    await this.dropAll("AAAA", fqdn);
    await this.dropAll("SRV", `_minecraft._tcp.${fqdn}`);
  }
}
