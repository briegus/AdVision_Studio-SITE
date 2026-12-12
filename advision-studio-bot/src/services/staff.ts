// services/staff.ts — Rôles du staff : union des rôles « support » (tickets), « modérateurs » et « administrateurs » choisis dans /setup.
// Avant, les sélecteurs « Rôles modérateurs / administrateurs » de /setup étaient enregistrés mais JAMAIS lus par le code.
import type { PrismaClient } from "@prisma/client";

// ═════ fusionné depuis src/services/securityConfig.ts (limite de 100 fichiers GitHub) ═════
// services/securityConfig.ts — Validation STRICTE des réglages de sécurité/modération reçus par l'API (testé dans security.test.ts)
// Rien n'est enregistré tel quel : types vérifiés, nombres bornés, identifiants Discord validés, clés inconnues ignorées.
export const BOOLEAN_KEYS = ["automodEnabled", "antiSpam", "antiLinks", "antiCaps", "antiMentions", "antiRaid", "welcomeEnabled", "leaveEnabled", "starboardEnabled"] as const;
export const NUMBER_RANGES: Record<string, [number, number]> = {
  spamThreshold: [2, 20], spamWindow: [2, 60], capsThreshold: [30, 100], maxMentions: [1, 20],
  raidThreshold: [2, 50], raidWindow: [3, 120], starboardThreshold: [1, 50],
};
export const ROLE_LIST_KEYS = ["adminRoles", "modRoles", "ticketSupportRoles", "automodExempt"] as const;
export const CHANNEL_KEYS = ["logChannel", "modLogChannel", "messageLogChannel", "memberLogChannel", "ticketLogChannel", "ticketCategory", "avisChannel", "servicePanelChannel", "absencePanelChannel"] as const;
export const TEXT_LIMITS: Record<string, number> = { welcomeMessage: 1500, leaveMessage: 1500, starboardEmoji: 64 };

export function sanitizeConfigUpdate(body: unknown): { data: Record<string, unknown>; ignored: string[] } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  const ignored: string[] = [];

  for (const k of BOOLEAN_KEYS) if (k in b) { if (typeof b[k] === "boolean") data[k] = b[k]; else ignored.push(k); }

  for (const [k, [min, max]] of Object.entries(NUMBER_RANGES)) {
    if (!(k in b)) continue;
    const n = Number(b[k]);
    if (!Number.isFinite(n)) { ignored.push(k); continue; }
    data[k] = Math.min(max, Math.max(min, Math.round(n)));              // borné : un seuil absurde ne peut pas désactiver la protection ni la rendre ingérable
  }

  for (const k of ROLE_LIST_KEYS) if (k in b) data[k] = JSON.stringify(parseIds(b[k]).slice(0, 25));

  for (const k of CHANNEL_KEYS) if (k in b) {
    const v = b[k];
    if (v === null || v === "") data[k] = null;
    else if (typeof v === "string" && SNOWFLAKE.test(v)) data[k] = v;
    else ignored.push(k);
  }

  for (const [k, max] of Object.entries(TEXT_LIMITS)) if (k in b) {
    if (typeof b[k] === "string") data[k] = (b[k] as string).slice(0, max); else ignored.push(k);
  }
  return { data, ignored };
}
// ═════ fin de la fusion ═════

import { PermissionFlagsBits } from "discord.js";

const SNOWFLAKE = /^\d{15,25}$/;

/** Accepte une chaîne JSON ('["123"]') ou un tableau ; ne garde que des identifiants Discord valides, sans doublon. */
export function parseIds(raw: unknown): string[] {
  let v: unknown = raw;
  if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string" && SNOWFLAKE.test(x)))];
}

export function collectStaffRoleIds(cfg: { ticketSupportRoles?: string | null; adminRoles?: string | null; modRoles?: string | null } | null | undefined): string[] {
  if (!cfg) return [];
  return [...new Set([...parseIds(cfg.ticketSupportRoles), ...parseIds(cfg.adminRoles), ...parseIds(cfg.modRoles)])];
}

/** Rôles exemptés de la modération automatique : exemptions explicites + modérateurs + administrateurs. */
export function collectExemptRoleIds(cfg: { automodExempt?: string | null; adminRoles?: string | null; modRoles?: string | null } | null | undefined): string[] {
  if (!cfg) return [];
  return [...new Set([...parseIds(cfg.automodExempt), ...parseIds(cfg.adminRoles), ...parseIds(cfg.modRoles)])];
}

export const hasAnyRole = (member: { roles: { cache: { has(id: string): boolean } } }, ids: string[]): boolean => ids.some((r) => member.roles.cache.has(r));

// ═══════════════════════════════════════════════════════════════════════════════
// Garde-fous sur les RÔLES (fonctions pures, testées dans tests/roles.test.ts)
// ═══════════════════════════════════════════════════════════════════════════════

/** Permissions Discord qui rendent un rôle « sensible » : ne jamais l'attribuer automatiquement, et seuls un administrateur ou le propriétaire peuvent l'attribuer à la main. */
export const SENSITIVE_PERMISSIONS: readonly bigint[] = [
  PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageMessages, PermissionFlagsBits.MentionEveryone,
];
export const hasSensitivePermission = (perms: { has(p: bigint): boolean }): boolean => SENSITIVE_PERMISSIONS.some((p) => perms.has(p));

/** Rôles ajoutés / retirés entre deux listes d'identifiants. */
export function diffRoles(oldIds: Iterable<string>, newIds: Iterable<string>): { added: string[]; removed: string[] } {
  const o = new Set(oldIds), n = new Set(newIds);
  return { added: [...n].filter((x) => !o.has(x)), removed: [...o].filter((x) => !n.has(x)) };
}

export interface RoleLike { id: string; position: number; managed: boolean; sensitive: boolean }

/**
 * Contrôle AVANT toute attribution / suppression manuelle de rôle par un membre (le bot agit avec ses propres droits :
 * sans ce contrôle, quiconque a « Gérer les rôles » pourrait donner n'importe quel rôle, y compris ceux de la direction).
 * Renvoie un message d'erreur, ou null si l'opération est permise. Le propriétaire du serveur est exempté des règles de hiérarchie.
 */
export function checkRoleChange(o: {
  guildId: string; ownerId: string; botHighest: number;
  invoker: { id: string; isAdmin: boolean; highest: number };
  target: { id: string; highest: number };
  add: RoleLike[]; remove: RoleLike[];
}): string | null {
  const roles = [...o.add, ...o.remove];
  if (roles.length === 0) return null;
  const owner = o.invoker.id === o.ownerId;
  if (o.target.id === o.ownerId && !owner) return "Le propriétaire du serveur ne peut pas être modifié par un autre membre.";
  if (o.add.length > 0 && o.invoker.id === o.target.id && !owner) return "Vous ne pouvez pas vous attribuer un rôle à vous-même.";
  if (!owner && o.target.id !== o.invoker.id && o.target.highest >= o.invoker.highest) return "Ce membre a un rang supérieur ou égal au vôtre.";
  for (const r of roles) {
    if (r.id === o.guildId) return "Le rôle @everyone ne peut pas être modifié.";
    if (r.managed) return "Ce rôle est géré par une intégration (bot) : il ne peut pas être attribué à la main.";
    if (!owner && r.position >= o.invoker.highest) return "Vous ne pouvez gérer que des rôles situés sous votre rôle le plus haut.";
    if (r.position >= o.botHighest) return "Ce rôle est au même niveau ou au-dessus du rôle du bot : il ne peut pas le gérer.";
  }
  if (o.add.some((r) => r.sensitive) && !owner && !o.invoker.isAdmin) return "Seul un administrateur peut attribuer un rôle qui donne des permissions sensibles.";
  return null;
}

/** Attribution AUTOMATIQUE (rôles de bienvenue, rôles par réaction) : jamais un rôle d'équipe, sensible, géré ou supérieur au bot. */
export function canAutoAssignRole(o: { roleId: string; guildId: string; managed: boolean; position: number; botHighest: number; sensitive: boolean; protectedIds: string[] }): boolean {
  return o.roleId !== o.guildId && !o.managed && o.position < o.botHighest && !o.sensitive && !o.protectedIds.includes(o.roleId);
}

/** Migration vers un nouveau serveur Discord : la table Config n'a qu'UNE ligne (id « main ») et guildId est unique.
 *  Créer « main » pour le nouveau serveur provoquait Prisma P2002 (id). On RATTACHE donc la ligne existante au nouveau serveur
 *  (tous les réglages sont conservés, rien n'est supprimé) ; elle n'est créée que si elle n'existe pas du tout. */
/** Type réel de Prisma : PrismaClient lui-même est accepté (ses méthodes sont génériques, une interface écrite à la main ne l'était pas : TS2345). */
export type ConfigDb = Pick<PrismaClient, "config">;
export async function ensureGuildConfig(db: ConfigDb, guildId: string): Promise<"exists" | "migrated" | "created"> {
  if (await db.config.findUnique({ where: { guildId } })) return "exists";
  const main = await db.config.findUnique({ where: { id: "main" } });
  try {
    if (main) { await db.config.update({ where: { id: "main" }, data: { guildId } }); return "migrated"; }
    await db.config.create({ data: { id: "main", guildId } });
    return "created";
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === "P2002") return "exists";   // un autre démarrage l'a fait entre-temps
    throw e;
  }
}
