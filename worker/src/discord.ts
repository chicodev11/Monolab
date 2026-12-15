import { base64url, sha256 } from "./util";

const AUTHORIZE = "https://discord.com/oauth2/authorize";
const TOKEN = "https://discord.com/api/v10/oauth2/token";
const ME = "https://discord.com/api/v10/users/@me";

export interface Identity {
  subject: string;
  name: string;
  avatar: string | null;
}

export async function authorizeUrl(clientId: string, state: string, verifier: string, redirect: string): Promise<string> {
  const url = new URL(AUTHORIZE);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "identify");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("code_challenge", base64url(await sha256(verifier)));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function identify(clientId: string, secret: string, code: string, verifier: string, redirect: string): Promise<Identity> {
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: secret,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
  });
  const tokenAnswer = await fetch(TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form,
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenAnswer.ok) throw new Error(`token answer ${tokenAnswer.status}`);
  const token = (await tokenAnswer.json()) as { access_token?: string };
  if (!token.access_token) throw new Error("token body");
  const meAnswer = await fetch(ME, { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(10_000) });
  if (!meAnswer.ok) throw new Error(`user answer ${meAnswer.status}`);
  const me = (await meAnswer.json()) as { id?: string; username?: string; global_name?: string | null; avatar?: string | null };
  if (!me.id) throw new Error("user body");
  const avatar = me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128` : null;
  const name = me.username ? me.username : (me.global_name ?? "");
  return { subject: me.id, name, avatar };
}
