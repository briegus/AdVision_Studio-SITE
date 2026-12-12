// ═══════════════════════════════════════════════════════════════════════════════
// helpers.ts — Utilitaires globaux V3
//
// AJOUTS :
//  • RateLimiter in-memory par clé (anti-flood boutons/commandes)
//  • safeReply / safeEdit : wrappers qui absorbent les erreurs Unknown Interaction
//  • isStaffMember() : helper centralisé vérification staff (évite la duplication)
//  • Cooldown refait avec Map + nettoyage automatique (anti memory-leak)
// ═══════════════════════════════════════════════════════════════════════════════

import { collectStaffRoleIds } from "../services/staff.js";
import {
  EmbedBuilder,
  MessageFlags,
  type ColorResolvable,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type AnySelectMenuInteraction,
  type ModalSubmitInteraction,
  type GuildMember,
  type PermissionsBitField,
  PermissionFlagsBits,
} from "discord.js";
import { getCachedConfig } from "../services/database.js";

// ═══════════════════════════════════════════════════════════════════════════════
// COULEURS & EMBEDS
// ═══════════════════════════════════════════════════════════════════════════════
/** Logo d'AdVision Studio — utilisé dans les embeds publics (remplaçable via BOT_LOGO_URL ou public/logo-full.jpg) */
const SELF_URL = process.env["RENDER_EXTERNAL_URL"] || process.env["SELF_PING_URL"] || "";
export const BOT_LOGO  = process.env["BOT_LOGO_URL"] || (SELF_URL ? `${SELF_URL}/public/logo-full.jpg` : "https://placehold.co/512x512/0A0A0B/C9CDD4.png?text=AdVision");
/** Même image par défaut pour les embeds tickets (peut être changé indépendamment) */
export const BOT_THUMB = BOT_LOGO;

export const COLORS = {
  green:  0xC9CDD4 as ColorResolvable, // argent — couleur "succès"/marque principale
  gold:   0xF2F2F2 as ColorResolvable, // blanc — accent secondaire
  red:    0xC0433A as ColorResolvable,
  blue:   0x9AA0AA as ColorResolvable, // acier
  orange: 0xC7861A as ColorResolvable,
  gray:   0x8A93A0 as ColorResolvable,
  yellow: 0xD9A23D as ColorResolvable,
  dark:   0x0A0A0B as ColorResolvable,
};

export const em = {
  ok:      (d: string) => new EmbedBuilder().setColor(COLORS.green) .setDescription(d).setTimestamp(),
  err:     (d: string) => new EmbedBuilder().setColor(COLORS.red)   .setDescription(d).setTimestamp(),
  warn:    (d: string) => new EmbedBuilder().setColor(COLORS.yellow).setDescription(d).setTimestamp(),
  info:    (t: string, d: string) => new EmbedBuilder().setColor(COLORS.blue).setTitle(t).setDescription(d).setTimestamp(),
  loading: (d: string) => new EmbedBuilder().setColor(COLORS.gold).setDescription(d),
};

// ═══════════════════════════════════════════════════════════════════════════════
// SAFE REPLY / EDIT — absorbe "Unknown Interaction" (expire après 3s Discord)
// ═══════════════════════════════════════════════════════════════════════════════
type AnyInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | AnySelectMenuInteraction
  | ModalSubmitInteraction;

export async function safeReply(
  i:    AnyInteraction,
  opts: Parameters<typeof i.reply>[0],
): Promise<void> {
  try {
    if (i.replied || i.deferred) {
      await i.editReply(opts as Parameters<typeof i.editReply>[0]).catch(() => {});
    } else {
      await i.reply(opts as Parameters<typeof i.reply>[0]).catch(() => {});
    }
  } catch { /* Interaction expirée = silencieux */ }
}

export async function safeEdit(
  i:    AnyInteraction,
  opts: Parameters<typeof i.editReply>[0],
): Promise<void> {
  try {
    await i.editReply(opts as Parameters<typeof i.editReply>[0]).catch(() => {});
  } catch { /* Silencieux */ }
}

export async function safeEphemeral(
  i:    AnyInteraction,
  text: string,
  ok = true,
): Promise<void> {
  const embed = ok ? em.ok(text) : em.err(text);
  await safeReply(i, { embeds: [embed], flags: MessageFlags.Ephemeral });
}

// ═══════════════════════════════════════════════════════════════════════════════
// SÉCURITÉ — vérification staff centralisée
// ═══════════════════════════════════════════════════════════════════════════════
/**
 * Vérifie si un membre est staff.
 * Ordre de priorité :
 *   1. ManageChannels (admins Discord)
 *   2. Rôles du panel spécifique (si fourni)
 *   3. ticketSupportRoles globaux (config DB)
 */
export async function isStaffMember(
  member:          GuildMember | null | undefined,
  permissions:     Readonly<PermissionsBitField> | null | undefined,
  panelRolesJson?: string,
): Promise<boolean> {
  if (!member) return false;

  // Admin Discord = toujours staff
  if (permissions?.has(PermissionFlagsBits.ManageChannels)) return true;

  // Rôles du panel spécifique (plus restrictif)
  if (panelRolesJson) {
    const panelRoles = safeJsonParse<string[]>(panelRolesJson, []);
    if (panelRoles.length > 0 && panelRoles.some(r => member.roles.cache.has(r))) return true;
  }

  // Rôles staff globaux (config serveur)
  // (support tickets + rôles modérateurs + rôles administrateurs choisis dans /setup — ces deux derniers étaient ignorés avant)
  const cfg = await getCachedConfig();
  return collectStaffRoleIds(cfg).some(r => member.roles.cache.has(r));
}

// ═══════════════════════════════════════════════════════════════════════════════
// COOLDOWNS — Map + nettoyage automatique (évite le memory-leak sur longue durée)
// ═══════════════════════════════════════════════════════════════════════════════
const _cdMap     = new Map<string, number>();
let   _cdCleanTs = Date.now();

export function checkCooldown(key: string, secs: number): number {
  const now = Date.now();

  // Nettoyage toutes les 5 minutes
  if (now - _cdCleanTs > 5 * 60_000) {
    for (const [k, exp] of _cdMap) { if (exp < now) _cdMap.delete(k); }
    _cdCleanTs = now;
  }

  const exp = _cdMap.get(key) ?? 0;
  if (now < exp) return Math.ceil((exp - now) / 1000);
  _cdMap.set(key, now + secs * 1_000);
  return 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
// RATE LIMITER — pour les boutons (anti-spam clic)
// Usage : if (rateLimit("sondage:" + userId, 2)) return; // max 1 clic / 2s
// ═══════════════════════════════════════════════════════════════════════════════
const _rlMap = new Map<string, number>();

export function rateLimit(key: string, windowMs = 1_000): boolean {
  const now = Date.now();
  const exp = _rlMap.get(key) ?? 0;
  if (now < exp) return true; // bloqué
  _rlMap.set(key, now + windowMs);
  return false; // autorisé
}

// ═══════════════════════════════════════════════════════════════════════════════
// PARSEURS & FORMATTERS
// ═══════════════════════════════════════════════════════════════════════════════
export function safeJsonParse<T>(s: string, fallback: T): T {
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

/** Alias de safeJsonParse pour compatibilité */
export const parseJson = safeJsonParse;

export function parseDuration(s: string): number | null {
  const units: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const re    = /(\d+)\s*([smhdw])/gi;
  let total   = 0, ok = false;
  let x: RegExpExecArray | null;
  while ((x = re.exec(s)) !== null) {
    total += parseInt(x[1]!) * (units[x[2]!.toLowerCase()] ?? 0);
    ok = true;
  }
  return ok ? total : null;
}

export const num = (n: number) => n.toLocaleString("fr-FR");

export function dur(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}j ${h % 24}h ${m % 60}min`;
  if (h > 0) return `${h}h ${m % 60}min`;
  if (m > 0) return `${m}min ${s % 60}s`;
  return `${s}s`;
}

export function timeDiff(a: Date, b: Date): string { return dur(b.getTime() - a.getTime()); }
export function tsR(d: Date): string { return `<t:${Math.floor(d.getTime() / 1000)}:R>`; }
export function tsD(d: Date): string { return `<t:${Math.floor(d.getTime() / 1000)}:D>`; }

export function progressBar(step: number, total: number, width = 8): string {
  const ratio  = total > 0 ? step / total : 0;
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)));
  return `\`${"▓".repeat(filled)}${"░".repeat(width - filled)}\`  **Étape ${step}/${total}**`;
}

export function sessionExpiry(ms: number): string {
  return `<t:${Math.floor((Date.now() + ms) / 1000)}:R>`;
}

export const MEDALS = ["🥇", "🥈", "🥉"];

export const PRIORITY_LABEL: Record<string, string> = {
  low:    "🟢 Faible",
  normal: "🟡 Normal",
  high:   "🟠 Élevé",
  urgent: "🔴 Urgent",
};

export const STATUS_LABEL: Record<string, string> = {
  open:        "🟢 Ouvert",
  claimed:     "✋ En cours",
  in_progress: "⚙️ En traitement",
  delivered:   "📦 Livré",
  refused:     "❌ Refusé",
  resolved:    "✅ Résolu",
  unresolved:  "❌ Non résolu",
  accepted:    "✅ Accepté",
  pending:     "⏳ En attente",
  closed:      "🔒 Fermé",
};

export const STATUS_EMOJI   = STATUS_LABEL;
export const PRIORITY_EMOJI = PRIORITY_LABEL;

export function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 3) + "…" : s;
}

/** Valide qu'une string est une URL https valide */
export function isValidHttpsUrl(s: string | null | undefined): boolean {
  if (!s) return false;
  try { return new URL(s).protocol === "https:"; } catch { return false; }
}
