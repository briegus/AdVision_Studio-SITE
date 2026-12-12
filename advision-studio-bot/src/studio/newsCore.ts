// ═══════════════════════════════════════════════════════════════════════════════
// studio/newsCore.ts — Règles des actualités synchronisées (module PUR, sans Prisma ni discord.js ; testé par tests/newsCore.test.ts)
//   • états et transitions autorisées            • validation stricte des données reçues
//   • empreinte du contenu et de la requête      • construction du message Discord (données, pas d'objet discord.js)
//   • classement des erreurs Discord             • planification : état voulu vs état appliqué → un seul geste
// Les deux sites (classique, AI) utilisent exactement ces règles ; seule la clé d'API décide de la source.
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";

// ═════ fusionné depuis src/studio/siteKey.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/siteKey.ts — Clés d'API des sites connectés (module PUR : aucun accès base ni Discord, testé par tests/siteKey.test.ts)
// Format : advk_<prefix 10 car.>.<secret 43 car. base64url>. Seul le SHA-256 du secret est stocké ; la clé complète n'est montrée qu'une fois.
// ═══════════════════════════════════════════════════════════════════════════════
export const SCOPES = ["status:read", "news:read", "news:write", "news:publish", "news:archive"] as const;
export type Scope = typeof SCOPES[number];
export const DEFAULT_SCOPES: Scope[] = ["status:read", "news:read", "news:write", "news:publish", "news:archive"];

const PREFIX_RE = /^[a-z0-9]{10}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export const sha256Hex = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = crypto.randomBytes(8).toString("hex").slice(0, 10);          // 10 hex = [a-f0-9]
  const secret = crypto.randomBytes(32).toString("base64url");                  // 43 caractères
  return { key: `advk_${prefix}.${secret}`, prefix, hash: sha256Hex(secret) };
}

/** Extrait préfixe et secret d'un en-tête « Authorization: Bearer advk_… ». Renvoie null si le format est invalide (aucune distinction exploitable). */
export function parseBearer(header: unknown): { prefix: string; secret: string } | null {
  if (typeof header !== "string" || header.length > 120) return null;
  const m = /^Bearer advk_([a-z0-9]{10})\.([A-Za-z0-9_-]{43})$/.exec(header.trim());
  if (!m || !PREFIX_RE.test(m[1]!) || !SECRET_RE.test(m[2]!)) return null;
  return { prefix: m[1]!, secret: m[2]! };
}

/** Comparaison en temps constant du secret présenté avec l'empreinte stockée. */
export function verifySecret(secret: string, storedHash: string): boolean {
  const a = Buffer.from(sha256Hex(secret), "hex");
  const b = Buffer.from(/^[0-9a-f]{64}$/.test(storedHash) ? storedHash : "0".repeat(64), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function parseScopes(json: unknown): Set<Scope> {
  try {
    const v = JSON.parse(String(json ?? "[]"));
    return new Set(Array.isArray(v) ? v.filter((s): s is Scope => (SCOPES as readonly string[]).includes(s)) : []);
  } catch { return new Set(); }
}

/** Une clé est-elle utilisable à cet instant ? (non révoquée, non expirée) */
export function keyUsable(k: { revokedAt: Date | null; expiresAt: Date | null }, now: Date): boolean {
  return !k.revokedAt && (!k.expiresAt || k.expiresAt.getTime() > now.getTime());
}
// ═════ fin de la fusion ═════

// ───────────────────────────── États ─────────────────────────────
export type NewsStatut = "brouillon" | "publie" | "depublie" | "archive";
export type NewsAction = "publish" | "unpublish" | "archive" | "restore";
export const NEWS_ACTIONS: readonly NewsAction[] = ["publish", "unpublish", "archive", "restore"];

const TRANSITIONS: Record<NewsAction, Partial<Record<NewsStatut, NewsStatut>>> = {
  publish:   { brouillon: "publie", depublie: "publie" },
  unpublish: { publie: "depublie" },
  archive:   { brouillon: "archive", publie: "archive", depublie: "archive" },
  restore:   { archive: "depublie" },
};
/** Nouvel état après l'action, ou null si la transition est interdite. */
export const transition = (from: NewsStatut, action: NewsAction): NewsStatut | null => TRANSITIONS[action][from] ?? null;

/** Synchronisation Discord active ? Interrupteur global (variable d'environnement) ET interrupteur du site. */
export const globalSyncEnabled = (env: Record<string, string | undefined> = process.env): boolean => env["NEWS_SYNC_ENABLED"] === "true";

// ───────────────────────────── Validation ─────────────────────────────
export const NEWS_CATEGORIES = ["annonce", "nouveaute", "offre", "info"] as const;
export interface NewsInput {
  externalId: string; titre: string; contenu: string; categorie: string;
  imageUrl: string | null; lien: string | null; lienSource: string | null; pinned: boolean;
}
export interface Issue { field: string; issue: string }
export type Validated<T> = { ok: true; value: T } | { ok: false; details: Issue[] };

export const EXTERNAL_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const CREATE_KEYS = ["externalId", "titre", "contenu", "categorie", "imageUrl", "lien", "lienSource", "pinned", "publish"];
const UPDATE_KEYS = ["externalId", "titre", "contenu", "categorie", "imageUrl", "lien", "lienSource", "pinned"];
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function httpsUrl(v: unknown, field: string, issues: Issue[], hosts: string[] = []): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > 2000 || /\s/.test(v)) { issues.push({ field, issue: "invalid_url" }); return null; }
  let u: URL;
  try { u = new URL(v); } catch { issues.push({ field, issue: "invalid_url" }); return null; }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) { issues.push({ field, issue: "https_required" }); return null; }
  if (hosts.length && !hosts.some(h => u.hostname === h || u.hostname.endsWith("." + h))) { issues.push({ field, issue: "host_not_allowed" }); return null; }
  return u.toString();
}

/** `mode` : "create" accepte `publish` ; "update" n'accepte pas `publish`. Tout champ inconnu est refusé. */
export function validateNewsBody(body: unknown, mode: "create" | "update", opts: { imageHosts?: string[] } = {}): Validated<NewsInput & { publish: boolean }> {
  const issues: Issue[] = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, details: [{ field: "body", issue: "object_required" }] };
  const b = body as Record<string, unknown>;
  const allowed = mode === "create" ? CREATE_KEYS : UPDATE_KEYS;
  for (const k of Object.keys(b)) if (!allowed.includes(k)) issues.push({ field: k, issue: "unknown_field" });

  const text = (field: string, min: number, max: number, required: boolean): string => {
    const v = b[field];
    if (v === undefined || v === null) { if (required) issues.push({ field, issue: "required" }); return ""; }
    if (typeof v !== "string") { issues.push({ field, issue: "string_required" }); return ""; }
    const t = v.trim();
    if (CTRL_RE.test(t)) { issues.push({ field, issue: "control_chars" }); return ""; }
    if (t.length < min) { issues.push({ field, issue: min <= 1 ? "required" : "too_short" }); return ""; }
    if (t.length > max) { issues.push({ field, issue: "too_long" }); return ""; }
    return t;
  };

  let externalId = "";
  if (b["externalId"] === undefined) { if (mode === "create") issues.push({ field: "externalId", issue: "required" }); }
  else if (typeof b["externalId"] !== "string" || !EXTERNAL_ID_RE.test(b["externalId"])) issues.push({ field: "externalId", issue: "invalid_format" });
  else externalId = b["externalId"];

  const titre = text("titre", 3, 150, true);
  const contenu = text("contenu", 1, 4000, true);
  let categorie = "annonce";
  if (b["categorie"] !== undefined) {
    if (typeof b["categorie"] !== "string" || !(NEWS_CATEGORIES as readonly string[]).includes(b["categorie"])) issues.push({ field: "categorie", issue: "invalid_value" });
    else categorie = b["categorie"];
  }
  const imageUrl = httpsUrl(b["imageUrl"], "imageUrl", issues, opts.imageHosts);
  const lien = httpsUrl(b["lien"], "lien", issues);
  const lienSource = httpsUrl(b["lienSource"], "lienSource", issues);
  let pinned = false;
  if (b["pinned"] !== undefined) { if (typeof b["pinned"] !== "boolean") issues.push({ field: "pinned", issue: "boolean_required" }); else pinned = b["pinned"]; }
  let publish = false;
  if (mode === "create" && b["publish"] !== undefined) { if (typeof b["publish"] !== "boolean") issues.push({ field: "publish", issue: "boolean_required" }); else publish = b["publish"]; }

  if (issues.length) return { ok: false, details: issues };
  return { ok: true, value: { externalId, titre, contenu, categorie, imageUrl, lien, lienSource, pinned, publish } };
}

// ───────────────────────────── Empreintes ─────────────────────────────
export const sha256 = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");
/** Change si et seulement si le message Discord ou l'affichage du site doit changer. */
export const newsContentHash = (n: Pick<NewsInput, "titre" | "contenu" | "categorie" | "imageUrl" | "lien" | "lienSource" | "pinned">): string =>
  sha256(JSON.stringify([n.titre, n.contenu, n.categorie, n.imageUrl, n.lien, n.lienSource, n.pinned]));
export const requestHash = (method: string, path: string, body: unknown): string => sha256(`${method}\n${path}\n${JSON.stringify(body ?? null)}`);
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,80}$/;

// ───────────────────────────── Message Discord (données pures) ─────────────────────────────
export type NewsMark = "live" | "retired" | "archived";
export interface EmbedData {
  title: string; description: string; color: number; url?: string; image?: { url: string }; footer: { text: string };
}
export interface NewsView { titre: string; contenu: string; categorie: string; imageUrl: string | null; lien: string | null }
export interface DiscordNewsCfg { embedColor: number | null; footerText: string | null }
export const REF_PREFIX = "ref:";
export const CATEGORY_LABEL: Record<string, string> = { annonce: "Annonce", nouveaute: "Nouveauté", offre: "Offre", info: "Info" };
const DEFAULT_COLOR = 0xC0C0C0;   // argent (identité noir / blanc / argent)

export function buildEmbedData(n: NewsView, cfg: DiscordNewsCfg, diffusionId: string, mark: NewsMark = "live"): EmbedData {
  const label = mark === "retired" ? "Retirée" : mark === "archived" ? "Archivée" : (CATEGORY_LABEL[n.categorie] ?? "Annonce");
  const footer = [cfg.footerText?.trim() || null, label, `${REF_PREFIX}${diffusionId}`].filter(Boolean).join(" • ").slice(0, 2048);
  const e: EmbedData = {
    title: (mark === "live" ? n.titre : `${n.titre}`).slice(0, 256),
    description: (mark === "live" ? n.contenu : `*${label} — ce contenu n'est plus d'actualité.*\n\n${n.contenu}`).slice(0, 4096),
    color: mark === "live" ? (cfg.embedColor ?? DEFAULT_COLOR) : 0x808080,
    footer: { text: footer },
  };
  if (n.lien && mark === "live") e.url = n.lien;
  if (n.imageUrl && mark === "live") e.image = { url: n.imageUrl };
  return e;
}
/** Retrouve la référence de diffusion écrite dans le pied de page d'un message (reprise après crash entre l'envoi et l'écriture en base). */
export const extractRef = (footerText: string | null | undefined): string | null => {
  const m = footerText ? new RegExp(`${REF_PREFIX}([A-Za-z0-9]{8,40})\\s*$`).exec(footerText) : null;
  return m ? m[1]! : null;
};

// ───────────────────────────── Erreurs Discord ─────────────────────────────
export type ErrKind = "transient" | "permanent" | "message_gone";
export interface ClassifiedError { kind: ErrKind; code: string | null; message: string }
const PERMANENT_CODES = new Set([10003, 10004, 50001, 50013, 50005, 50035, 50007, 10013, 30005, 160002]);

export function classifyDiscordError(e: unknown): ClassifiedError {
  const x = (e ?? {}) as { code?: unknown; status?: unknown; message?: unknown; name?: unknown };
  const message = String(x.message ?? "erreur inconnue").slice(0, 300);
  const code = typeof x.code === "number" ? x.code : null;
  const status = typeof x.status === "number" ? x.status : null;
  if (code === 10008) return { kind: "message_gone", code: "10008", message };
  if (code !== null && PERMANENT_CODES.has(code)) return { kind: "permanent", code: String(code), message };
  if (status === 429 || (status !== null && status >= 500)) return { kind: "transient", code: code === null ? String(status) : String(code), message };
  if (status !== null && status >= 400) return { kind: "permanent", code: code === null ? String(status) : String(code), message };
  return { kind: "transient", code: typeof x.code === "string" ? x.code : null, message };   // réseau, délai dépassé, inconnu : on réessaie
}

export const MAX_ATTEMPTS = 8;
/** Délai avant la tentative suivante après `attempts` échecs : 30 s, 1 min, 2 min… plafonné à 30 min. */
export const retryDelayMs = (attempts: number): number => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
export const STALE_LOCK_MS = 10 * 60_000;
export const NEVER = new Date("2999-01-01T00:00:00.000Z");

// ───────────────────────────── Planification ─────────────────────────────
export type DiffState = "pending" | "sent" | "retracted" | "archived";
export interface Desired { statut: NewsStatut; hash: string }
export interface Applied { state: DiffState; messageId: string | null; appliedHash: string | null }
export interface Modes { unpublishMode: string; archiveMode: string }
export type SyncOp = "none" | "send" | "edit" | "delete" | "mark_retired" | "mark_archived";
export interface SyncPlan { op: SyncOp; nextState: DiffState; keepsMessage: boolean }

/** Un seul geste à faire pour passer de l'état appliqué à l'état voulu. `op: "none"` avec nextState égal à l'état courant = rien à faire. */
export function planSync(d: Desired, a: Applied, m: Modes): SyncPlan {
  const hasMsg = !!a.messageId;
  switch (d.statut) {
    case "publie":
      if (a.state === "sent" && hasMsg && a.appliedHash === d.hash) return { op: "none", nextState: "sent", keepsMessage: true };
      return hasMsg ? { op: "edit", nextState: "sent", keepsMessage: true } : { op: "send", nextState: "sent", keepsMessage: true };
    case "depublie":
      if (a.state === "retracted" || a.state === "pending") return { op: "none", nextState: a.state === "pending" ? "pending" : "retracted", keepsMessage: hasMsg };
      if (!hasMsg) return { op: "none", nextState: "retracted", keepsMessage: false };
      return m.unpublishMode === "mark"
        ? { op: "mark_retired", nextState: "retracted", keepsMessage: true }
        : { op: "delete", nextState: "retracted", keepsMessage: false };
    case "archive":
      if (a.state === "archived") return { op: "none", nextState: "archived", keepsMessage: hasMsg };
      if (!hasMsg) return { op: "none", nextState: "archived", keepsMessage: false };
      return m.archiveMode === "delete" ? { op: "delete", nextState: "archived", keepsMessage: false } : { op: "mark_archived", nextState: "archived", keepsMessage: true };
    case "brouillon":
      return hasMsg ? { op: "delete", nextState: "pending", keepsMessage: false } : { op: "none", nextState: "pending", keepsMessage: false };
  }
}
export const isNoop = (p: SyncPlan, a: Applied): boolean => p.op === "none" && p.nextState === a.state;

/** Statut de synchronisation présenté à l'API. */
export type SyncStatus = "disabled" | "config_incomplete" | "pending" | "retrying" | "failed" | "synced";
export function syncStatus(x: {
  globalEnabled: boolean; sourceEnabled: boolean; hasChannel: boolean;
  diffusion: { targetVersion: number; appliedVersion: number; permanent: boolean; attempts: number; lastError: string | null } | null;
}): SyncStatus {
  if (!x.globalEnabled || !x.sourceEnabled) return "disabled";
  if (!x.hasChannel && !x.diffusion) return "config_incomplete";
  const d = x.diffusion;
  if (!d) return "pending";
  if (d.permanent) return "failed";
  if (d.lastError && d.attempts > 0) return "retrying";
  return d.appliedVersion >= d.targetVersion ? "synced" : "pending";
}
