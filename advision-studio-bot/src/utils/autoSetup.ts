// ═══════════════════════════════════════════════════════════════════════════════
// autoSetup.ts — AdVision Studio
//
// Configuration/vérification automatique à chaque démarrage du bot, sans ID de
// salon codé en dur (nouveau serveur = nouveaux salons). Tout ce qui nécessite
// un choix humain (salons, rôles) se règle via /setup — ce module se contente
// de garantir la cohérence de ce qui existe déjà et de réparer les tickets/
// panels désynchronisés.
//
//   1. Config de base (une seule fois, au tout premier démarrage)
//   2. Webhook d'alerte crash (créé si rien n'est configuré)
//   3. Panels de tickets      → redéployés si le message a été supprimé
//   4. Intégrité tickets      → resynchronise les tickets orphelins/fermés
//   5. Permissions bot        → alerte si des permissions critiques manquent
// ═══════════════════════════════════════════════════════════════════════════════

import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  type CategoryChannel,
  type Guild,
  type TextChannel,
} from "discord.js";
import { db, getCachedConfig, invalidateConfigCache, invalidatePanelsCache } from "../services/database.js";
import { COLORS } from "./helpers.js";
import type { BotClient } from "../client/BotClient.js";
import { channelNameMatches, sameChannelName, pickChannel, isTextLikeType, isForumLikeType, PANEL_WORDS, compactName } from "./channelName.js";

export const WELCOME_DEFAULT = "Bienvenue chez **AdVision Studio**, {user}. Un montage vidéo ou un serveur Discord ? Ouvrez un ticket pour nous présenter votre projet.";
export const LEAVE_DEFAULT   = "**{username}** a quitté le serveur.";
// Anciens textes par défaut (trop longs) : remplacés UNIQUEMENT s'ils sont encore identiques à l'original — un texte personnalisé n'est jamais touché.
const OLD_WELCOME_DEFAULT = "Bienvenue chez **AdVision Studio**, {user} ! 🎬\nHeureux de t'accueillir parmi nos **{count}** membres. Un montage vidéo ou un serveur Discord ? Présente-nous ton projet : chaque demande est étudiée individuellement. Un simple ticket suffit pour démarrer !";
const OLD_LEAVE_DEFAULT   = "**{username}** vient de nous quitter. Merci d'avoir fait un bout de chemin avec nous — à bientôt peut-être ! 🌙";

/** Raccourcit les messages automatiques encore au texte par défaut d'origine. Idempotent. */
export async function migrateAutoMessages(): Promise<void> {
  const cfg = await db.config.findFirst();
  if (!cfg) return;
  const data: Record<string, string> = {};
  if (cfg.welcomeMessage === OLD_WELCOME_DEFAULT) data["welcomeMessage"] = WELCOME_DEFAULT;
  if (cfg.leaveMessage === OLD_LEAVE_DEFAULT) data["leaveMessage"] = LEAVE_DEFAULT;
  if (Object.keys(data).length) { await db.config.update({ where: { id: cfg.id }, data }); invalidateConfigCache(); console.log("[AUTO-SETUP] Messages d'arrivée/départ par défaut raccourcis."); }
}

// ── Constantes appliquées une seule fois, au tout premier démarrage ───────────
// (flag autoSetupDone en DB — après ça, un staff peut tout modifier via /setup
// sans que le bot ne réapplique ces valeurs par-dessus.)
const KNOWN_CONFIG = {
  prefix:              "!",
  language:            "fr",
  welcomeEnabled:       true,
  leaveEnabled:         true,
  welcomeMessage:      WELCOME_DEFAULT,
  leaveMessage:        LEAVE_DEFAULT,
  automodEnabled:       true,
  antiSpam:             true,
  antiLinks:            false,
  antiCaps:             true,
  antiMentions:         true,
  antiRaid:             true,
  spamThreshold:        5,
  spamWindow:           5,
  capsThreshold:        70,
  maxMentions:          5,
  raidThreshold:        5,
  raidWindow:           10,
  starboardEnabled:     true,
  starboardEmoji:       "⭐",
  starboardThreshold:   3,
};

// ─────────────────────────────────────────────────────────────────────────────
// POINT D'ENTRÉE PRINCIPAL
// ─────────────────────────────────────────────────────────────────────────────
export async function runAutoSetup(client: BotClient): Promise<void> {
  try {
    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    if (!guild) {
      console.warn("[AUTO-SETUP] Aucun serveur trouvé — skip.");
      return;
    }

    console.log("[AUTO-SETUP] Démarrage de la configuration automatique…");

    // Provisionnement initial en premier (séquentiel) : les autres checks
    // dépendent d'une config/panel potentiellement tout juste créés ici.
    const provisionResult = await Promise.allSettled([autoProvisionServer(client, guild)]);

    // Détection + synchro des panels — tourne à CHAQUE démarrage, jamais
    // gatée par autoSetupDone. Idempotent (chaque panel garde son propre
    // channel/messageId en base), donc jamais de doublon même à chaque restart.
    await migrateAutoMessages().catch((e) => console.error("[AUTO-SETUP] migration des messages :", e));
    const panelSyncResult = await Promise.allSettled([detectAndSyncPanels(guild)]);

    await auditStoredDiscordIds(guild).catch((e) => console.error("[MIGRATION] audit des références :", e));
    const results = await Promise.allSettled([
      checkPanelMessages(client, guild),
      checkBotPermissions(client, guild),
      checkAlertWebhook(guild),
    ]);

    // Doit s'exécuter après les panels (dépend de leur cohérence)
    const results2 = await Promise.allSettled([
      checkTicketsIntegrity(guild),
    ]);

    const all    = [...provisionResult, ...panelSyncResult, ...results, ...results2];
    const labels = ["Provisionnement initial", "Synchro panels", "Panels tickets", "Permissions", "Webhook alerte", "Intégrité tickets"];
    let ok = 0, warn = 0;
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.status === "fulfilled") ok++;
      else {
        warn++;
        console.error(`[AUTO-SETUP] ⚠️ ${labels[i]} :`, (all[i] as PromiseRejectedResult).reason);
      }
    }

    console.log(`[AUTO-SETUP] ✅ Terminé — ${ok}/${all.length} modules OK${warn > 0 ? `, ${warn} avertissement(s)` : ""}.`);
  } catch (e) {
    // Filet de sécurité ultime : ne jamais laisser une erreur d'auto-setup
    // faire crasher le process ou passer inaperçue en unhandled rejection.
    console.error("[AUTO-SETUP] ❌ Erreur fatale inattendue :", e);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 0. DÉTECTION + SYNCHRO DES PANELS — s'exécute à CHAQUE démarrage (jamais
//    gatée par autoSetupDone). Cherche les salons par nom/synonyme et pose ou
//    met à jour chaque panel, en gardant channel/messageId en base pour être
//    parfaitement idempotent (jamais de doublon, même à chaque redémarrage).
// ═══════════════════════════════════════════════════════════════════════════════
async function detectAndSyncPanels(guild: Guild): Promise<void> {
  // ADOPTION SEULE : le bot n'envoie plus aucun panel tout seul (l'ancienne version devinait les salons par leur nom et postait
  // des panels « parallèles » à chaque démarrage, d'où les doublons et un /setup qui ne reconnaissait pas les panels installés).
  // Il enregistre uniquement les panels déjà présents sur Discord ; la publication reste une action volontaire : /setup ou /panel.
  const { adoptExistingPanels } = await import("../studio/panels/build.js");
  const adopted = await adoptExistingPanels(guild.client as BotClient);
  if (adopted.length) console.log(`[AUTO-SETUP] ✅ Panels existants reconnus : ${adopted.join(", ")}.`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. PROVISIONNEMENT COMPLET — structure de salons + config + panel de tickets,
//    appliqué automatiquement au tout premier démarrage du bot sur un serveur
//    neuf. Protégé par le flag autoSetupDone : ne s'exécute qu'une seule fois,
//    pour ne jamais écraser des modifications faites ensuite via /setup ou le
//    dashboard. Idempotent salon par salon (recherche par nom avant création),
//    pour rester résilient si un redémarrage intervient au milieu du process.
// ═══════════════════════════════════════════════════════════════════════════════
/** Trouve un salon dont le nom correspond à l'un des motifs donnés, peu importe
 *  l'emoji ou la casse (ex : "🎫・support", "assistance", "aide-client"...). */
export function findChannelByPattern(guild: Guild, patterns: (string | RegExp)[], used: Set<string> = new Set()): TextChannel | undefined {
  // Meilleur salon (nom exact > commence par > contient), jamais un salon de discussion générale, jamais un salon déjà pris par un autre panel.
  const texts = [...guild.channels.cache.filter(c => isTextLikeType(c.type)).values()] as TextChannel[];
  const ch = pickChannel(texts, patterns, used) ?? undefined;
  if (ch) used.add(ch.id);
  return ch;
}

/** Type lisible d'un salon, pour le diagnostic. */
function typeLabel(t: number): string {
  return t === 0 ? "texte" : t === 5 ? "annonces" : t === 15 ? "forum" : t === 16 ? "média" : t === 2 ? "vocal" : t === 13 ? "scène" : t === 4 ? "catégorie" : "autre";
}
/**
 * Ce que le bot VOIT vraiment sur le serveur : nombre de salons par type, puis chaque nom avec sa forme « repliée » (celle qui sert à la détection).
 * C'est la première chose à lire quand une détection échoue : « (illisible) » = police que le bot ne sait pas encore convertir.
 */
export function describeServerChannels(guild: Guild, maxLines = 30): string[] {
  const all = [...guild.channels.cache.values()];
  const count = (f: (t: number) => boolean) => all.filter(c => f(c.type)).length;
  const lines = [`🔎 **Salons vus par le bot : ${all.length}** — texte ${count(t => t === 0)}, annonces ${count(t => t === 5)}, forums ${count(t => t === 15 || t === 16)}, vocaux ${count(t => t === 2 || t === 13)}, catégories ${count(t => t === 4)}`];
  if (all.length <= 3) lines.push("⚠️ Très peu de salons visibles : vérifiez que le bot a la permission **Voir le salon** sur les autres salons et que le bot est bien sur le bon serveur.");
  const shown = all.filter(c => c.type !== 4).sort((a, b) => a.name.localeCompare(b.name)).slice(0, maxLines);
  for (const c of shown) { const f = compactName(c.name); lines.push(`• \`${typeLabel(c.type)}\` ${c.name.slice(0, 40)} → ${f ? `\`${f.slice(0, 30)}\`` : "**(illisible : police non reconnue)**"}`); }
  if (all.filter(c => c.type !== 4).length > maxLines) lines.push(`… et ${all.filter(c => c.type !== 4).length - maxLines} autres salons.`);
  return lines;
}


export async function provisionMinimal(guild: Guild): Promise<void> {
  try {
    // Toute la logique de détection/pose de panels (tickets, avis, service,
    // absences) est désormais gérée par detectAndSyncPanels(), qui tourne
    // à CHAQUE démarrage (idempotent, jamais gatée par autoSetupDone) juste
    // après cette fonction dans runAutoSetup(). Inutile de la dupliquer ici —
    // ça éviterait même un risque de double-post au tout premier démarrage.
    console.log(`[AUTO-SETUP] 🧭 Serveur déjà structuré (${guild.channels.cache.filter(c => isTextLikeType(c.type)).size} salons) → la détection des panels prend le relais juste après.`);

    // On marque le provisionnement initial comme fait pour ne plus jamais
    // recréer de structure de salons complète sur ce serveur.
    await db.config.updateMany({ data: { autoSetupDone: true } as Record<string, unknown> });
    invalidateConfigCache();
  } catch (e) {
    console.error("[AUTO-SETUP] ⚠️ Provisionnement minimal interrompu :", e);
  }
}

async function autoProvisionServer(client: BotClient, guild: Guild): Promise<void> {
  const cfg = await getCachedConfig();
  if (!cfg) return;

  const alreadyDone = (cfg as unknown as { autoSetupDone?: boolean }).autoSetupDone;
  if (alreadyDone) return;

  // ── Garde-fou : un serveur déjà structuré manuellement ne doit JAMAIS se
  // faire recouvrir par une structure générée automatiquement. On considère
  // qu'un serveur avec plus de 3 salons textuels a déjà été aménagé par un
  // staff — dans ce cas on se contente de poser le panel de tickets dans un
  // salon qui ressemble à un salon support (sans rien créer d'autre), et on
  // laisse tout le reste tel quel. La configuration fine reste accessible
  // via /setup ou le dashboard, comme pour tout serveur "déjà vivant".
  const existingTextChannels = guild.channels.cache.filter(c => isTextLikeType(c.type)).size;
  if (existingTextChannels > 3) {
    console.log(`[AUTO-SETUP] 🧭 Serveur déjà structuré détecté (${existingTextChannels} salons) → pas de création automatique, on respecte ta structure existante.`);
    await provisionMinimal(guild);
    return;
  }

  console.log("[AUTO-SETUP] 🌱 Serveur vide détecté → provisionnement automatique complet en cours…");

  const findOrCreateCategory = async (name: string): Promise<CategoryChannel> => {
    const existing = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && sameChannelName(c.name, name)) as CategoryChannel | undefined;
    if (existing) return existing;
    return guild.channels.create({ name, type: ChannelType.GuildCategory });
  };

  const findOrCreateText = async (categoryId: string, name: string, topic?: string): Promise<TextChannel> => {
    const existing = guild.channels.cache.find(c => c.type === ChannelType.GuildText && sameChannelName(c.name, name) && c.parentId === categoryId) as TextChannel | undefined;
    if (existing) return existing;
    return guild.channels.create({ name, type: ChannelType.GuildText, parent: categoryId, topic }) as Promise<TextChannel>;
  };

  try {
    // ── Catégories & salons (structure définie pour AdVision Studio) ────────────────
    const catInfos = await findOrCreateCategory("📋 INFORMATIONS");
    const chWelcome    = await findOrCreateText(catInfos.id, "👋・bienvenue", "Bienvenue chez AdVision Studio !");
    const chReglement  = await findOrCreateText(catInfos.id, "📜・reglement", "Le règlement du serveur.");
    const chAnnonces   = await findOrCreateText(catInfos.id, "📢・annonces",  "Les annonces officielles d'AdVision Studio.");
    const chPartenariats = await findOrCreateText(catInfos.id, "🤝・partenariats", "Nos partenaires.");
    const chSupport    = await findOrCreateText(catInfos.id, "🎫・support", "Ouvre un ticket ici pour toute demande.");

    const catPrestations = await findOrCreateCategory("💼 NOS PRESTATIONS");
    await findOrCreateText(catPrestations.id, "💻・services",     "Montage vidéo et serveurs Discord proposés par AdVision Studio.");
    // Réalisations = FORUM (un post par réalisation, synchronisé avec le site). Si le serveur a déjà un salon texte du même nom, il est conservé.
    const hasRealisations = guild.channels.cache.some(c => (isForumLikeType(c.type) || isTextLikeType(c.type)) && channelNameMatches(c.name, "realisation"));
    if (!hasRealisations) {
      await guild.channels.create({ name: "🖼️・realisations", type: ChannelType.GuildForum, parent: catPrestations.id, topic: "Nos projets déjà livrés — chaque réalisation est un post, publié aussi sur le site." });
    }
    await findOrCreateText(catPrestations.id, "💰・tarifs",       "Les tarifs sont définis après étude de chaque projet — ouvrez un ticket pour une estimation.");

    const catAdvision = await findOrCreateCategory("🎬 ADVISION STUDIO");
    await findOrCreateText(catAdvision.id, "🏢・en-savoir-plus", "Qui sommes-nous ?");
    await findOrCreateText(catAdvision.id, "❓・faq",            "Questions fréquentes.");
    const chAvis = await findOrCreateText(catAdvision.id, "⭐・avis", "Les avis de nos clients.");
    await findOrCreateText(catAdvision.id, "📞・contact",        "Comment nous contacter.");

    const catCommunaute = await findOrCreateCategory("💬 COMMUNAUTÉ");
    await findOrCreateText(catCommunaute.id, "💬・general",     "Discussion libre.");
    await findOrCreateText(catCommunaute.id, "💡・suggestions", "Propose tes idées pour AdVision Studio.");

    const catTickets = await findOrCreateCategory("🎟️ TICKETS");
    const catStaff    = await findOrCreateCategory("🔒 STAFF");
    const chLogs       = await findOrCreateText(catStaff.id, "📄・logs-tickets", "Logs et transcripts des tickets.");
    const chService    = await findOrCreateText(catStaff.id, "🕓・prise-de-service", "Pointeuse staff : signale le début/fin de tes sessions.");
    const chAbsences    = await findOrCreateText(catStaff.id, "🌴・absences", "Déclare tes absences à venir ici.");

    // Salons staff privés (visibles uniquement par les admins par défaut — un
    // staff pourra ajuster les rôles support ensuite via /setup)
    await chLogs.permissionOverwrites.edit(guild.roles.everyone, { ViewChannel: false }).catch(() => {});
    await catTickets.permissionOverwrites.edit(guild.roles.everyone, { ViewChannel: false }).catch(() => {});
    await catStaff.permissionOverwrites.edit(guild.roles.everyone, { ViewChannel: false }).catch(() => {});

    // ── Panels staff (prise de service + absences) — postés une seule fois ──
    const { buildServicePanelEmbed, buildServicePanelRow } = await import("../commands/utility/service.js");
    const { buildAbsencePanelEmbed, buildAbsencePanelRow } = await import("../commands/utility/absence.js");
    const svcMsgs = await chService.messages.fetch({ limit: 1 }).catch(() => null);
    if (!svcMsgs || svcMsgs.size === 0) {
      await chService.send({ embeds: [buildServicePanelEmbed()], components: [buildServicePanelRow()] }).catch(() => {});
    }
    const absMsgs = await chAbsences.messages.fetch({ limit: 1 }).catch(() => null);
    if (!absMsgs || absMsgs.size === 0) {
      await chAbsences.send({ embeds: [buildAbsencePanelEmbed()], components: [buildAbsencePanelRow()] }).catch(() => {});
    }
    const { refreshAvisPanel } = await import("../tickets/avis.js");
    await refreshAvisPanel(client, chAvis);

    // ── Config : brancher les salons créés ───────────────────────────────────
    await db.config.updateMany({
      data: {
        ...KNOWN_CONFIG,
        welcomeChannel:   chWelcome.id,
        leaveChannel:     chWelcome.id,
        ticketCategory:   catTickets.id,
        ticketLogChannel: chLogs.id,
        autoSetupDone:    true,
      } as Record<string, unknown>,
    });
    invalidateConfigCache();
    console.log("[AUTO-SETUP] ✅ Structure de salons créée et configuration appliquée.");

    // ── Panel de tickets — créé et posté dans 🎫・support ────────────────────
    const existingPanel = await db.ticketPanel.findFirst({ where: { channelId: chSupport.id } });
    if (!existingPanel) {
      const panel = await db.ticketPanel.create({
        data: {
          name:        "Support AdVision Studio",
          channelId:   chSupport.id,
          categoryId:  catTickets.id,
          embedTitle:  "🎫 Centre de support — AdVision Studio",
          embedDesc:   "Bienvenue chez **AdVision Studio** — *Your story, edited. Your community, built.*\n\nQue vous souhaitiez un montage vidéo, un serveur Discord, proposer un partenariat ou poser une question, notre équipe est là pour vous accompagner. Chaque projet est étudié individuellement.\n\n👇 **Sélectionnez une catégorie dans le menu ci-dessous pour commencer.**",
          buttonLabel: "Ouvrir un ticket",
          openMessage: "Bonjour {user} ! 👋 Merci pour votre demande, l'équipe va s'en occuper rapidement.",
        },
      });
      invalidatePanelsCache();

      const { buildPremiumPanelEmbed, buildPremiumSelectRow } = await import("../tickets/ticketManager.js");
      const msg = await chSupport.send({
        embeds:     [buildPremiumPanelEmbed(panel)],
        components: [buildPremiumSelectRow(panel.id)],
      }).catch(() => null);
      if (msg) await db.ticketPanel.update({ where: { id: panel.id }, data: { messageId: msg.id } });
      console.log("[AUTO-SETUP] ✅ Panel de tickets créé et posté dans 🎫・support.");
    }

    // ── Petits messages d'accueil dans les salons clés (une seule fois) ─────
    const postIfEmpty = async (ch: TextChannel, embed: EmbedBuilder) => {
      const msgs = await ch.messages.fetch({ limit: 1 }).catch(() => null);
      if (msgs && msgs.size > 0) return; // déjà du contenu, on ne touche à rien
      await ch.send({ embeds: [embed] }).catch(() => {});
    };

    await postIfEmpty(chReglement, new EmbedBuilder()
      .setColor(COLORS.green)
      .setTitle("📜 Règlement")
      .setDescription(
        "*Applicable à tous les membres. Rester sur le serveur vaut acceptation.*\n\n" +
        "**1️⃣ · Respect** — Aucune insulte, harcèlement ou discrimination.\n" +
        "**2️⃣ · Contenu** — Ni spam, ni publicité non autorisée, ni contenu inapproprié.\n" +
        "**3️⃣ · Salons** — Respectez le thème de chaque salon.\n" +
        "**4️⃣ · Vie privée** — Ne partagez jamais d'informations personnelles.\n" +
        "**5️⃣ · Modération** — Les décisions du staff sont définitives ; contestation via ticket uniquement.\n\n" +
        "> ✅ Une question ? Ouvrez un ticket, nous sommes là.\n*🌐 L'équipe — AdVision Studio*"
      ));

    await postIfEmpty(chAnnonces, new EmbedBuilder()
      .setColor(COLORS.green)
      .setTitle("📢 Bienvenue dans les annonces")
      .setDescription("C'est ici que AdVision Studio partage ses nouveautés : nouvelles réalisations, ouvertures, informations importantes. Reste à l'écoute ! 🌐"));

    await postIfEmpty(chPartenariats, new EmbedBuilder()
      .setColor(COLORS.gold)
      .setTitle("🤝 Partenariats")
      .setDescription("AdVision Studio s'associe à des structures qui partagent nos valeurs de qualité et de professionnalisme.\n\nIntéressé par un partenariat ? Ouvrez un ticket dans 🎫・support ! 🌐"));

    console.log("[AUTO-SETUP] 🎉 Provisionnement initial terminé — le serveur est prêt à l'emploi.");
  } catch (e) {
    console.error("[AUTO-SETUP] ⚠️ Provisionnement automatique interrompu (permissions manquantes ?) :", e);
    console.error("[AUTO-SETUP] Le bot a besoin de la permission « Gérer les salons » sur le serveur pour ce provisionnement initial. Configuration manuelle possible via /setup en attendant.");
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. PANELS DE TICKETS — redéployés si le message a été supprimé manuellement
// ═══════════════════════════════════════════════════════════════════════════════
async function checkPanelMessages(client: BotClient, guild: Guild): Promise<void> {
  const panels = await db.ticketPanel.findMany({ where: { isActive: true } });
  if (panels.length === 0) {
    console.log("[AUTO-SETUP] Aucun panel de tickets configuré — utilisez /setup → Tickets → ✨ Créer pour en poser un.");
    return;
  }

  let restored = 0;
  for (const panel of panels) {
    try {
      const ch = guild.channels.cache.get(panel.channelId) as TextChannel | undefined;
      if (!ch || ch.type !== ChannelType.GuildText) continue;

      if (panel.messageId) {
        const msg = await ch.messages.fetch(panel.messageId).catch(() => null);
        if (msg) continue; // déjà en place, rien à faire
      }

      const { buildPremiumPanelEmbed, buildPremiumSelectRow } = await import("../tickets/ticketManager.js");
      const msg = await ch.send({
        embeds:     [buildPremiumPanelEmbed(panel)],
        components: [buildPremiumSelectRow(panel.id)],
      });

      await db.ticketPanel.update({ where: { id: panel.id }, data: { messageId: msg.id } });
      invalidatePanelsCache();
      restored++;
      console.log(`[AUTO-SETUP] Panel "${panel.name}" redéployé dans #${panel.channelId}`);
    } catch (e) {
      console.warn(`[AUTO-SETUP] Panel "${panel.name}" — impossible de redéployer :`, e);
    }
  }

  if (restored > 0) console.log(`[AUTO-SETUP] ${restored} panel(s) restauré(s).`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 3. INTÉGRITÉ TICKETS — répare le statut désynchronisé au démarrage
// ═══════════════════════════════════════════════════════════════════════════════
async function checkTicketsIntegrity(guild: Guild): Promise<void> {
  let fixed = 0;

  // ── 1. Tickets "claimed"/"in_progress" sans claimerId → repasser en attente ──
  const orphanClaims = await db.ticket.findMany({
    where: { status: { in: ["claimed", "in_progress", "accepted"] }, claimerId: null },
  });
  for (const t of orphanClaims) {
    await db.ticket.update({ where: { id: t.id }, data: { status: "open" } });
    fixed++;
  }

  // ── 2. Tickets dont le salon Discord n'existe plus → fermer proprement ────
  const openTickets = await db.ticket.findMany({
    where: { status: { notIn: ["closed", "archived"] } },
  });
  for (const t of openTickets) {
    const ch = guild.channels.cache.get(t.channelId);
    if (!ch) {
      await db.ticket.update({
        where: { id: t.id },
        data:  { status: "closed", closedAt: new Date(), closedReason: "Salon supprimé (nettoyage auto)" },
      });
      fixed++;
    }
  }

  // ── 3. Tickets "claimed" dont le claimer n'est plus sur le serveur ────────
  const claimedTickets = await db.ticket.findMany({
    where: { status: { in: ["claimed", "in_progress", "accepted"] }, claimerId: { not: null } },
  });
  for (const t of claimedTickets) {
    if (!t.claimerId) continue;
    const member = await guild.members.fetch(t.claimerId).catch(() => null);
    if (!member) {
      await db.ticket.update({ where: { id: t.id }, data: { status: "open", claimerId: null, claimedAt: null } });
      fixed++;
    }
  }

  // ── 4. Backfill panel de suivi sur les anciens tickets sans panel ─────────
  const ticketsSansPanel = await db.ticket.findMany({
    where: { status: { notIn: ["closed", "archived"] }, statutPanelMessageId: null },
  });
  if (ticketsSansPanel.length > 0) {
    try {
      const { buildGenericPanelEmbed, buildGenericPanelRows, detectCategory } = await import("../tickets/genericStatusPanel.js");
      let posted = 0;
      for (const t of ticketsSansPanel) {
        const numStr    = String(t.number).padStart(4, "0");
        const category  = detectCategory(t.formResponses);
        if (!category) continue;
        const ch = guild.channels.cache.get(t.channelId) as TextChannel | undefined;
        if (!ch) continue;
        const msg = await ch.send({
          embeds:     [buildGenericPanelEmbed(category, numStr)],
          components: buildGenericPanelRows(category, t.id),
        }).catch(() => null);
        if (msg) {
          await db.ticket.update({ where: { id: t.id }, data: { statutPanelMessageId: msg.id } }).catch(() => {});
          posted++;
        }
      }
      if (posted > 0) console.log(`[AUTO-SETUP] ✅ Panel de suivi ajouté rétroactivement sur ${posted} ancien(s) ticket(s).`);
    } catch (e) {
      console.error("[AUTO-SETUP] ⚠️ Backfill panel de suivi :", e);
    }
  }

  if (fixed > 0) console.log(`[AUTO-SETUP] ✅ ${fixed} ticket(s) resynchronisé(s).`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 4. PERMISSIONS — vérifie que le bot a les permissions critiques
// ═══════════════════════════════════════════════════════════════════════════════
async function checkBotPermissions(_client: BotClient, guild: Guild): Promise<void> {
  const me = guild.members.me;
  if (!me) return;

  const required = [
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ReadMessageHistory,
  ];

  const missing = required.filter(p => !me.permissions.has(p));
  if (missing.length === 0) return;

  const names: Record<string, string> = {
    [String(PermissionFlagsBits.SendMessages)]:       "Envoyer des messages",
    [String(PermissionFlagsBits.EmbedLinks)]:         "Intégrer des liens",
    [String(PermissionFlagsBits.ManageChannels)]:     "Gérer les salons",
    [String(PermissionFlagsBits.ManageRoles)]:        "Gérer les rôles",
    [String(PermissionFlagsBits.ReadMessageHistory)]: "Lire l'historique",
  };

  const missingNames = missing.map(p => names[String(p)] ?? String(p));
  console.warn(`[AUTO-SETUP] ⚠️ Permissions manquantes sur le serveur : ${missingNames.join(", ")}`);

  // L'alerte n'est JAMAIS envoyée dans le salon système (souvent « discussion ») : salon d'alertes / de logs détecté, sinon message privé au propriétaire.
  const cfgAlert = await db.config.findFirst().catch(() => null);
  const logId = (cfgAlert as unknown as { logChannel?: string | null } | null)?.logChannel ?? null;
  const texts = [...guild.channels.cache.filter(c => isTextLikeType(c.type)).values()] as TextChannel[];
  const target = (logId ? texts.find(c => c.id === logId) : undefined) ?? pickChannel(texts, ["alertesbot", "alertes", "logs", "staff"]);
  const embed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle("⚠️ Permissions manquantes — AdVision Studio Assistant")
    .setDescription(
      `Le bot ne dispose pas de toutes les permissions nécessaires au bon fonctionnement.\n\n` +
      `**Permissions manquantes :**\n${missingNames.map(n => `• ${n}`).join("\n")}\n\n` +
      `Corrigez cela dans les paramètres du serveur pour que toutes les fonctionnalités soient opérationnelles.`
    )
    .setFooter({ text: "AdVision Studio • Alerte configuration" })
    .setTimestamp();
  if (target && me.permissionsIn(target).has(PermissionFlagsBits.SendMessages)) await target.send({ embeds: [embed] }).catch(() => {});
  else await (await guild.fetchOwner().catch(() => null))?.send({ embeds: [embed] }).catch(() => {});
}

// ═══════════════════════════════════════════════════════════════════════════════
// 5. WEBHOOK D'ALERTE CRASH — créé une seule fois si rien n'est configuré
// ═══════════════════════════════════════════════════════════════════════════════
async function ensureAlertWebhook(guild: Guild): Promise<string | null> {
  const existingChannel = guild.channels.cache.find(
    c => c.type === ChannelType.GuildText && channelNameMatches(c.name, "alertesbot")
  ) as TextChannel | undefined;

  const channel = existingChannel ?? await guild.channels.create({
    name:  "🚨-alertes-bot",
    type:  ChannelType.GuildText,
    topic: "Alertes automatiques si le bot rencontre une erreur critique.",
  }).catch(e => { console.warn("[AUTO-SETUP] Impossible de créer le salon alertes :", e); return null; });

  if (!channel) return null;
  if (!existingChannel) console.log('[AUTO-SETUP] ✅ Salon "🚨-alertes-bot" créé.');

  const webhooks = await channel.fetchWebhooks().catch(() => null);
  const existingHook = webhooks?.find(w => w.owner?.id === guild.client.user?.id);
  if (existingHook?.url) return existingHook.url;

  const created = await channel.createWebhook({
    name:   "AdVision Studio Assistant — Alertes",
    reason: "Webhook auto pour les alertes crash",
  }).catch(e => { console.warn("[AUTO-SETUP] Impossible de créer le webhook alertes (permission manquante ?) :", e); return null; });

  if (created) console.log("[AUTO-SETUP] ✅ Webhook d'alerte crash créé.");
  return created?.url ?? null;
}

async function checkAlertWebhook(guild: Guild): Promise<void> {
  const cfg = await db.config.findFirst();
  const existingUrl = (cfg as unknown as { alertWebhookUrl?: string | null })?.alertWebhookUrl;
  const envUrl = process.env["ALERT_WEBHOOK_URL"];
  // Un webhook d'un ANCIEN serveur (supprimé, ou d'un autre serveur) ne doit pas rester la destination des alertes : on le teste (lecture seule).
  const alive = async (url: string): Promise<boolean | null> => {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); if (r.status === 404 || r.status === 401) return false; if (!r.ok) return null; const j = await r.json() as { guild_id?: string }; return j.guild_id === guild.id; }
    catch { return null; }   // réseau indisponible : on ne touche à rien
  };
  if (envUrl && (await alive(envUrl)) === false) console.warn("[MIGRATION] ALERT_WEBHOOK_URL (variable Render) pointe vers un webhook introuvable ou d'un autre serveur : supprimez-la ou remplacez-la.");
  if (existingUrl) {
    if ((await alive(existingUrl)) !== false) return;
    console.warn("[MIGRATION] Le webhook d'alerte enregistré est introuvable ou appartient à un autre serveur : il est remplacé par un webhook du serveur actuel.");
  } else if (envUrl) return;

  const url = await ensureAlertWebhook(guild);
  if (url && cfg) {
    await db.config.update({ where: { id: cfg.id }, data: { alertWebhookUrl: url } as Record<string, unknown> }).catch(() => {});
  }
}

/** LECTURE SEULE (migration de serveur) : signale les salons/rôles enregistrés en base qui n'existent pas sur le serveur actuel.
 *  Rien n'est modifié ni supprimé : à re-choisir via /setup ou Admin → Réglages. */
export async function auditStoredDiscordIds(guild: Guild): Promise<string[]> {
  const bad: string[] = [];
  const ch = (id: unknown, label: string) => { if (typeof id === "string" && id && !guild.channels.cache.has(id)) bad.push(`${label}=${id}`); };
  const roles = (raw: unknown, label: string) => { try { for (const id of JSON.parse(String(raw ?? "[]")) as string[]) if (!guild.roles.cache.has(id)) bad.push(`${label}=${id}`); } catch { /* JSON illisible : ignoré */ } };
  const cfg = await db.config.findFirst().catch(() => null) as Record<string, unknown> | null;
  if (cfg) {
    for (const k of ["logChannel", "modLogChannel", "messageLogChannel", "memberLogChannel", "welcomeChannel", "leaveChannel", "starboardChannel", "avisChannel", "servicePanelChannel", "absencePanelChannel", "countingChannel", "suggestionChannel", "ticketCategory", "ticketLogChannel"]) ch(cfg[k], `Config.${k}`);
    for (const k of ["adminRoles", "modRoles", "ticketSupportRoles", "welcomeRoles", "automodExempt"]) roles(cfg[k], `Config.${k}`);
  }
  for (const p of await db.ticketPanel.findMany().catch(() => [])) { ch(p.channelId, `TicketPanel[${p.name}].channelId`); ch(p.categoryId, `TicketPanel[${p.name}].categoryId`); ch(p.transcriptChannel, `TicketPanel[${p.name}].transcriptChannel`); roles(p.supportRoles, `TicketPanel[${p.name}].supportRoles`); }
  for (const p of await db.studioPanel.findMany().catch(() => [])) ch(p.channelId, `StudioPanel[${p.key}].channelId`);
  for (const c of await db.siteDiscordConfig.findMany().catch(() => [])) { ch(c.newsChannelId, `SiteDiscordConfig[${c.sourceKey}].newsChannelId`); if (c.guildId && c.guildId !== guild.id) bad.push(`SiteDiscordConfig[${c.sourceKey}].guildId=${c.guildId}`); if (c.mentionRoleId && !guild.roles.cache.has(c.mentionRoleId)) bad.push(`SiteDiscordConfig[${c.sourceKey}].mentionRoleId=${c.mentionRoleId}`); }
  if (bad.length) console.warn(`[MIGRATION] ${bad.length} référence(s) Discord inconnue(s) sur ${guild.name} (anciennes valeurs conservées, rien n'est supprimé) : ${bad.slice(0, 40).join(" · ")}${bad.length > 40 ? " …" : ""}\n[MIGRATION] → Re-choisissez ces salons/rôles avec /setup (ou Admin du site → Réglages). Les panels de tickets se republient avec /config ticket deploy.`);
  else console.log("[MIGRATION] ✅ Toutes les références Discord enregistrées existent sur ce serveur.");
  return bad;
}
