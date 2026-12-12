// ═══════════════════════════════════════════════════════════════════════════════
// services/oauth.ts — Briques de la connexion Google / Discord (testées dans oauth.test.ts)
//  • état OAuth signé (HMAC) + cookie « nonce » : protège contre le CSRF de connexion
//  • validation stricte de l'URL de retour (uniquement les sites déclarés dans ALLOWED_ORIGINS)
//  • échanges de code côté serveur : le secret client ne quitte jamais le backend
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";

export type Provider = "google" | "discord";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export interface OAuthState { n: string; r: string; p: Provider; exp: number }

export function signState(secret: string, s: OAuthState): string {
  const body = b64(JSON.stringify(s));
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyState(secret: string, token: string, now = Date.now()): OAuthState | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthState;
    if (typeof s.n !== "string" || typeof s.r !== "string" || (s.p !== "google" && s.p !== "discord") || typeof s.exp !== "number" || s.exp < now) return null;
    return s;
  } catch { return null; }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Valide l'URL de retour : https (ou http://localhost en dev), origine EXACTE dans la liste autorisée, sans identifiants.
 * Renvoie l'origine + le chemin (sans query ni fragment) ou null.
 */
export function safeReturnUrl(raw: unknown, allowedOrigins: string[], dev = false): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.username || u.password) return null;
  const local = dev && u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  if (u.protocol !== "https:" && !local) return null;
  if (!allowedOrigins.includes(u.origin) && !(dev && local)) return null;
  return u.origin + (u.pathname || "/");
}

export const randomToken = (bytes = 32): string => crypto.randomBytes(bytes).toString("base64url");
export const sha256 = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

export interface OAuthProfile { provider: Provider; id: string; email: string | null; emailVerified: boolean; name: string; avatarUrl: string | null }

const TIMEOUT = () => AbortSignal.timeout(10_000);

export function authorizeUrl(p: Provider, o: { clientId: string; redirectUri: string; state: string }): string {
  const q = new URLSearchParams({ client_id: o.clientId, redirect_uri: o.redirectUri, response_type: "code", state: o.state });
  if (p === "google") {
    q.set("scope", "openid email profile"); q.set("prompt", "select_account");
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  q.set("scope", "identify email"); q.set("prompt", "consent");
  return `https://discord.com/oauth2/authorize?${q}`;
}

/** Échange le code d'autorisation puis lit le profil (appels serveur → serveur). */
export async function fetchProfile(p: Provider, code: string, o: { clientId: string; clientSecret: string; redirectUri: string }): Promise<OAuthProfile> {
  const tokenUrl = p === "google" ? "https://oauth2.googleapis.com/token" : "https://discord.com/api/oauth2/token";
  const tr = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: o.clientId, client_secret: o.clientSecret, grant_type: "authorization_code", code, redirect_uri: o.redirectUri }),
    signal: TIMEOUT(),
  });
  if (!tr.ok) throw new Error(`échange du code refusé par ${p} (HTTP ${tr.status})`);
  const accessToken = ((await tr.json()) as { access_token?: string }).access_token;
  if (!accessToken) throw new Error(`${p} n'a pas renvoyé de jeton`);

  if (p === "google") {
    const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${accessToken}` }, signal: TIMEOUT() });
    if (!r.ok) throw new Error(`profil Google refusé (HTTP ${r.status})`);
    const u = (await r.json()) as { sub?: string; email?: string; email_verified?: boolean; name?: string; picture?: string };
    if (!u.sub) throw new Error("profil Google invalide");
    return { provider: p, id: u.sub, email: u.email?.toLowerCase() ?? null, emailVerified: u.email_verified === true, name: (u.name || u.email || "Client").slice(0, 80), avatarUrl: u.picture ?? null };
  }
  const r = await fetch("https://discord.com/api/users/@me", { headers: { Authorization: `Bearer ${accessToken}` }, signal: TIMEOUT() });
  if (!r.ok) throw new Error(`profil Discord refusé (HTTP ${r.status})`);
  const u = (await r.json()) as { id?: string; username?: string; global_name?: string | null; email?: string | null; verified?: boolean; avatar?: string | null };
  if (!u.id) throw new Error("profil Discord invalide");
  return {
    provider: p, id: u.id, email: u.email?.toLowerCase() ?? null, emailVerified: u.verified === true,
    name: (u.global_name || u.username || "Client").slice(0, 80),
    avatarUrl: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null,
  };
}
