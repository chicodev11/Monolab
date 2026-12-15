import { generateKeyPairSync, sign } from "node:crypto";
import { writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const OUT = process.env.GRANT_OUT;
let failures = 0;

function check(label, ok, detail) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { publicHex: raw.toString("hex"), sign: (text) => sign(null, Buffer.from(text), privateKey).toString("hex") };
}

async function call(method, path, { token, body } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const answer = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const text = await answer.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: answer.status, json, text, location: answer.headers.get("location"), headers: answer.headers };
}

async function signIn(key, subject, name, handle) {
  const at = Math.floor(Date.now() / 1000);
  const begin = await call("POST", "/v2/auth/begin", {
    body: { provider: "fake", public_key: key.publicHex, device_name: `${name} PC`, at, signature: key.sign(`monolab-login-v1\nfake\n${at}`), port: 50000 },
  });
  check(`begin ${name}`, begin.status === 200 && begin.json?.url, begin);
  const waiting = await call("POST", "/v2/auth/poll", { body: { login_id: begin.json.login_id, poll_secret: begin.json.poll_secret } });
  check(`poll waits ${name}`, waiting.json?.state === "waiting", waiting.json);
  const start = await call("GET", new URL(begin.json.url).pathname + new URL(begin.json.url).search + `&subject=${subject}&name=${name}`);
  check(`fake provider sends back ${name}`, start.status === 303 && start.location?.startsWith("http://127.0.0.1:50000/monolab-login"), start);
  const proof = new URL(start.location).searchParams.get("proof");
  const poll = await call("POST", "/v2/auth/poll", { body: { login_id: begin.json.login_id, poll_secret: begin.json.poll_secret, proof } });
  if (poll.json?.state === "signed_in") return poll.json.token;
  check(`needs handle ${name}`, poll.json?.state === "needs_handle" && poll.json.suggested === name.toLowerCase(), poll.json);
  const free = await call("GET", `/v2/handles/${handle}`);
  check(`handle free ${handle}`, free.json?.ok === true, free.json);
  const finish = await call("POST", "/v2/auth/finish", { body: { ticket: poll.json.ticket, handle } });
  check(`finish ${name}`, finish.status === 200 && finish.json?.token && finish.json.user.handle === handle, finish.json);
  return finish.json.token;
}

function socket(path) {
  const ws = new WebSocket(BASE.replace(/^http/, "ws") + path);
  const inbox = [];
  const waiters = [];
  ws.addEventListener("message", (event) => {
    const value = JSON.parse(event.data);
    const at = waiters.findIndex((one) => one.test(value));
    if (at >= 0) waiters.splice(at, 1)[0].resolve(value);
    else inbox.push(value);
  });
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  return {
    ws,
    opened,
    send: (value) => ws.send(JSON.stringify(value)),
    next: (test, ms = 5000) =>
      new Promise((resolve) => {
        const at = inbox.findIndex(test);
        if (at >= 0) return resolve(inbox.splice(at, 1)[0]);
        const waiter = { test, resolve };
        waiters.push(waiter);
        setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) {
            waiters.splice(index, 1);
            resolve(null);
          }
        }, ms);
      }),
  };
}

const stamp = Date.now().toString(36).slice(-5);
const aliceKey = device();
const bobKey = device();
const alice = await signIn(aliceKey, `a${stamp}`, "Alice", `alice_${stamp}`);
const bob = await signIn(bobKey, `b${stamp}`, "Bob", `bob_${stamp}`);
if (process.env.TOKENS_OUT) writeFileSync(process.env.TOKENS_OUT, JSON.stringify({ alice, bob, stamp }));
const again = await signIn(aliceKey, `a${stamp}`, "Alice", `alice_${stamp}`);
check("second sign-in skips the handle", typeof again === "string" && again !== alice);

const me = await call("GET", "/v2/me", { token: alice });
check("me", me.json?.user?.handle === `alice_${stamp}` && /^\d{8}$/.test(String(me.json.user.number)), me.json);
const taken = await call("GET", `/v2/handles/alice_${stamp}`);
check("handle taken", taken.json?.reason === "taken", taken.json);
const signedOut = await call("GET", "/v2/me");
check("no token is signed_out", signedOut.status === 401 && signedOut.json?.error === "signed_out", signedOut);
const devices = await call("GET", "/v2/me/devices", { token: alice });
check("devices", devices.json?.devices?.length === 1 && devices.json.devices[0].this === true, devices.json);

const nameCheck = await call("GET", `/v2/names/srv-${stamp}`);
check("name free", nameCheck.json?.free === true, nameCheck.json);
const reserved = await call("GET", "/v2/names/www");
check("name reserved", reserved.json?.reason === "reserved_name", reserved.json);
const put = await call("PUT", `/v2/me/names/srv-${stamp}`, { token: alice, body: { serverId: "server_1", mode: "direct", port: 25570, ip: "8.8.8.8" } });
check("claim name", put.status === 200 && put.json?.address === `srv-${stamp}.mnlab.cc` && put.json.target === "8.8.8.8:25570", put.json);
const relay = await call("PUT", `/v2/me/names/rl-${stamp}`, { token: alice, body: { serverId: "server_1", mode: "relay" } });
check("relay mode is off", relay.status === 503 && relay.json?.error === "relay_off", relay.json);
const stolen = await call("PUT", `/v2/me/names/srv-${stamp}`, { token: bob, body: { serverId: "x", mode: "direct", ip: "8.8.4.4" } });
check("someone else's name is taken", stolen.status === 409 && stolen.json?.error === "taken", stolen.json);
for (const extra of ["b", "c"]) await call("PUT", `/v2/me/names/${extra}${extra}${extra}-${stamp}`, { token: alice, body: { serverId: "s", mode: "direct", ip: "8.8.8.8" } });
const fourth = await call("PUT", `/v2/me/names/ddd-${stamp}`, { token: alice, body: { serverId: "s", mode: "direct", ip: "8.8.8.8" } });
check("three names at most", fourth.status === 409 && fourth.json?.error === "limit" && fourth.json.most === 3, fourth.json);
const mine = await call("GET", "/v2/me/names", { token: alice });
check("my names", mine.json?.names?.length === 3 && mine.json.most === 3, mine.json);
const dropped = await call("DELETE", `/v2/me/names/srv-${stamp}`, { token: alice });
check("drop name", dropped.status === 204, dropped);
const held = await call("GET", `/v2/names/srv-${stamp}`);
check("dropped name is held", held.json?.reason === "held", held.json);

const team = await call("POST", "/v2/teams", { token: alice, body: { name: "Smoke team" } });
check("create team", team.json?.role === "owner" && team.json.members.length === 1, team.json);
const teamId = team.json.id;
const invite = await call("POST", `/v2/teams/${teamId}/invites`, { token: alice, body: { role: "developer" } });
check("create invite", invite.json?.code?.length === 26 && invite.json.url.endsWith(invite.json.code), invite.json);
const page = await call("GET", `/invite/${invite.json.code.toUpperCase()}`);
check("invite page", page.status === 200 && page.text.includes("Smoke team") && page.headers.get("content-security-policy")?.includes("default-src"), page.status);
const preview = await call("GET", `/v2/invites/${encodeURIComponent(invite.json.url)}`);
check("invite preview", preview.json?.valid === true && preview.json.team.members === 1, preview.json);

const bobLive = socket("/v2/ws");
await bobLive.opened;
bobLive.send({ type: "auth", token: bob });
const ready = await bobLive.next((one) => one.type === "ready");
check("live ready", ready?.user?.handle === `bob_${stamp}`, ready);
bobLive.send({ type: "ping" });
check("live pong", (await bobLive.next((one) => one.type === "pong")) !== null);

const accept = await call("POST", `/v2/invites/${invite.json.code}/accept`, { token: bob });
check("accept waits for approval", accept.json?.state === "waiting", accept.json);
const requests = await call("GET", `/v2/teams/${teamId}/requests`, { token: alice });
check("request listed", requests.json?.requests?.length === 1, requests.json);
const bobId = requests.json.requests[0].user.id;
const approve = await call("POST", `/v2/teams/${teamId}/requests/${bobId}`, { token: alice, body: { accept: true } });
check("approve", approve.status === 204, approve);
const joinedNotice = await bobLive.next((one) => one.type === "notice" && one.kind === "joined");
check("bob hears he joined", joinedNotice?.data?.team === teamId, joinedNotice);

const aliceLive = socket("/v2/ws");
await aliceLive.opened;
aliceLive.send({ type: "auth", token: alice });
await aliceLive.next((one) => one.type === "ready");
const seesBob = await aliceLive.next((one) => one.type === "presence" && one.user === bobId);
check("alice sees bob online", seesBob?.online === true, seesBob);
const bobSeesAlice = await bobLive.next((one) => one.type === "presence" && one.online === true);
check("bob sees alice come online", bobSeesAlice !== null, bobSeesAlice);

const promote = await call("PATCH", `/v2/teams/${teamId}/members/${bobId}`, { token: alice, body: { role: "admin" } });
check("promote bob", promote.json?.members?.find((one) => one.id === bobId)?.role === "admin" && promote.json.members.find((one) => one.id === bobId).online === true, promote.json);
const changed = await bobLive.next((one) => one.type === "team_changed");
check("team_changed pushed", changed?.team === teamId && changed.version > 1, changed);
const peer = await call("DELETE", `/v2/teams/${teamId}/members/${me.json.user.id}`, { token: bob });
check("admin cannot remove owner", peer.status === 403 && peer.json?.error === "owner", peer.json);

const attach = await call("POST", `/v2/teams/${teamId}/servers`, { token: alice, body: { instance_id: "server_1_5", name: "Survival" } });
check("attach server", attach.json?.servers?.length === 1 && attach.json.servers[0].mine === true && attach.json.servers[0].host_online === true, attach.json);
const addr = await call("PUT", "/v2/me/addr", { token: alice, body: { addr: { id: "x", addrs: ["1.2.3.4:5"] } } });
check("addr", addr.status === 204, addr);
const grants = await call("POST", "/v2/grants", { token: bob, body: { team: teamId } });
check("grants", grants.json?.grants?.length === 1 && grants.json.grants[0].addr?.id === "x" && grants.json.role === "admin", grants.json);
const keys = await call("GET", "/v2/keys");
check("keys", keys.json?.keys?.[0]?.public_key?.length === 64, keys.json);
if (OUT && grants.json?.grants?.[0]) {
  writeFileSync(OUT, JSON.stringify({ grant: grants.json.grants[0].grant, key: keys.json.keys[0].public_key, host: grants.json.grants[0].host_device, me: (await call("GET", "/v2/me", { token: bob })).json.device }));
}

const post = await call("POST", `/v2/teams/${teamId}/activity`, { token: alice, body: { server: attach.json.servers[0].id, kind: "server_started" } });
check("host activity", post.status === 204, post);
const activity = await call("GET", `/v2/teams/${teamId}/activity`, { token: bob });
check("activity list", activity.json?.items?.[0]?.kind === "server_started" && activity.json.items[0].data.server === "Survival", activity.json?.items?.[0]);

const personInvite = await call("POST", `/v2/teams/${teamId}/members`, { token: alice, body: { who: `@bob_${stamp}`, role: "viewer" } });
check("invite member already in", personInvite.status === 409 && personInvite.json?.error === "already_member", personInvite.json);

const code = await call("POST", "/v2/me/nodes", { token: alice });
check("node code", code.json?.code?.length === 10, code.json);
const nodeKey = device();
const pair = await call("POST", "/v2/nodes/pair", { body: { code: code.json.code.toLowerCase(), public_key: nodeKey.publicHex, signature: nodeKey.sign(`monolab-node-pair-v1\n${code.json.code}`), name: "Node" } });
check("node pair", pair.json?.token && pair.json.device, pair.json);
const nodeAttach = await call("POST", `/v2/teams/${teamId}/servers`, { token: alice, body: { instance_id: "node_srv", name: "Node server", host: pair.json.device } });
check("attach on node, offline", nodeAttach.json?.servers?.find((one) => one.node)?.host_online === false, nodeAttach.json);

aliceLive.ws.close();
const offline = await bobLive.next((one) => one.type === "presence" && one.online === false);
check("bob sees alice go offline", offline !== null, offline);

const app = socket("/v2/app");
await app.opened;
app.send({ type: "hello", app: "1.0.2", addon: 41, fork: 0, os: "windows-x86_64", install: "0123456789abcdef0123456789abcdef" });
const updates = await app.next((one) => one.type === "updates");
check("app updates message", updates && typeof updates.addon === "number", updates);
app.send({ type: "ping" });
check("app pong", (await app.next((one) => one.type === "pong")) !== null);
app.send({ type: "tabs", counts: { console: 2 } });
const bad = socket("/v2/app");
await bad.opened;
bad.send({ type: "ping" });
bad.send({ type: "nope" });
const refused = await bad.next((one) => one.type === "error");
check("app hello first", refused?.code === "hello_first", refused);

const crash = await call("POST", "/v2/crash", { body: { version: "1.0.2", os: "windows", kind: "ui", message: "boom" } });
check("crash", crash.json?.ok === true, crash.json);
const admin = await call("GET", "/admin");
check("admin login page", admin.status === 200 && admin.text.includes("Sign in with Discord"), admin.status);
const notFound = await call("GET", "/v2/nothing");
check("unknown api is 404", notFound.status === 404 && notFound.json?.error === "not_found", notFound);
const site = await call("GET", "/");
check("website", site.status === 200 && site.text.includes("<html"), site.status);
const logout = await call("POST", "/v2/auth/logout", { token: bob });
check("logout", logout.status === 204, logout);
const closed = await bobLive.next(() => false, 1500);
check("logout closes the live socket", bobLive.ws.readyState >= 2 && closed === null, bobLive.ws.readyState);

for (const one of [bobLive, app, bad]) one.ws.close();
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
