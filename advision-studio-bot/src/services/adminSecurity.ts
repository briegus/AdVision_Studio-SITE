// services/adminSecurity.ts — Sécurité de l'administration (PHASE 5) : sessions PERSISTANTES en base, verrouillage anti-force-brute PERSISTANT,
// authentification à deux facteurs (TOTP) avec codes de récupération, défi « code 2FA attendu ».
// Les jetons ne sont JAMAIS stockés (seulement leur SHA-256). Le secret TOTP est chiffré (AES-256-GCM) avec TWO_FACTOR_KEY (ou, à défaut, VERIFY_SECRET).
import crypto from "node:crypto";
import { db } from "./database.js";
import { AsyncLocalStorage } from "node:async_hooks";

// ═════ fusionné depuis src/services/adminAuth.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// services/adminAuth.ts — Comptes de l'administration du site (PUR : aucune dépendance Express/Prisma → testé)
//
// Avant : UN SEUL mot de passe partagé (ADMIN_PASSWORD) → impossible de savoir qui a fait quoi, et un départ d'équipier
// obligeait à changer le mot de passe de tout le monde.
// Maintenant (compatible) :
//   • ADMIN_PASSWORD   → compte partagé historique « admin » (inchangé : rien ne casse si vous ne changez rien)
//   • ADMIN_USERS      → comptes NOMMÉS : « alice:motdepasse1;bob:motdepasse2 » (séparateur « ; », le premier « : » sépare le nom)
// Chaque action est ensuite journalisée au nom de la personne connectée (journal d'audit).
// ═══════════════════════════════════════════════════════════════════════════════
export interface AdminAccount { name: string; password: string }
export const MIN_PASSWORD_LEN = 12;
const NAME = /^[a-z0-9][a-z0-9_.-]{1,29}$/i;

export function parseAdminAccounts(env: Record<string, string | undefined>): { accounts: AdminAccount[]; warnings: string[] } {
  const accounts: AdminAccount[] = [], warnings: string[] = [];
  const shared = env["ADMIN_PASSWORD"];
  if (shared) {
    accounts.push({ name: "admin", password: shared });
    if (shared.length < MIN_PASSWORD_LEN) warnings.push(`ADMIN_PASSWORD fait moins de ${MIN_PASSWORD_LEN} caractères : choisissez-en un plus long.`);
  }
  for (const entry of (env["ADMIN_USERS"] ?? "").split(";").map(s => s.trim()).filter(Boolean)) {
    const i = entry.indexOf(":");
    const name = i > 0 ? entry.slice(0, i).trim() : "", password = i > 0 ? entry.slice(i + 1) : "";
    if (!NAME.test(name) || !password) { warnings.push(`ADMIN_USERS : entrée ignorée (format attendu « nom:motdepasse », nom de 2 à 30 caractères).`); continue; }
    if (accounts.some(a => a.name.toLowerCase() === name.toLowerCase())) { warnings.push(`ADMIN_USERS : le nom « ${name} » est déjà utilisé (entrée ignorée).`); continue; }
    if (password.length < MIN_PASSWORD_LEN) warnings.push(`Le mot de passe de « ${name} » fait moins de ${MIN_PASSWORD_LEN} caractères.`);
    accounts.push({ name, password });
  }
  return { accounts, warnings };
}

const h = (s: string): Buffer => crypto.createHash("sha256").update(s).digest();
const safeEqual = (a: string, b: string): boolean => crypto.timingSafeEqual(h(a), h(b));

/**
 * Vérifie un couple (identifiant facultatif, mot de passe). Renvoie le nom du compte ou null.
 * Sans identifiant : seul le mot de passe partagé historique est accepté. Tous les comptes sont comparés à chaque essai
 * (durée constante : on ne devine ni quels comptes existent ni leur mot de passe par le temps de réponse).
 */
export function verifyAdminLogin(accounts: AdminAccount[], user: unknown, password: unknown): string | null {
  if (typeof password !== "string" || password.length === 0 || password.length > 200) return null;
  if (user !== undefined && user !== null && typeof user !== "string") return null;   // identifiant fourni mais illisible : refus
  const wanted = typeof user === "string" && user.trim() ? user.trim().toLowerCase() : null;
  let found: string | null = null;
  for (const a of accounts) {
    const pwOk = safeEqual(password, a.password);
    const nameOk = wanted ? a.name.toLowerCase() === wanted : a.name === "admin";
    if (pwOk && nameOk && found === null) found = a.name;
  }
  return found;
}

// ───────── (ex src/services/adminContext.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// services/adminContext.ts — Identité de l'administrateur connecté, propagée jusqu'au journal d'audit.
export const adminContext = new AsyncLocalStorage<{ user: string }>();
// ═════ fin de la fusion ═════

// ═════ fusionné depuis src/services/totp.ts (limite de 100 fichiers GitHub) ═════
// services/totp.ts — Authentification à deux facteurs (TOTP, RFC 6238 / RFC 4226) SANS dépendance externe. Module PUR (testé avec les vecteurs officiels).
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0; const out: number[] = [];
  for (const c of clean) {
    const i = B32.indexOf(c); if (i < 0) throw new Error("base32 invalide");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function generateSecret(bytes = 20): string { return base32Encode(crypto.randomBytes(bytes)); }

/** Code à `digits` chiffres pour un compteur (HOTP, RFC 4226). */
export function hotp(secret: Buffer, counter: number, digits = 6, algo: "sha1" | "sha256" | "sha512" = "sha1"): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(algo, secret).update(msg).digest();
  const off = h[h.length - 1]! & 15;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}
export function totp(secretB32: string, timeMs = Date.now(), step = 30, digits = 6, algo: "sha1" | "sha256" | "sha512" = "sha1"): string {
  return hotp(base32Decode(secretB32), Math.floor(timeMs / 1000 / step), digits, algo);
}
/** Vérifie un code avec une tolérance de ±`window` pas (dérive d'horloge). Comparaison en temps constant. Renvoie le compteur accepté (anti-rejeu) ou null. */
export function verifyTotp(secretB32: string, code: string, timeMs = Date.now(), window = 1, step = 30): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32); const base = Math.floor(timeMs / 1000 / step);
  let found: number | null = null;
  for (let w = -window; w <= window; w++) {
    const expected = hotp(secret, base + w);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code)) && found === null) found = base + w;
  }
  return found;
}
export function otpauthUri(secretB32: string, account: string, issuer = "AdVision Studio"): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ── Codes de récupération : 10 codes à usage unique, stockés uniquement sous forme de hachage ──
const RC_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // sans 0/O/1/I
export function generateRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const raw = Array.from(crypto.randomBytes(10), b => RC_ALPHABET[b % RC_ALPHABET.length]).join("");
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}
export const normalizeRecoveryCode = (c: string): string => c.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const hashRecoveryCode = (c: string): string => crypto.createHash("sha256").update(normalizeRecoveryCode(c)).digest("hex");
// ═════ fin de la fusion ═════

export const SESSION_TTL_MS = 12 * 60 * 60_000;           // 12 h glissantes
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;                              // par adresse IP (et par défi 2FA)
export const MAX_ATTEMPTS_ACCOUNT = 10;                     // par compte : plus haut que par IP, pour qu'un inconnu ne puisse pas enfermer dehors le vrai administrateur
const limitOf = (k: string): number => (k.startsWith("user:") ? MAX_ATTEMPTS_ACCOUNT : MAX_ATTEMPTS);
export const LOCKOUT_MS = 15 * 60_000;
const TOUCH_EVERY_MS = 60_000;                              // écriture de « dernière activité » au plus 1×/min/session
const CACHE_TTL_MS = 10_000;                                // révocation visible sur une autre instance en ≤ 10 s

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const hashIp = (ip: string) => sha(`ip:${ip}`).slice(0, 24);

// ───────────── Chiffrement du secret TOTP ─────────────
function key(): Buffer {
  const raw = process.env["TWO_FACTOR_KEY"] || process.env["VERIFY_SECRET"];
  if (!raw || raw.length < 16) throw new Error("TWO_FACTOR_KEY (ou VERIFY_SECRET, 16 caractères minimum) est requis pour la double authentification.");
  return crypto.scryptSync(raw, "advision-2fa-v1", 32);
}
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString("base64")).join(".");
}
export function decryptSecret(blob: string): string {
  const [iv, tag, enc] = blob.split(".").map(x => Buffer.from(x ?? "", "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv!); d.setAuthTag(tag!);
  return Buffer.concat([d.update(enc!), d.final()]).toString("utf8");
}

// ───────────── Verrouillage anti-force-brute (persistant, par IP ET par compte) ─────────────
export const attemptKeys = (ip: string, user: string | undefined): string[] => [`ip:${hashIp(ip)}`, ...(user ? [`user:${sha(`u:${user.toLowerCase().slice(0, 40)}`).slice(0, 24)}`] : [])];
export async function lockoutRemainingMs(keys: string[]): Promise<number> {
  let worst = 0; const now = Date.now();
  for (const k of keys) {
    const a = await db.adminLoginAttempt.findUnique({ where: { key: k } });
    if (a && a.resetAt.getTime() > now && a.count >= limitOf(k)) worst = Math.max(worst, a.resetAt.getTime() - now);
  }
  return worst;
}
export async function registerFailure(keys: string[]): Promise<number> {
  let remaining = MAX_ATTEMPTS; const now = Date.now();
  for (const k of keys) {
    const a = await db.adminLoginAttempt.findUnique({ where: { key: k } });
    const live = a && a.resetAt.getTime() > now;
    const count = (live ? a!.count : 0) + 1;
    if (a) await db.adminLoginAttempt.update({ where: { key: k }, data: { count, resetAt: live ? a.resetAt : new Date(now + LOCKOUT_MS) } });
    else await db.adminLoginAttempt.create({ data: { key: k, count, resetAt: new Date(now + LOCKOUT_MS) } });
    remaining = Math.min(remaining, Math.max(0, limitOf(k) - count));
  }
  return remaining;
}
export async function clearFailures(keys: string[]): Promise<void> { await db.adminLoginAttempt.deleteMany({ where: { key: { in: keys } } }); }

// ───────────── Sessions persistantes ─────────────
export interface SessionInfo { id: string; user: string; twoFactor: boolean; expiresAt: Date; createdAt: Date; lastSeenAt: Date }
const cache = new Map<string, { s: SessionInfo; at: number }>();

export async function createSession(user: string, ip: string, twoFactor: boolean): Promise<{ token: string; session: SessionInfo }> {
  const token = crypto.randomBytes(32).toString("hex");
  const row = await db.adminSession.create({ data: { tokenHash: sha(token), user, expiresAt: new Date(Date.now() + SESSION_TTL_MS), ipHash: hashIp(ip), twoFactor } });
  return { token, session: toInfo(row) };
}
const toInfo = (r: { id: string; user: string; twoFactor: boolean; expiresAt: Date; createdAt: Date; lastSeenAt: Date }): SessionInfo => ({ id: r.id, user: r.user, twoFactor: r.twoFactor, expiresAt: r.expiresAt, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt });

/** Renvoie la session valide (non expirée, non révoquée) ou null. Prolonge l'expiration (glissante). */
export async function getSession(token: string): Promise<SessionInfo | null> {
  const h = sha(token); const now = Date.now();
  const hit = cache.get(h);
  if (hit && now - hit.at < CACHE_TTL_MS && hit.s.expiresAt.getTime() > now) return hit.s;
  const row = await db.adminSession.findUnique({ where: { tokenHash: h } });
  if (!row || row.revokedAt || row.expiresAt.getTime() < now) { cache.delete(h); return null; }
  let s = toInfo(row);
  if (now - row.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    const up = await db.adminSession.update({ where: { tokenHash: h }, data: { lastSeenAt: new Date(now), expiresAt: new Date(now + SESSION_TTL_MS) } });
    s = toInfo(up);
  }
  cache.set(h, { s, at: now });
  return s;
}
export async function revokeSessionByToken(token: string): Promise<void> {
  const h = sha(token); cache.delete(h);
  await db.adminSession.updateMany({ where: { tokenHash: h }, data: { revokedAt: new Date() } });
}
export async function revokeSessionById(id: string): Promise<boolean> {
  const row = await db.adminSession.findUnique({ where: { id } });
  if (!row || row.revokedAt) return false;
  cache.clear();
  await db.adminSession.update({ where: { id }, data: { revokedAt: new Date() } });
  return true;
}
export async function revokeOtherSessions(user: string, keepId: string): Promise<number> {
  cache.clear();
  const r = await db.adminSession.updateMany({ where: { user, revokedAt: null, id: { not: keepId } }, data: { revokedAt: new Date() } });
  return r.count;
}
export async function listSessions(): Promise<(SessionInfo & { ipHash: string | null })[]> {
  const rows = await db.adminSession.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" }, take: 100 });
  return rows.map((r: { ipHash: string | null } & Parameters<typeof toInfo>[0]) => ({ ...toInfo(r), ipHash: r.ipHash }));
}
export const clearSessionCache = (): void => cache.clear();

// ───────────── Double authentification ─────────────
export async function twoFactorEnabled(user: string): Promise<boolean> { return !!(await db.adminTwoFactor.findUnique({ where: { user } }))?.enabled; }

/** Démarre l'activation : génère un secret (non actif tant que le code n'est pas confirmé). */
export async function beginSetup(user: string): Promise<{ secret: string; uri: string }> {
  const cur = await db.adminTwoFactor.findUnique({ where: { user } });
  if (cur?.enabled) throw new Error("La double authentification est déjà activée.");
  const secret = generateSecret();
  const data = { secretEnc: encryptSecret(secret), enabled: false, recoveryHashes: "[]", confirmedAt: null, lastStep: null };
  if (cur) await db.adminTwoFactor.update({ where: { user }, data }); else await db.adminTwoFactor.create({ data: { user, ...data } });
  return { secret, uri: otpauthUri(secret, user) };
}
/** Confirme l'activation avec un premier code valide ; renvoie les codes de récupération (affichés UNE seule fois). */
export async function confirmSetup(user: string, code: string): Promise<string[] | null> {
  const row = await db.adminTwoFactor.findUnique({ where: { user } });
  if (!row || row.enabled) return null;
  const step = verifyTotp(decryptSecret(row.secretEnc), code);
  if (step === null) return null;
  const codes = generateRecoveryCodes();
  await db.adminTwoFactor.update({ where: { user }, data: { enabled: true, confirmedAt: new Date(), lastStep: step, recoveryHashes: JSON.stringify(codes.map(hashRecoveryCode)) } });
  return codes;
}
/** Vérifie un code TOTP OU un code de récupération (consommé). */
export async function verifySecondFactor(user: string, input: string): Promise<{ ok: boolean; usedRecovery: boolean }> {
  const row = await db.adminTwoFactor.findUnique({ where: { user } });
  if (!row?.enabled) return { ok: false, usedRecovery: false };
  const code = input.trim();
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(decryptSecret(row.secretEnc), code);
    if (step === null || (row.lastStep != null && step <= row.lastStep)) return { ok: false, usedRecovery: false };   // un code déjà utilisé (rejeu) est refusé
    await db.adminTwoFactor.update({ where: { user }, data: { lastStep: step } });
    return { ok: true, usedRecovery: false };
  }
  const h = hashRecoveryCode(code); const list = JSON.parse(row.recoveryHashes || "[]") as string[];
  const i = list.findIndex(x => x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)));
  if (i < 0) return { ok: false, usedRecovery: false };
  list.splice(i, 1);
  await db.adminTwoFactor.update({ where: { user }, data: { recoveryHashes: JSON.stringify(list) } });
  return { ok: true, usedRecovery: true };
}
export async function disableTwoFactor(user: string): Promise<void> { await db.adminTwoFactor.deleteMany({ where: { user } }); }
export async function regenerateRecovery(user: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await db.adminTwoFactor.update({ where: { user }, data: { recoveryHashes: JSON.stringify(codes.map(hashRecoveryCode)) } });
  return codes;
}
export async function recoveryCodesLeft(user: string): Promise<number> {
  const row = await db.adminTwoFactor.findUnique({ where: { user } });
  return row?.enabled ? (JSON.parse(row.recoveryHashes || "[]") as string[]).length : 0;
}

// ───────────── Défi « mot de passe validé, code 2FA attendu » ─────────────
export async function createChallenge(user: string): Promise<{ id: string; expiresInMs: number }> {
  const c = await db.adminChallenge.create({ data: { user, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
  return { id: c.id, expiresInMs: CHALLENGE_TTL_MS };
}
/** Valide le code ; 5 essais maximum par défi (puis il est détruit). `user` est renvoyé aussi en cas d'échec (pour le verrouillage par compte). */
export async function completeChallenge(id: string, input: string): Promise<{ ok: boolean; user: string | null; usedRecovery?: boolean; reason?: "expired" | "wrong" | "locked" }> {
  const c = await db.adminChallenge.findUnique({ where: { id } });
  if (!c) return { ok: false, user: null, reason: "expired" };
  if (c.expiresAt.getTime() < Date.now()) { await db.adminChallenge.delete({ where: { id } }); return { ok: false, user: c.user, reason: "expired" }; }
  const r = await verifySecondFactor(c.user, input);
  if (r.ok) { await db.adminChallenge.delete({ where: { id } }); return { ok: true, user: c.user, usedRecovery: r.usedRecovery }; }
  const attempts = c.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) { await db.adminChallenge.delete({ where: { id } }); return { ok: false, user: c.user, reason: "locked" }; }
  await db.adminChallenge.update({ where: { id }, data: { attempts } });
  return { ok: false, user: c.user, reason: "wrong" };
}
export async function markSessionTwoFactor(id: string): Promise<void> { cache.clear(); await db.adminSession.update({ where: { id }, data: { twoFactor: true } }); }
/** Secours : ADMIN_2FA_RESET="alice,bob" (variable Render, à retirer ensuite) désactive la 2FA de ces comptes au démarrage. Retourne les comptes réinitialisés. */
export async function applyTwoFactorReset(env: NodeJS.ProcessEnv): Promise<string[]> {
  const names = (env["ADMIN_2FA_RESET"] ?? "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  const done: string[] = [];
  for (const u of names) { const r = await db.adminTwoFactor.deleteMany({ where: { user: u } }); if (r.count) done.push(u); }
  return done;
}

/** Nettoyage périodique : sessions expirées/révoquées anciennes, défis périmés, compteurs d'échecs périmés. */
export async function purgeAdminSecurity(): Promise<{ sessions: number; challenges: number; attempts: number }> {
  const now = new Date(); const old = new Date(Date.now() - 7 * 24 * 3600_000);
  const s = await db.adminSession.deleteMany({ where: { OR: [{ expiresAt: { lt: old } }, { revokedAt: { lt: old } }] } });
  const c = await db.adminChallenge.deleteMany({ where: { expiresAt: { lt: now } } });
  const a = await db.adminLoginAttempt.deleteMany({ where: { resetAt: { lt: now } } });
  return { sessions: s.count, challenges: c.count, attempts: a.count };
}
