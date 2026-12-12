// ═══════════════════════════════════════════════════════════════════════════════
// studio/notify.ts — Notifications configurables vers un salon Discord.
//  • salon : réglage studio, sinon salon de logs de la config du bot
//  • aucune mention @everyone/@here ; un rôle optionnel n'est mentionné QUE pour les demandes
//  • anti-doublon : même clé ignorée pendant 60 s
//  • retourne true uniquement si Discord a réellement accepté le message
// ═══════════════════════════════════════════════════════════════════════════════
import { db } from "../services/database.js";
import { COLORS, BOT_LOGO } from "../utils/helpers.js";
import { getSettings, type NotifyEvent } from "./settings.js";
import { channelNameMatches, isTextLikeType } from "../utils/channelName.js";
import { CHANNEL_KEYWORDS } from "./channelRegistry.js";
import { mailerConfigured, sendMail } from "../services/mailer.js";
import { extractEmail, isMailedStatut, statusMail, type Lang } from "./mailRetry.js";
import { adminContext } from "../services/adminSecurity.js";

// ═════ fusionné depuis src/studio/audit.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/audit.ts — Journal d'audit. Ne journalise JAMAIS de secret : les champs
// sensibles (token, password, secret, key) sont masqués avant écriture.
// ═══════════════════════════════════════════════════════════════════════════════
const SENSITIVE = /(token|password|passwd|secret|api[_-]?key|authorization)\s*[:=]\s*\S+/gi;
export const redact = (s: string): string => s.replace(SENSITIVE, "$1=[masqué]");

export type AuditType = "serveur" | "demande" | "projet" | "ticket" | "avis" | "realisation" | "annonce" | "config" | "erreur" | "catalogue";

/** Écrit une ligne d'audit. Retourne false (et logue) en cas d'échec — ne lève jamais. */
export async function logAudit(e: {
  action: string; objetType: AuditType; objetId?: string | null; auteur?: string | null; details?: string | null;
}): Promise<boolean> {
  try {
    await db.auditLog.create({ data: {
      action: e.action.slice(0, 120), objetType: e.objetType, objetId: e.objetId ?? null,
      auteur: adminContext.getStore() ? `${adminContext.getStore()!.user} (site)` : (e.auteur ?? "systeme"), details: e.details ? redact(e.details).slice(0, 1000) : null,
    } });
    return true;
  } catch (err) {
    console.error("[AUDIT] écriture impossible :", err instanceof Error ? err.message : err);
    return false;
  }
}
// ═════ fin de la fusion ═════

import { ChannelType, EmbedBuilder, type ActionRowBuilder, type ButtonBuilder, type Client, type TextChannel } from "discord.js";









const recent = new Map<string, number>();
const DEDUPE_MS = 60_000;

let warnedNoChannel = false;
/**
 * Salon des notifications, dans l'ordre : réglage « notifyChannelId » → salon de logs du bot → variable NOTIFY_CHANNEL_ID
 * → premier salon texte dont le nom contient « notification », « demande » ou « staff ».
 * `via` sert au diagnostic (onglet État du panel admin du site).
 */
export async function resolveNotifyChannel(client: Client): Promise<{ channel: TextChannel | null; via: string }> {
  const st = await getSettings();
  const tryId = async (id: string | null | undefined, via: string) => {
    if (!id) return null;
    const ch = await client.channels.fetch(id).catch(() => null);
    return ch && isTextLikeType(ch.type) ? { channel: ch as TextChannel, via } : null;
  };
  const a = await tryId(st.notifyChannelId, "réglage du panel admin"); if (a) return a;
  const b = await tryId((await db.config.findFirst().catch(() => null))?.logChannel, "salon de logs du bot"); if (b) return b;
  const c = await tryId(process.env["NOTIFY_CHANNEL_ID"], "variable NOTIFY_CHANNEL_ID"); if (c) return c;
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const byName = guild?.channels.cache.find(ch => isTextLikeType(ch.type) && channelNameMatches(ch.name, ...CHANNEL_KEYWORDS.notify)) as TextChannel | undefined;
  if (byName) return { channel: byName, via: `détecté par son nom (#${byName.name})` };
  return { channel: null, via: "AUCUN salon trouvé" };
}

export async function notifyStudio(client: Client, event: NotifyEvent, o: {
  title: string; description: string; fields?: { name: string; value: string; inline?: boolean }[];
  dedupeKey?: string; color?: number; components?: ActionRowBuilder<ButtonBuilder>[];
}): Promise<boolean> {
  try {
    const st = await getSettings();
    if (!st.notifyEvents[event]) return false;

    const key = `${event}:${o.dedupeKey ?? o.title}`;
    const now = Date.now();
    for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k);
    if (recent.has(key)) return false;

    const { channel: ch } = await resolveNotifyChannel(client);
    if (!ch) {
      if (!warnedNoChannel) {
        warnedNoChannel = true;
        console.error("[NOTIFY] ❌ AUCUN salon de notifications : les demandes et avis ne sont PAS envoyés sur Discord. Choisissez-le dans Admin du site → Salons, ou définissez NOTIFY_CHANNEL_ID.");
      }
      return false;
    }

    const e = new EmbedBuilder().setColor(o.color ?? COLORS.green).setAuthor({ name: "AdVision Studio • Notification", iconURL: BOT_LOGO })
      .setTitle(o.title.slice(0, 256)).setDescription(o.description.slice(0, 3500)).setTimestamp();
    if (o.fields?.length) e.addFields(o.fields.slice(0, 10).map(f => ({ name: f.name.slice(0, 256), value: (f.value || "—").slice(0, 1000), inline: f.inline ?? true })));

    const mentionRole = event === "demande" || event === "devis" ? st.notifyRoleId : null;
    await ch.send({
      content: mentionRole ? `<@&${mentionRole}>` : undefined,
      embeds: [e],
      components: o.components,
      allowedMentions: mentionRole ? { roles: [mentionRole] } : { parse: [] },
    });
    recent.set(key, now);
    return true;
  } catch (err) {
    console.error(`[NOTIFY:${event}] envoi refusé/échoué :`, err instanceof Error ? err.message : err);
    return false;
  }
}

// ───────── (ex src/studio/clientNotify.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// ═══════════════════════════════════════════════════════════════════════════════
// studio/clientNotify.ts — Prévient le client par e-mail quand le statut de sa demande change.
//  • jamais bloquant : une erreur d'envoi est journalisée, la modification du statut reste valide
//  • destinataire : e-mail VÉRIFIÉ du compte du site, sinon adresse e-mail vérifiée du formulaire (champ « contact »)
//  • rien n'est envoyé si aucun fournisseur d'e-mails n'est configuré
// ═══════════════════════════════════════════════════════════════════════════════

export async function notifyClientStatus(demandeId: string, previousStatut: string): Promise<"sent" | "skipped" | "failed"> {
  try {
    if (!mailerConfigured()) return "skipped";
    const d = await db.demande.findUnique({ where: { id: demandeId } });
    if (!d || d.statut === previousStatut || !isMailedStatut(d.statut)) return "skipped";
    if (d.source !== "site") return "skipped";               // les demandes Discord / manuelles : le client est déjà en contact sur Discord

    let to: string | null = null;
    if (d.siteUserId) {
      const u = await db.siteUser.findUnique({ where: { id: d.siteUserId } });
      if (u?.email && u.emailVerified) to = u.email;
    }
    if (!to && /vérifié/i.test(d.contact ?? "")) to = extractEmail(d.contact);   // « adresse (e-mail vérifié) » : écrit par le site après vérification du code
    if (!to) return "skipped";

    let lang: Lang = "fr";
    try { if ((JSON.parse(d.donnees) as { lang?: string }).lang === "en") lang = "en"; } catch { /* donnees invalide : français */ }
    const m = statusMail({ ref: d.ref, statut: d.statut, name: d.demandeur, lang });
    if (!m) return "skipped";

    await sendMail({ to, ...m });
    void logAudit({ action: "demande.client_prevenu", objetType: "demande", objetId: d.id, auteur: "systeme", details: d.statut });
    return "sent";
  } catch (e) {
    console.error("[CLIENT-NOTIFY]", e instanceof Error ? e.message : e);
    return "failed";
  }
}
