// ═══════════════════════════════════════════════════════════════════════════════
// services/siteAuth.ts — Sessions des comptes du site (jeton opaque, empreinte SHA-256 en base, 30 jours)
// ═══════════════════════════════════════════════════════════════════════════════
import type { Request, Response } from "express";
import type { SiteUser } from "@prisma/client";
import { db } from "./database.js";
import { randomToken, sha256 } from "./oauth.js";
import crypto from "node:crypto";
import { SESSION_COOKIE, buildSessionCookie, clearSessionCookie, parseCookies, GUEST_COOKIE, buildGuestCookie, newGuestToken, verifyGuestToken, WIDGET_TOKEN_HEADER, newWidgetToken, verifyWidgetToken } from "../orion/handler.mjs";
import { verificationSecret } from "./verificationFlow.js";

export const SESSION_TTL_MS = 30 * 24 * 3600_000;

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.siteSession.create({ data: { id: sha256(token), userId, expiresAt } });
  db.siteSession.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});   // nettoyage opportuniste
  return { token, expiresAt };
}

export function bearer(req: Request): string | null {
  const h = req.headers.authorization ?? "";
  return h.startsWith("Bearer ") && h.length > 20 ? h.slice(7) : null;
}

// ───────── Session par COOKIE (site AdVision Studio AI) ─────────
// Même table SiteSession, même jeton opaque (haché en base) : seul le transport change. Le site classique continue d'utiliser l'en-tête Bearer (inchangé).
// Le cookie est posé sur le domaine du site AI (proxy Netlify /api/*) : HttpOnly, Secure, SameSite=Lax, préfixe __Host-.
/** Origines des sites « AI » autorisées à utiliser un cookie de session (AI_SITE_ORIGINS, séparées par des virgules, sans « / » final). */
export const aiSiteOrigins = (): string[] => (process.env["AI_SITE_ORIGINS"] ?? "").split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean);
/** La requête vient-elle (en-tête Origin, posé par le navigateur) d'un site AI déclaré ? */
export const isAiOrigin = (req: Request): boolean => { const o = String(req.headers.origin ?? ""); return !!o && aiSiteOrigins().includes(o); };
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Jeton de session de la requête : Bearer (site classique) ou cookie (site AI). Pour le cookie, toute requête qui MODIFIE quelque chose doit venir d'une origine AI déclarée (protection CSRF, en plus de SameSite=Lax). */
export function sessionTokenFrom(req: Request): { token: string; via: "bearer" | "cookie" } | null {
  const b = bearer(req);
  if (b) return { token: b, via: "bearer" };
  const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (typeof raw !== "string" || raw.length < 20 || raw.length > 512) return null;
  if (!SAFE_METHODS.has(req.method) && !isAiOrigin(req)) return null;
  return { token: raw, via: "cookie" };
}
export const setSessionCookie = (res: Response, token: string, expiresAt: Date): void => {
  res.append("Set-Cookie", buildSessionCookie(token, Math.max(1, (expiresAt.getTime() - Date.now()) / 1000)));
};
export const clearSessionCookieOn = (res: Response): void => { res.append("Set-Cookie", clearSessionCookie()); };

/** Utilisateur connecté (ou null). Ne lève jamais : un jeton invalide = visiteur anonyme. */
export async function userFromRequest(req: Request): Promise<SiteUser | null> {
  const t = sessionTokenFrom(req);
  if (!t) return null;
  try {
    const s = await db.siteSession.findUnique({ where: { id: sha256(t.token) }, include: { user: true } });
    if (!s || s.expiresAt < new Date()) return null;
    return s.user;
  } catch { return null; }
}

// ───────── Identité INVITÉ (visiteur du site AI sans compte) ─────────
// Cookie signé, posé par le serveur, uniquement pour COMPTER le quota d'un visiteur sans compte (voir orion/handler.mjs). Aucun lien avec SiteUser/SiteSession : un invité n'a pas de compte.
/** Identifiant invité contenu dans un cookie VALIDE (signature vérifiée), sinon null. */
export const guestIdFrom = (req: Request): string | null => {
  const raw = parseCookies(req.headers.cookie)[GUEST_COOKIE];
  return typeof raw === "string" ? verifyGuestToken(verificationSecret(), raw) : null;
};
/** Pose un nouveau cookie d'identité invité. */
export const issueGuestCookie = (res: Response): void => { res.append("Set-Cookie", buildGuestCookie(newGuestToken(verificationSecret()))); };
/** Clé de quota d'un invité : son cookie signé ; sans cookie, un compteur PAR ADRESSE IP (empreinte, jamais l'IP en clair). */
export const guestKey = (req: Request): string => {
  const id = guestIdFrom(req);
  return id ? `guest:${id}` : `guest:ip-${crypto.createHash("sha256").update(String(req.ip ?? "?")).digest("hex").slice(0, 16)}`;
};

// ───────── Identité du WIDGET Orion (site classique) ─────────
// Espace de quotas SÉPARÉ de celui du site AI : « widget:u:<compte> » (visiteur connecté au site classique), « widget:<jeton signé> » (visiteur), « widget:ip-<empreinte> » (sans jeton).
// Aucune table nouvelle : même table de quotas (AiUsageDaily), clés préfixées ; aucune création de compte, aucun doublon d'utilisateur.
export const widgetIdFrom = (req: Request): string | null => {
  const raw = req.headers[WIDGET_TOKEN_HEADER];
  return typeof raw === "string" ? verifyWidgetToken(verificationSecret(), raw) : null;
};
export const issueWidgetToken = (): string => newWidgetToken(verificationSecret());
export async function widgetKey(req: Request, freshToken?: string): Promise<string> {
  const u = await userFromRequest(req);
  if (u) return `widget:u:${u.id}`;
  const id = widgetIdFrom(req) ?? (freshToken ? verifyWidgetToken(verificationSecret(), freshToken) : null);
  return id ? `widget:${id}` : `widget:ip-${crypto.createHash("sha256").update(String(req.ip ?? "?")).digest("hex").slice(0, 16)}`;
}

export const publicUser = (u: SiteUser) => ({
  id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerified, avatarUrl: u.avatarUrl,
  providers: { google: !!u.googleId, discord: !!u.discordId, email: !!u.email && u.emailVerified },
});

// ───────── (ex src/services/publicCache.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// Cache mémoire des routes publiques (15 s) — partagé par l'API et par les modules qui modifient les données
// (modération d'avis, réalisations…) pour que Discord → site soit quasi instantané.
export const publicCache = new Map<string, { data: unknown; expiresAt: number }>();
export const PUBLIC_CACHE_TTL_MS = 15_000;
export const clearPublicCache = (): void => publicCache.clear();
