// ═══════════════════════════════════════════════════════════════════════════════
// services/verificationFlow.ts — Cycle de vie complet d'un code de vérification e-mail (SANS Express ni Prisma)
//
//   issueCode()  : génère un code aléatoire, l'enregistre HACHÉ, l'envoie par e-mail, invalide les anciens codes
//   checkCode()  : valide un code saisi (format, usage, expiration, tentatives, comparaison, usage unique)
//
// Dépendances injectées (stockage, envoi, horloge, aléa) → le flux entier est testé dans verificationFlow.test.ts
// avec un stockage en mémoire, un faux e-mail et une fausse horloge. Les routes HTTP ne font que traduire le résultat.
//
// Garanties :
//  • le code n'est jamais renvoyé par l'API, ni écrit dans les logs, ni stocké en clair (HMAC lié à l'identifiant)
//  • valable 10 minutes ; 5 tentatives maximum — le compteur est incrémenté de façon ATOMIQUE AVANT la comparaison
//    (des requêtes parallèles ne peuvent pas dépasser la limite)
//  • un code ne sert qu'une fois (suppression atomique) et uniquement pour l'usage prévu (contact ≠ login)
//  • un nouveau code invalide les précédents ; 30 s minimum entre deux envois à la même adresse
// ═══════════════════════════════════════════════════════════════════════════════


// ═════ fusionné depuis src/services/verification.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// services/verification.ts — Briques pures de la vérification e-mail (testées dans verification.test.ts)
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";
import type { Response } from "express";
import { db } from "./database.js";
import { sendMail, verificationMail } from "./mailer.js";

// ═════ fusionné depuis src/services/verificationStore.ts (limite de 100 fichiers GitHub) ═════
// Stockage Prisma (Neon) du flux de vérification. Mince volontairement : toute la logique est dans verificationFlow.ts.
const toRecord = (r: { id: string; purpose: string; email: string; codeHash: string; payload: string; attempts: number; expiresAt: Date; createdAt: Date }): VerificationRecord =>
  ({ ...r, purpose: r.purpose as Purpose });

export const prismaVerificationStore: VerificationStore = {
  async create(r) { await db.siteVerification.create({ data: r }); },
  async get(id) { const r = await db.siteVerification.findUnique({ where: { id } }); return r ? toRecord(r) : null; },
  async incrementAttempts(id) {
    try { return toRecord(await db.siteVerification.update({ where: { id }, data: { attempts: { increment: 1 } } })); }   // UPDATE … SET attempts = attempts + 1 RETURNING * : atomique
    catch { return null; }   // enregistrement supprimé entre-temps
  },
  async consume(id) { return (await db.siteVerification.deleteMany({ where: { id } })).count === 1; },
  async remove(id) { await db.siteVerification.deleteMany({ where: { id } }); },
  async removeByEmail(email, purpose) { await db.siteVerification.deleteMany({ where: { email, purpose } }); },
  async removeExpired(now) { await db.siteVerification.deleteMany({ where: { expiresAt: { lt: now } } }); },
  async lastCreatedAt(email, purpose) {
    const r = await db.siteVerification.findFirst({ where: { email, purpose }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    return r?.createdAt ?? null;
  },
};

// ───────── (ex src/services/verificationDeps.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// Câblage de production du flux de vérification : Neon (Prisma) + Brevo/Resend + horloge et aléa réels.

export const verificationDeps = (): FlowDeps => ({
  store: prismaVerificationStore,
  secret: verificationSecret,
  now: Date.now,
  genCode: newCode,
  genId: () => crypto.randomBytes(12).toString("hex"),
  async send(to, code, name, lang) { await sendMail({ to, ...verificationMail(name, code, lang) }); },
});

/** Traduit un échec du flux en réponse HTTP : `code` (traduit par le site), message de repli, essais restants, délai. */
export function sendFlowError(res: Response, r: Exclude<IssueResult, { ok: true }> | Exclude<CheckResult, { ok: true }>): void {
  const h = HTTP_FOR[r.code] ?? { status: 400, message: "Requête invalide." };
  res.status(h.status).json({
    error: h.message, code: r.code,
    ...("remaining" in r && r.remaining !== undefined ? { remaining: r.remaining } : {}),
    ...("retryAfterSec" in r && r.retryAfterSec !== undefined ? { retryAfterSec: r.retryAfterSec } : {}),
    ...(r.code === "expired" || r.code === "locked" ? { expired: true } : {}),
  });
}
// ═════ fin de la fusion ═════

/** Secret de hachage des codes et de signature des états OAuth. */
export const verificationSecret = (): string =>
  process.env["VERIFY_SECRET"] || process.env["ADMIN_PASSWORD"] || process.env["DISCORD_TOKEN"] || "advision";

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Code à 6 chiffres issu du générateur cryptographique (jamais Math.random). */
export const newCode = (): string => String(crypto.randomInt(100000, 1000000));

/** Empreinte HMAC liée à l'identifiant : un code volé ne vaut rien pour une autre vérification. */
export const hashCode = (secret: string, id: string, code: string): string =>
  crypto.createHmac("sha256", secret).update(`${id}:${code}`).digest("hex");

/** Comparaison en temps constant de deux empreintes hexadécimales. */
export function safeHexEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Limiteur à fenêtre fixe (en mémoire). Retourne true si la limite est dépassée. */
export function createLimiter(now: () => number = Date.now) {
  const buckets = new Map<string, { n: number; reset: number }>();
  return function limited(key: string, max: number, windowMs: number): boolean {
    const t = now();
    for (const [k, b] of buckets) if (b.reset < t) buckets.delete(k);
    const b = buckets.get(key);
    if (b && b.reset > t) { if (b.n >= max) return true; b.n++; return false; }
    buckets.set(key, { n: 1, reset: t + windowMs });
    return false;
  };
}
// ═════ fin de la fusion ═════

export type Purpose = "contact" | "login";

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 30_000;

export interface VerificationRecord {
  id: string; purpose: Purpose; email: string; codeHash: string; payload: string;
  attempts: number; expiresAt: Date; createdAt: Date;
}

export interface VerificationStore {
  create(r: Omit<VerificationRecord, "attempts">): Promise<void>;
  get(id: string): Promise<VerificationRecord | null>;
  /** Incrémente le compteur de façon atomique et renvoie l'enregistrement à jour (null s'il n'existe plus). */
  incrementAttempts(id: string): Promise<VerificationRecord | null>;
  /** Supprime atomiquement : true uniquement pour l'appelant qui a réellement supprimé (usage unique). */
  consume(id: string): Promise<boolean>;
  remove(id: string): Promise<void>;
  removeByEmail(email: string, purpose: Purpose): Promise<void>;
  removeExpired(now: Date): Promise<void>;
  lastCreatedAt(email: string, purpose: Purpose): Promise<Date | null>;
}

export interface FlowDeps {
  store: VerificationStore;
  send(to: string, code: string, name: string, lang: "fr" | "en"): Promise<void>;
  secret(): string;
  now(): number;
  genCode(): string;
  genId(): string;
}

export type IssueResult =
  | { ok: true; id: string; expiresInSec: number; cooldownSec: number }
  | { ok: false; code: "invalid_email" | "cooldown" | "send_failed"; retryAfterSec?: number };

export async function issueCode(
  d: FlowDeps,
  i: { email: string; purpose: Purpose; payload: string; name: string; lang: "fr" | "en" },
): Promise<IssueResult> {
  const email = i.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, code: "invalid_email" };

  const now = d.now();
  const last = await d.store.lastCreatedAt(email, i.purpose);
  if (last && now - last.getTime() < RESEND_COOLDOWN_MS) {
    return { ok: false, code: "cooldown", retryAfterSec: Math.ceil((RESEND_COOLDOWN_MS - (now - last.getTime())) / 1000) };
  }

  await d.store.removeExpired(new Date(now));
  await d.store.removeByEmail(email, i.purpose);          // un nouveau code invalide les précédents

  const code = d.genCode();
  const id = d.genId();
  await d.store.create({ id, purpose: i.purpose, email, codeHash: hashCode(d.secret(), id, code), payload: i.payload, expiresAt: new Date(now + CODE_TTL_MS), createdAt: new Date(now) });

  try {
    await d.send(email, code, i.name, i.lang);
  } catch (e) {
    await d.store.remove(id).catch(() => {});             // pas d'e-mail parti → pas de code fantôme
    console.error("[VERIF] envoi du code impossible :", e instanceof Error ? e.message : e);   // jamais le code
    return { ok: false, code: "send_failed" };
  }
  return { ok: true, id, expiresInSec: CODE_TTL_MS / 1000, cooldownSec: RESEND_COOLDOWN_MS / 1000 };
}

export type CheckResult =
  | { ok: true; email: string; payload: string }
  | { ok: false; code: "invalid_format" | "expired" | "wrong_code" | "locked"; remaining?: number };

export async function checkCode(d: FlowDeps, i: { id: unknown; code: unknown; purpose: Purpose }): Promise<CheckResult> {
  if (typeof i.id !== "string" || i.id.length < 1 || i.id.length > 64 || typeof i.code !== "string" || !/^\d{6}$/.test(i.code.trim())) {
    return { ok: false, code: "invalid_format" };
  }
  const code = i.code.trim();

  const rec = await d.store.get(i.id);
  // Inconnu, déjà utilisé ou prévu pour un autre usage : même réponse (on ne révèle rien)
  if (!rec || rec.purpose !== i.purpose) return { ok: false, code: "expired" };
  if (rec.expiresAt.getTime() <= d.now()) { await d.store.remove(rec.id).catch(() => {}); return { ok: false, code: "expired" }; }

  // 1) on COMPTE la tentative d'abord (atomique), 2) on compare ensuite : pas de dépassement possible en parallèle
  const upd = await d.store.incrementAttempts(rec.id);
  if (!upd) return { ok: false, code: "expired" };
  if (upd.attempts > MAX_ATTEMPTS) { await d.store.remove(rec.id).catch(() => {}); return { ok: false, code: "locked" }; }

  if (!safeHexEqual(hashCode(d.secret(), rec.id, code), rec.codeHash)) {
    const remaining = Math.max(0, MAX_ATTEMPTS - upd.attempts);
    if (remaining === 0) await d.store.remove(rec.id).catch(() => {});   // 5ᵉ échec : le code est brûlé
    return { ok: false, code: "wrong_code", remaining };
  }

  // Usage unique : un seul des appels simultanés réussit
  if (!(await d.store.consume(rec.id))) return { ok: false, code: "expired" };
  return { ok: true, email: rec.email, payload: rec.payload };
}

/** Correspondance code d'erreur → statut HTTP + message de repli (le site traduit à partir de `code`). */
export const HTTP_FOR: Record<string, { status: number; message: string }> = {
  invalid_email:  { status: 400, message: "Adresse e-mail invalide." },
  invalid_format: { status: 400, message: "Code invalide : 6 chiffres attendus." },
  cooldown:       { status: 429, message: "Patientez quelques secondes avant de demander un nouveau code." },
  send_failed:    { status: 502, message: "Impossible d'envoyer l'e-mail pour le moment. Réessayez dans quelques minutes." },
  expired:        { status: 410, message: "Code expiré ou déjà utilisé. Demandez-en un nouveau." },
  wrong_code:     { status: 401, message: "Code incorrect." },
  locked:         { status: 429, message: "Trop d'essais. Demandez un nouveau code." },
};
