// ═══════════════════════════════════════════════════════════════════════════════
// studio/channelRegistry.ts — REGISTRE CENTRAL des salons du bot (SANS Prisma ni Discord → testé)
//
// Une seule liste décrit chaque « rôle » de salon (annonces, avis, notifications, logs, destinations de tickets…) :
// où il est stocké (Config ou StudioSetting), quel type de salon il faut, et — quand c'est possible — les mots qui
// permettent de le DÉTECTER automatiquement (indépendamment de la police, des accents, des emojis : voir utils/channelName.ts).
//
// Règles :
//  • la sélection MANUELLE est toujours prioritaire sur la détection ;
//  • si le salon choisi n'existe plus, le bot retombe sur la détection (statut « deleted » signalé dans l'administration) ;
//  • aucune création de salon ici : le registre ne fait que lire / enregistrer des identifiants.
// L'administration du site (onglet Salons) et /setup écrivent aux MÊMES endroits : un changement fait d'un côté est vu de l'autre.
// ═══════════════════════════════════════════════════════════════════════════════
import { matchScore, compareCandidates, PANEL_WORDS } from "../utils/channelName.js";

export type ChannelKind = "text" | "forum" | "textOrForum" | "category";
export type ChannelGroup = "studio" | "vitrine" | "tickets" | "journaux";
export type ChannelStore = "settings" | "config" | "destination";

export interface ChannelRoleDef {
  key: string; label: string; group: ChannelGroup; kind: ChannelKind; usage: string;
  store: ChannelStore; field: string; keywords: readonly string[];
}

/** Mots de détection partagés avec les modules du bot (une seule source : les modules importent ces listes). */
export const CHANNEL_KEYWORDS = {
  annonces: ["annonce"],
  notify: ["notification", "demande", "staff"],
  absences: ["absence"],
  avis: ["avis", "review", "temoignage"],
  realisations: ["realisation", "portfolio", "work"],
} as const;

export const CHANNEL_ROLES: ChannelRoleDef[] = [
  { key: "notify", label: "Notifications du studio", group: "studio", kind: "text", store: "settings", field: "notifyChannelId",
    usage: "Nouvelles demandes (site et Discord), devis, tickets ouverts/fermés, avis à modérer, erreurs, récapitulatif.", keywords: CHANNEL_KEYWORDS.notify },
  { key: "absences", label: "Absences du staff", group: "studio", kind: "textOrForum", store: "settings", field: "absencesChannelId",
    usage: "Forum (ou salon) où chaque absence devient un post.", keywords: CHANNEL_KEYWORDS.absences },
  { key: "absencePanel", label: "Panel des absences", group: "studio", kind: "text", store: "config", field: "absencePanelChannel",
    usage: "Salon du panel « Déclarer une absence ».", keywords: [...PANEL_WORDS.absences] },
  { key: "ticketLog", label: "Journal des tickets", group: "tickets", kind: "text", store: "config", field: "ticketLogChannel",
    usage: "Transcriptions et journal de fermeture des tickets.", keywords: [] },
  { key: "ticketCategory", label: "Catégorie Discord des tickets (par défaut)", group: "tickets", kind: "category", store: "config", field: "ticketCategory",
    usage: "Où sont créés les salons de tickets quand aucune destination spécifique n'est choisie.", keywords: [] },
  { key: "annonces", label: "Annonces", group: "vitrine", kind: "text", store: "settings", field: "annoncesChannelId",
    usage: "Reçoit chaque annonce publiée avec /annonce (elle apparaît aussi sur le site).", keywords: CHANNEL_KEYWORDS.annonces },
  { key: "avis", label: "Avis clients publiés", group: "vitrine", kind: "textOrForum", store: "config", field: "avisChannel",
    usage: "Avis approuvés par la modération (ils apparaissent aussi sur le site).", keywords: CHANNEL_KEYWORDS.avis },
  { key: "realisations", label: "Réalisations", group: "vitrine", kind: "textOrForum", store: "settings", field: "realisationsChannelId",
    usage: "Forum (ou salon) où chaque réalisation est publiée.", keywords: CHANNEL_KEYWORDS.realisations },
  { key: "servicePanel", label: "Panel de prise de service", group: "studio", kind: "text", store: "config", field: "servicePanelChannel",
    usage: "Salon du panel « Commencer / Terminer mon service » (réservé à l'équipe).", keywords: [...PANEL_WORDS.service] },
  { key: "log", label: "Logs généraux", group: "journaux", kind: "text", store: "config", field: "logChannel",
    usage: "Journal général du bot.", keywords: [] },
  { key: "modlog", label: "Journal de modération", group: "journaux", kind: "text", store: "config", field: "modLogChannel",
    usage: "Avertissements, exclusions, bannissements.", keywords: [] },
  { key: "messagelog", label: "Journal des messages", group: "journaux", kind: "text", store: "config", field: "messageLogChannel",
    usage: "Messages modifiés ou supprimés.", keywords: [] },
  { key: "memberlog", label: "Journal des membres", group: "journaux", kind: "text", store: "config", field: "memberLogChannel",
    usage: "Arrivées, départs, rôles sensibles. À réserver à la direction.", keywords: [] },
];

/** Une destination (catégorie Discord) par catégorie de ticket : demande de pub, montage, logo, Discord, devis, recrutement… */
export const DEST_PREFIX = "dest:";
export function destinationRoles(categories: { id: string; label: string }[]): ChannelRoleDef[] {
  return categories.map(c => ({
    key: `${DEST_PREFIX}${c.id}`, label: `Tickets « ${c.label} »`, group: "tickets" as const, kind: "category" as const, store: "destination" as const, field: c.id,
    usage: "Catégorie Discord où sont créés les tickets de ce type (sinon : catégorie par défaut).", keywords: [],
  }));
}

export interface ChannelLite { id: string; name: string; type: "text" | "forum" | "category" | "other" }

export const SNOWFLAKE = /^\d{15,25}$/;
const kindOk = (k: ChannelKind, t: ChannelLite["type"]): boolean =>
  k === "text" ? t === "text" : k === "forum" ? t === "forum" : k === "category" ? t === "category" : (t === "text" || t === "forum");

export type RoleStatus = "manual" | "auto" | "ambiguous" | "missing" | "deleted" | "wrong_type";
export interface RoleResolution {
  status: RoleStatus;
  manual: ChannelLite | null;
  detected: ChannelLite[];
  effective: { id: string; name: string; source: "manual" | "auto" } | null;
}

/** Salons du serveur dont le nom correspond aux mots du rôle (jamais de salon d'un mauvais type). */
export function detect(def: ChannelRoleDef, channels: ChannelLite[]): ChannelLite[] {
  if (!def.keywords.length) return [];
  return channels.filter(c => kindOk(def.kind, c.type) && matchScore(c.name, ...def.keywords) > 0).sort((a, b) => compareCandidates(a.name, b.name, [...def.keywords]));
}

/** Résolution d'un rôle : la sélection manuelle valide gagne ; sinon détection automatique ; sinon « missing ». */
export function resolveRole(def: ChannelRoleDef, manualId: string | null, channels: ChannelLite[]): RoleResolution {
  const detected = detect(def, channels);
  const auto = detected[0] ? { id: detected[0].id, name: detected[0].name, source: "auto" as const } : null;
  if (manualId) {
    const m = channels.find(c => c.id === manualId) ?? null;
    if (!m) return { status: "deleted", manual: null, detected, effective: auto };
    if (!kindOk(def.kind, m.type)) return { status: "wrong_type", manual: m, detected, effective: auto };
    return { status: "manual", manual: m, detected, effective: { id: m.id, name: m.name, source: "manual" } };
  }
  return { status: detected.length > 1 ? "ambiguous" : detected.length === 1 ? "auto" : "missing", manual: null, detected, effective: auto };
}

export function validateAssignment(def: ChannelRoleDef, id: string, channels: ChannelLite[]): { ok: true } | { ok: false; reason: "invalid_id" | "unknown_channel" | "wrong_type" } {
  if (!SNOWFLAKE.test(id)) return { ok: false, reason: "invalid_id" };
  const c = channels.find(x => x.id === id);
  if (!c) return { ok: false, reason: "unknown_channel" };
  return kindOk(def.kind, c.type) ? { ok: true } : { ok: false, reason: "wrong_type" };
}

export interface ChannelPlan {
  config: Record<string, string | null>;
  settings: Record<string, string | string[] | null>;
  destinations: Record<string, string | null>;
  saved: string[];
  ignored: { key: string; reason: string }[];
}

/**
 * Transforme la demande d'enregistrement de l'administration en modifications à appliquer.
 * Tout est validé : clé connue, identifiant Discord, salon existant dans CE serveur, bon type. Le reste est ignoré avec sa raison.
 * `null` ou chaîne vide = retour à la détection automatique.
 */
export function planChannelUpdate(
  body: unknown,
  ctx: { channels: ChannelLite[]; roleIds: Set<string>; categories: { id: string; label: string }[] },
): ChannelPlan {
  const plan: ChannelPlan = { config: {}, settings: {}, destinations: {}, saved: [], ignored: [] };
  const b = (body && typeof body === "object" ? body : {}) as { channels?: unknown; staffRoles?: unknown };
  const defs = [...CHANNEL_ROLES, ...destinationRoles(ctx.categories)];

  const ch = (b.channels && typeof b.channels === "object" ? b.channels : {}) as Record<string, unknown>;
  for (const [key, v] of Object.entries(ch)) {
    const def = defs.find(d => d.key === key);
    if (!def) { plan.ignored.push({ key, reason: "unknown_key" }); continue; }
    let value: string | null;
    if (v === null || v === "") value = null;
    else if (typeof v === "string") {
      const r = validateAssignment(def, v, ctx.channels);
      if (!r.ok) { plan.ignored.push({ key, reason: r.reason }); continue; }
      value = v;
    } else { plan.ignored.push({ key, reason: "invalid_id" }); continue; }
    if (def.store === "config") plan.config[def.field] = value;
    else if (def.store === "settings") plan.settings[def.field] = value;
    else plan.destinations[def.field] = value;
    plan.saved.push(key);
  }

  const sr = (b.staffRoles && typeof b.staffRoles === "object" ? b.staffRoles : {}) as Record<string, unknown>;
  const roleOk = (x: unknown): x is string => typeof x === "string" && SNOWFLAKE.test(x) && ctx.roleIds.has(x);
  if ("notifyRoleId" in sr) {
    const v = sr["notifyRoleId"];
    if (v === null || v === "") { plan.settings["notifyRoleId"] = null; plan.saved.push("notifyRoleId"); }
    else if (roleOk(v)) { plan.settings["notifyRoleId"] = v; plan.saved.push("notifyRoleId"); }
    else plan.ignored.push({ key: "notifyRoleId", reason: "unknown_role" });
  }
  for (const k of ["absenceManagerRoleIds", "ticketSupportRoles"] as const) {
    if (!(k in sr)) continue;
    const v = sr[k];
    if (!Array.isArray(v)) { plan.ignored.push({ key: k, reason: "invalid_list" }); continue; }
    const ids = [...new Set(v.filter(roleOk))].slice(0, 25);
    if (k === "ticketSupportRoles") plan.config[k] = JSON.stringify(ids);
    else plan.settings[k] = ids;
    plan.saved.push(k);
  }
  return plan;
}
