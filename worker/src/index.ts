import { Hub, IP_HEADER, type Env } from "./hub";

export { Hub };

const HUB_PATHS = /^\/(v2\/|auth\/|invite\/|admin(\/|$))/;
const RELEASES = "https://github.com/chicodev11/Monolab/releases/download/";
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function secured(answer: Response): Response {
  if (answer.status === 101) return answer;
  const headers = new Headers(answer.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  if ((headers.get("content-type") ?? "").startsWith("text/html")) {
    headers.set("x-frame-options", "DENY");
    headers.set("content-security-policy", CSP);
  }
  return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers });
}

async function updates(url: URL): Promise<Response> {
  const path = url.pathname.slice("/updates/".length);
  const folder = path.match(/^((?:addon|fork)-\d+)\/([A-Za-z0-9._-]+)$/);
  if (folder) return Response.redirect(`${RELEASES}${folder[1]}/${folder[2]}`, 302);
  if (path !== "updates.json" && path !== "updates.json.sig") return new Response("Not found", { status: 404 });
  const answer = await fetch(`${RELEASES}updates/${path}`, { headers: { "user-agent": "monolab-accounts" }, cf: { cacheTtl: 60 } });
  if (!answer.ok) return new Response("Not found", { status: 404 });
  return new Response(answer.body, {
    headers: { "content-type": path.endsWith(".json") ? "application/json" : "application/octet-stream", "cache-control": "no-cache" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname.startsWith("www.")) return Response.redirect(`https://${url.hostname.slice(4)}${url.pathname}${url.search}`, 301);
    if (url.pathname.startsWith("/updates/")) return updates(url);
    if (!HUB_PATHS.test(url.pathname)) return env.ASSETS.fetch(request);
    if (env.PAUSED === "1" && !url.pathname.startsWith("/v2/admin/")) return new Response("Moving to a new server", { status: 503, headers: { "retry-after": "600" } });
    const headers = new Headers(request.headers);
    headers.set(IP_HEADER, request.headers.get("cf-connecting-ip") ?? "0.0.0.0");
    const hub = env.HUB.get(env.HUB.idFromName("main"));
    return secured(await hub.fetch(new Request(request, { headers })));
  },
} satisfies ExportedHandler<Env>;
