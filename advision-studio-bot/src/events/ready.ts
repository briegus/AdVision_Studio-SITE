// ═══════════════════════════════════════════════════════════════════════════════
// ready.ts — AdVision Studio — Automatisations
//
// Jobs actifs :
//   • Tempbans expirés               (toutes les 60s)
//   • Rappels                        (toutes les 30s)
//   • Giveaways                      (toutes les 15s)
//   • Warning avant auto-close       (1h avant)
//   • Auto-close tickets inactifs    (toutes les 15 min)
//
// NEON (offre gratuite) : aucune de ces tâches n'interroge la base « pour voir ». Chacune suit sa prochaine échéance en mémoire
// (voir studio/jobClock.ts) et ne réveille Neon que lorsqu'il y a réellement quelque chose à traiter.
// ═══════════════════════════════════════════════════════════════════════════════
import { db, getCachedConfig } from "../services/database.js";
import { ensureGuildConfig } from "../services/staff.js";
import type { BotClient } from "../client/BotClient.js";
import { runAutoSetup } from "../utils/autoSetup.js";
import { logProtectionStatus } from "../services/protectionRuntime.js";
import { notifyDemandeSite } from "../api/siteRoutes.js";
import { closeExpiredAbsences } from "../studio/absences.js";
import { registerRoleAudit } from "./memberEvents.js";
import { safeJsonParse } from "../utils/helpers.js";
import { retryPendingMails } from "../studio/mailRetry.js";
import { clock, reconcileAll, RECONCILE_MS, JOB_INTERVALS } from "../studio/mailRetry.js";
import { loadAppEmojis } from "../studio/emojis.js";
import { startNewsJobs } from "../studio/newsService.js";
import { notifyStudio } from "../studio/notify.js";

// ═════ fusionné depuis src/studio/recap.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/recap.ts — Récapitulatif hebdomadaire automatique (inspiré du bot G7 Taxi : « récap lundi 8 h »)
//  • posté dans le salon des notifications du studio, une seule fois par semaine
//  • UNIQUEMENT des chiffres (aucun nom, aucune adresse e-mail de client)
//  • rattrapage : si le bot dormait lundi à 8 h (hébergeur gratuit), il l'envoie au réveil, le jour même seulement
//  • désactivable dans le panel admin du site (réglages → notifications → « Récapitulatif hebdomadaire »)
// Les fonctions pures (weekKey, isRecapDue, buildRecap) sont testées dans recap.test.ts.
// ═══════════════════════════════════════════════════════════════════════════════
import type { Client } from "discord.js";




const KEY = "recap";   // ligne dédiée de StudioSetting (la ligne « main » des réglages n'est pas touchée)

export async function maybeSendWeeklyRecap(client: Client, now = new Date()): Promise<boolean> {
  try {
    if (!client.isReady()) return false;
    if (!isRecapDue(now, null)) return false;   // hors lundi 8 h (Paris) : aucune requête, Neon peut dormir
    const row = await db.studioSetting.findUnique({ where: { id: KEY } }).catch(() => null);
    let last: string | null = null;
    try { last = row ? ((JSON.parse(row.data) as { week?: string }).week ?? null) : null; } catch { /* ignoré */ }
    if (!isRecapDue(now, last)) return false;

    const since = new Date(now.getTime() - 7 * 86_400_000);
    const [nouvelles, enCours, traitees, refusees, avisAModerer, ticketsOuverts] = await Promise.all([
      db.demande.count({ where: { statut: "nouvelle", archived: false } }),
      db.demande.count({ where: { statut: "en_cours", archived: false } }),
      db.demande.count({ where: { statut: "traitee", updatedAt: { gte: since } } }),
      db.demande.count({ where: { statut: "refusee", updatedAt: { gte: since } } }),
      db.avis.count({ where: { status: "pending" } }),
      db.ticket.count({ where: { status: "open" } }),
    ]);
    const r = buildRecap({ nouvelles, enCours, traitees, refusees, avisAModerer, ticketsOuverts });
    const ok = await notifyStudio(client, "recap", { title: r.title, description: r.description, fields: r.fields, dedupeKey: weekKey(now) });
    if (!ok) return false;   // salon introuvable / événement désactivé : on réessaiera au prochain passage (toutes les 30 min, le lundi seulement)
    const data = JSON.stringify({ week: weekKey(now) });
    await db.studioSetting.upsert({ where: { id: KEY }, update: { data }, create: { id: KEY, data } });
    return true;
  } catch (e) {
    console.error("[JOB:recap]", e instanceof Error ? e.message : e);
    return false;
  }
}

// ───────── (ex src/studio/recapCore.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// studio/recapCore.ts — Partie PURE du récap hebdomadaire (aucun accès base / Discord) : testée dans recap.test.ts.
const TZ = "Europe/Paris";

function parisParts(d: Date): { y: number; m: number; day: number; hour: number; weekday: number } {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const wd = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[p["weekday"] ?? ""] ?? 1;
  return { y: Number(p["year"]), m: Number(p["month"]), day: Number(p["day"]), hour: Number(p["hour"]), weekday: wd };
}

/** Clé de semaine ISO (heure de Paris), ex. « 2026-W46 ». */
export function weekKey(d: Date): string {
  const { y, m, day } = parisParts(d);
  const t = new Date(Date.UTC(y, m - 1, day));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);                       // jeudi de la semaine ISO
  const jan1 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Vrai le lundi à partir de 8 h (Paris) si la semaine en cours n'a pas encore reçu son récap. */
export function isRecapDue(now: Date, lastSentWeek: string | null): boolean {
  const { weekday, hour } = parisParts(now);
  return weekday === 1 && hour >= 8 && lastSentWeek !== weekKey(now);
}

export interface RecapCounts { nouvelles: number; enCours: number; traitees: number; refusees: number; avisAModerer: number; ticketsOuverts: number }

export function buildRecap(c: RecapCounts): { title: string; description: string; fields: { name: string; value: string; inline: boolean }[] } {
  const attention = c.nouvelles + c.avisAModerer;
  return {
    title: "📊 Récapitulatif de la semaine",
    description: attention > 0
      ? `Il reste **${c.nouvelles}** demande(s) à prendre en charge et **${c.avisAModerer}** avis à modérer.`
      : "Rien en attente : toutes les demandes et tous les avis sont à jour. 👌",
    fields: [
      { name: "Nouvelles demandes (7 jours)", value: String(c.nouvelles), inline: true },
      { name: "En cours", value: String(c.enCours), inline: true },
      { name: "Traitées (7 jours)", value: String(c.traitees), inline: true },
      { name: "Refusées (7 jours)", value: String(c.refusees), inline: true },
      { name: "Avis à modérer", value: String(c.avisAModerer), inline: true },
      { name: "Tickets ouverts", value: String(c.ticketsOuverts), inline: true },
    ],
  };
}
// ═════ fin de la fusion ═════

import { Events, EmbedBuilder, type TextChannel } from "discord.js";















// ── Présence rotative ─────────────────────────────────────────────────────────
let presenceCache: { at: number; custom: string[] } = { at: 0, custom: [] };
function startPresence(client: BotClient): void {
  let idx = 0;
  const update = async () => {
    const members = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first())?.memberCount ?? 0;
    const defaultList = [
      { name: `🎬 ${members} membres • AdVision Studio`,       type: 3 as const },
      { name: `✨ Your story, edited. Your community, built.`,                    type: 3 as const },
      { name: `🎬 AdVision Studio`,                           type: 0 as const },
      { name: `🎫 Ouvrez un ticket pour votre projet`,         type: 3 as const },
      { name: `📩 Montage vidéo ou serveur Discord ?`,            type: 3 as const },
    ];

    let list = defaultList;
    try {
      // Les messages personnalisés sont relus au plus toutes les 30 min (et non à chaque rotation de 2 min) : la rotation seule ne doit pas réveiller Neon.
      if (Date.now() - presenceCache.at > 30 * 60_000) {
        const cfg = await getCachedConfig();
        presenceCache = { at: Date.now(), custom: safeJsonParse<string[]>((cfg as unknown as { presenceMessages?: string })?.presenceMessages ?? "[]", []) };
      }
      const custom = presenceCache.custom;
      if (custom.length > 0) {
        list = custom.map(name => ({ name: name.replace("{membres}", String(members)), type: 3 as const }));
      }
    } catch { /* fallback silencieux sur la liste par défaut */ }

    client.user?.setPresence({ activities: [list[idx % list.length]!], status: "online" });
    idx++;
  };
  update();
  setInterval(update, JOB_INTERVALS.presence);
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENT READY
// ─────────────────────────────────────────────────────────────────────────────
export default {
  name: Events.ClientReady,
  once: true,

  async execute(_: unknown, client: BotClient): Promise<void> {
    // AdVision Studio : catégories de base (une seule fois) + formulaires de tickets personnalisés
    void import("../studio/catalog.js").then(m => m.ensureDefaultCategories());
    void import("../tickets/ticketConstants.js").then(m => m.ensureTicketCategories()).catch(e => console.error("[TICKETS] catégories dynamiques :", e));
    void import("../studio/settings.js").then(m => m.loadTicketFormOverrides()).catch(() => {});
    void loadAppEmojis(client).then(n => { if (n > 0) console.log(`[EMOJIS] ${n} emojis AdVision chargés`); });   // jeu d'emojis (repli Unicode si absent)
    console.log(`\n✅ Connecté en tant que ${client.user?.username}`);
    console.log(`📡 Latence : ${client.ws.ping}ms`);

    // Config serveur
    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    {
      const wanted = process.env["DISCORD_GUILD_ID"] ?? "";
      const here = [...client.guilds.cache.values()].map(g => `${g.name} (${g.id})`);
      if (wanted && !client.guilds.cache.has(wanted)) console.error(`[MIGRATION] ⚠️ Le bot n'est PAS dans le serveur DISCORD_GUILD_ID=${wanted}. Serveurs actuels : ${here.join(", ") || "aucun"}. → Réinvitez le bot (scopes « bot » et « applications.commands ») ou corrigez DISCORD_GUILD_ID. Les commandes ne pourront pas être enregistrées (Missing Access 50001).`);
      else if (client.guilds.cache.size > 1) console.warn(`[MIGRATION] Le bot est dans ${client.guilds.cache.size} serveurs (${here.join(", ")}) : seul DISCORD_GUILD_ID=${wanted} est utilisé. Retirez le bot de l'ancien serveur s'il est encore là.`);
    }
    if (guild) {
      const st = await ensureGuildConfig(db, guild.id).catch((e) => { console.error("[CONFIG]", e); return "exists" as const; });
      if (st === "migrated") console.warn(`[MIGRATION] La configuration existante a été rattachée au nouveau serveur ${guild.name} (${guild.id}). Les salons/rôles de l'ancien serveur doivent être re-choisis dans /setup (voir la ligne « [MIGRATION] références inconnues » plus bas).`);
      console.log(`🏠 Serveur : ${guild.name} (${guild.memberCount} membres)`);
    }

    // Deploy si demandé
    // Par défaut on (re)déploie à chaque démarrage : sinon, sur un serveur neuf, AUCUNE commande n'existe et le bot semble mort.
    if (process.env["DEPLOY_COMMANDS_ON_START"] !== "false") {
      void client.deployCommands().catch(e => console.error("[DEPLOY]", e));
    }

    // Présence
    startPresence(client);

    // Jobs périodiques
    startJobs(client);

    // Auto-configuration — vérifie et restaure tout ce qui peut l'être
    void runAutoSetup(client).catch(e => console.error("[STARTUP]", e)).finally(() => { logProtectionStatus(client).catch(e => console.error("[PROTECTION]", e)); });

    client.botReadyAt = new Date();
    console.log("✅ Bot prêt !\n");
  },
};

// ═══════════════════════════════════════════════════════════════════════════════
// TOUS LES JOBS PÉRIODIQUES
// ═══════════════════════════════════════════════════════════════════════════════
let autoClosePanels: { at: number; list: Awaited<ReturnType<typeof db.ticketPanel.findMany>> } = { at: 0, list: [] };

function startJobs(client: BotClient): void {

  // ── Clôture automatique des absences dont la date de retour est dépassée (1 jour de grâce) : post archivé, étiquette « Terminée »
  setInterval(() => { closeExpiredAbsences(client).catch(e => console.error("[JOB:absences]", e)); }, JOB_INTERVALS.absences);

  // ── Relance des notifications Discord des demandes du site (2 min) ─────
  // Couvre un salon temporairement inaccessible, un redémarrage Render ou un bot hors-ligne au moment de la demande.
  // Plafonné : 12 tentatives, uniquement les demandes des 7 derniers jours.
  setInterval(async () => {
    try {
      if (!client.isReady() || !clock.notifyRetry.due()) return;          // rien en attente : aucune requête
      const pending = await db.demande.findMany({
        where: { source: "site", notifiedAt: null, notifyAttempts: { lt: 12 }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
        orderBy: { createdAt: "asc" }, take: 10,
      });
      if (pending.length === 0) { clock.notifyRetry.disarm(); return; }    // se réarme à la prochaine demande
      for (const d of pending) await notifyDemandeSite(client, d.id);
    } catch (e) { console.error("[JOB:notify-retry]", e); }
  }, JOB_INTERVALS.notifyRetry);

  // ── Relance des e-mails de demande échoués (5 min) : copie studio + confirmation client ─────
  setInterval(() => {
    if (!clock.mailRetry.due()) return;                                   // rien en attente : aucune requête
    retryPendingMails().then((n) => { if (n === 0) clock.mailRetry.disarm(); }).catch((e) => console.error("[JOB:mail-retry]", e));
  }, JOB_INTERVALS.mailRetry);

  // ── Conservation des données (6 h) : codes/sessions périmés ; anonymisation des demandes anciennes SEULEMENT si RETENTION_DEMANDES_MONTHS est défini ──
  const retention = () => import("../api/authRoutes.js").then(m => m.runRetention()).catch(e => console.error("[JOB:retention]", e));
  setInterval(() => { void retention(); }, 6 * 3_600_000).unref();
  setTimeout(() => { void retention(); }, 90_000).unref();

  // ── Actualités des sites (API serveur-à-serveur) : synchronisation Discord (désactivée par défaut), rattrapage, purge de l'idempotence ──
  startNewsJobs(client);

  // ── Journal des changements de rôles (un seul enregistrement au démarrage) ──
  registerRoleAudit(client);

  // ── Récapitulatif hebdomadaire (lundi, à partir de 8 h Paris ; une fois par semaine ; vérifié toutes les 30 min) ──
  setInterval(() => { void maybeSendWeeklyRecap(client); }, JOB_INTERVALS.recap);

  // ── Tempbans expirés (60s) ────────────────────────────────────────────────
  setInterval(async () => {
    try {
      if (!clock.tempbans.due()) return;                                  // aucune expiration prévue : aucune requête
      const guild   = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
      if (!guild) return;
      const expired = await db.infraction.findMany({
        where: { type: "tempban", active: true, expiresAt: { lte: new Date() } },
      });
      await Promise.allSettled(expired.map(async inf => {
        try { await guild.members.unban(inf.userId, "Tempban expiré"); }
        catch (e: any) {
          // 10026 = Unknown Ban : déjà débanni à la main → on clôt quand même ; toute autre erreur → réessai au prochain tour
          if (e?.code !== 10026) { console.error(`[JOB:tempban] unban ${inf.userId} échoué, nouvel essai`, e?.message ?? e); return; }
        }
        await db.infraction.update({ where: { id: inf.id }, data: { active: false } });
        console.log(`[JOB] Tempban expiré → débanni ${inf.userId}`);
      }));
      const nxt = await db.infraction.findFirst({ where: { type: "tempban", active: true, expiresAt: { not: null } }, orderBy: { expiresAt: "asc" }, select: { expiresAt: true } });
      clock.tempbans.set(nxt?.expiresAt ?? null);
    } catch (e) { console.error("[JOB:tempban]", e); }
  }, JOB_INTERVALS.tempbans);

  // ── Rappels (30s) ─────────────────────────────────────────────────────────
  setInterval(async () => {
    try {
      if (!clock.reminders.due()) return;                                 // aucun rappel échu : aucune requête
      const due = await db.reminder.findMany({
        where: { sent: false, remindAt: { lte: new Date() } },
      });
      await Promise.allSettled(due.map(async r => {
        const claim = await db.reminder.updateMany({ where: { id: r.id, sent: false }, data: { sent: true } });
        if (claim.count !== 1) return;                                    // déjà traité par un autre tour
        const ch = client.channels.cache.get(r.channelId) as TextChannel | undefined;
        const text = `⏰ <@${r.userId}> : ${r.message}`;
        const ok = ch ? await ch.send({ content: text, allowedMentions: { users: [r.userId] } }).then(() => true).catch(() => false) : false;
        if (!ok) await client.users.send(r.userId, { content: `⏰ Rappel : ${r.message}` }).catch(() => {});
      }));
      const nxt = await db.reminder.findFirst({ where: { sent: false }, orderBy: { remindAt: "asc" }, select: { remindAt: true } });
      clock.reminders.set(nxt?.remindAt ?? null);
    } catch (e) { console.error("[JOB:reminders]", e); }
  }, JOB_INTERVALS.reminders);

  // ── Giveaways (15s) ───────────────────────────────────────────────────────
  setInterval(async () => {
    try {
      if (!clock.giveaways.due()) return;                                 // aucun giveaway à terminer : aucune requête
      const ended = await db.giveaway.findMany({
        where: { isActive: true, endsAt: { lte: new Date() } },
      });
      if (ended.length === 0) { const n0 = await db.giveaway.findFirst({ where: { isActive: true }, orderBy: { endsAt: "asc" }, select: { endsAt: true } }); clock.giveaways.set(n0?.endsAt ?? null); return; }
      await Promise.allSettled(ended.map(async g => {
        const ch           = client.channels.cache.get(g.channelId) as TextChannel | undefined;
        // Réservation atomique : un seul tour (ou /giveaway end) peut clôturer ; évite double annonce et tirages divergents
        const claim = await db.giveaway.updateMany({ where: { id: g.id, isActive: true }, data: { isActive: false, endedAt: new Date() } });
        if (claim.count !== 1) return;
        const fresh = await db.giveaway.findUnique({ where: { id: g.id }, select: { participants: true } });
        const participants = [...new Set(safeJsonParse<string[]>(fresh?.participants ?? g.participants, []))];
        const pool         = [...participants];
        const winners: string[] = [];
        for (let i = 0; i < Math.min(g.winnersCount, pool.length); i++) {
          winners.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
        }
        const winStr = winners.length > 0 ? winners.map(w => `<@${w}>`).join(", ") : "Aucun participant 😔";
        await Promise.allSettled([
          ch?.send({ content: `🎉 **Giveaway terminé !** — **${g.prize}**\n🏆 Gagnant(s) : ${winStr}` }),
          g.messageId
            ? ch?.messages.fetch(g.messageId)
                .then(msg => msg?.edit({ content: `🎊 **TERMINÉ** — ${g.prize}`, components: [] }))
                .catch(() => {})
            : Promise.resolve(),
          db.giveaway.update({
            where: { id: g.id },
            data:  { winners: JSON.stringify(winners) },
          }),
        ]);
      }));
      const nxt = await db.giveaway.findFirst({ where: { isActive: true }, orderBy: { endsAt: "asc" }, select: { endsAt: true } });
      clock.giveaways.set(nxt?.endsAt ?? null);
    } catch (e) { console.error("[JOB:giveaways]", e); }
  }, JOB_INTERVALS.giveaways);

  // ── Re-lecture complète des échéances (filet de sécurité, toutes les 2 h) ──
  setInterval(() => reconcileAll(), RECONCILE_MS).unref();

  // ── Warning 1h avant auto-close + auto-close tickets inactifs (5 min) ────
  setInterval(async () => {
    try {
      // Liste des panneaux à fermeture automatique relue au plus toutes les 30 min ; aucun panneau concerné → aucune autre requête.
      if (Date.now() - autoClosePanels.at > 30 * 60_000) autoClosePanels = { at: Date.now(), list: await db.ticketPanel.findMany({ where: { autoCloseHours: { not: null } } }) };
      const panels = autoClosePanels.list;
      for (const panel of panels) {
        if (!panel.autoCloseHours) continue;
        const closeThreshold   = new Date(Date.now() - panel.autoCloseHours * 3_600_000);
        const warningThreshold = new Date(Date.now() - (panel.autoCloseHours - 1) * 3_600_000);

        const tickets = await db.ticket.findMany({
          where: { panelId: panel.id, status: { not: "closed" }, lastActivity: { lte: warningThreshold } },
        });

        for (const t of tickets) {
          let ch = client.channels.cache.get(t.channelId) as TextChannel | undefined;
          if (!ch) {
            ch = await client.channels.fetch(t.channelId).catch((e: any) => (e?.code === 10003 ? null : undefined)) as TextChannel | undefined | null as any;
            if (ch === null) {            // salon supprimé : on clôt l'enregistrement orphelin au lieu de le relire toutes les 5 min
              await db.ticket.updateMany({ where: { id: t.id, status: { not: "closed" } }, data: { status: "closed", closedAt: new Date(), closedReason: "Salon supprimé" } }).catch(() => {});
              continue;
            }
            if (!ch) continue;
          }

          // Auto-close si au-delà du seuil
          if (t.lastActivity && t.lastActivity <= closeThreshold) {
            await ch.send({ embeds: [new EmbedBuilder()
              .setColor(0xE74C3C)
              .setTitle("🔒 Fermeture automatique")
              .setDescription(`Ce ticket est fermé automatiquement pour inactivité (${panel.autoCloseHours}h sans réponse).`)] })
              .catch(() => {});
            const closed = await db.ticket.updateMany({
              where: { id: t.id, status: { not: "closed" } },
              data:  { status: "closed", closedAt: new Date(), closedReason: "Fermeture automatique (inactivité)" },
            });
            if (closed.count !== 1) continue;                              // fermé entre-temps par le staff
            const chToDelete = ch;
            setTimeout(() => chToDelete.delete().catch(() => {}), 5_000);
            console.log(`[JOB] Auto-close ticket #${t.number}`);

          // Warning 1h avant auto-close (si pas encore envoyé)
          } else if (!t.autoCloseWarned) {
            await ch.send({ embeds: [new EmbedBuilder()
              .setColor(0xF39C12)
              .setTitle("⚠️ Fermeture imminente")
              .setDescription(
                `<@${t.creatorId}> Ce ticket sera **fermé automatiquement dans 1 heure** si personne ne répond.\n` +
                `Répondez ou contactez le staff pour le maintenir ouvert.`
              )
              .setFooter({ text: `Inactivité détectée • ${panel.autoCloseHours}h configurées` })] })
              .catch(() => {});
            await db.ticket.update({
              where: { id: t.id },
              data:  { autoCloseWarned: true },
            }).catch(() => {}); // champ optionnel, peut ne pas exister en DB
          }
        }
      }
    } catch (e) { console.error("[JOB:autoclose]", e); }
  }, JOB_INTERVALS.autoClose);
}
