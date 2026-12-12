// Commandes utilitaires courtes regroupées dans un seul fichier (limite de 100 fichiers par dépôt GitHub) : /help /prestations /services /demande /assistant /status /projet.
// Le chargeur (BotClient.loadCommands, deploy.ts) lit tous les exports nommés ; la catégorie reste « utility » (nom du dossier).
import { SlashCommandBuilder, MessageFlags, type GuildMember, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { prestationListPayload } from "../../studio/panels/router.js";
import { asEphemeral, buildPanel } from "../../studio/panels/build.js";
import { db } from "../../services/database.js";
import { em, isStaffMember, COLORS, BOT_LOGO } from "../../utils/helpers.js";
import { demandeEmbed, demandeTicketRow } from "../../studio/panels/router.js";
import { answerQuestion, allowAsk } from "../../studio/panelKit.js";
import type { BotClient } from "../../client/BotClient.js";
import { getSettings } from "../../studio/settings.js";
import aide from "./aide.js";

// /help — alias de /aide (même menu, même contenu)

export const helpCmd = {
  data: new SlashCommandBuilder().setName("help").setDescription("📖 Afficher l'aide d'AdVision Studio Assistant"),
  execute: (i, client) => (aide as unknown as Command).execute(i, client),
} as unknown as Command;

// /prestations — Prestations actives (jamais celles désactivées, archivées ou masquées)

export const prestationsCmd = {
  data: new SlashCommandBuilder().setName("prestations").setDescription("Consulter les prestations actuellement proposées"),
  async execute(i) { await i.reply({ ...(await prestationListPayload("all", 0)), flags: MessageFlags.Ephemeral }); },
} as unknown as Command;

// ═══════════════════════════════════════════════════════════════════════════════
// /services — Catégories de services (lues en base : modifiables depuis le dashboard)
// ═══════════════════════════════════════════════════════════════════════════════

export const servicesCmd = {
  data: new SlashCommandBuilder().setName("services").setDescription("Découvrir les services d'AdVision Studio"),
  async execute(i) {
    const { _panelId, ...payload } = await buildPanel("services", i.channelId);
    void _panelId;
    await i.reply(asEphemeral(payload));
  },
} as unknown as Command;

// /demande <référence> — Retrouver une demande (site ou Discord) depuis Discord, et ouvrir son ticket (réservé au staff)

export const demandeCmd = {
  data: new SlashCommandBuilder().setName("demande").setDescription("🔎 Retrouver une demande par sa référence (équipe uniquement)")
    .addStringOption(o => o.setName("ref").setDescription("Référence de la demande (ex. D-1042)").setRequired(true).setMaxLength(40)),
  async execute(i) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
      await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral }); return;
    }
    const ref = i.options.getString("ref", true).trim();
    const d = await db.demande.findFirst({ where: { ref: { equals: ref, mode: "insensitive" } } }).catch(() => null);
    if (!d) { await i.reply({ embeds: [em.err(`Aucune demande « ${ref.slice(0, 40)} ».`)], flags: MessageFlags.Ephemeral }); return; }
    await i.reply({ embeds: [demandeEmbed(d)], components: [demandeTicketRow(d.id, !!d.ticketChannelId)], flags: MessageFlags.Ephemeral });
  },
} as unknown as Command;

// /assistant — Poser une question à AdVision Studio Assistant (IA facultative, repli FAQ)

export const assistantCmd = {
  data: new SlashCommandBuilder().setName("assistant").setDescription("💬 Poser une question à AdVision Studio Assistant")
    .addStringOption(o => o.setName("question").setDescription("Votre question (services, déroulement, projet…)").setRequired(true).setMaxLength(500)),
  async execute(i) {
    const gate = allowAsk(i.user.id);
    if (!gate.ok) { await i.reply({ content: gate.reason, flags: MessageFlags.Ephemeral }); return; }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await answerQuestion(i.options.getString("question", true));
    await i.editReply({ embeds: [new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio Assistant", iconURL: BOT_LOGO }).setDescription(r.text)
      .setFooter({ text: r.source === "ia" ? "Réponse générée automatiquement — pour une demande précise, ouvrez un ticket (/ticket ouvrir)" : r.source === "faq-repli" ? "Assistant IA indisponible : réponse de base — ouvrez un ticket (/ticket ouvrir) pour l'équipe" : "Réponse de base — ouvrez un ticket (/ticket ouvrir) pour échanger avec l'équipe" })] });
  },
} as unknown as Command;

// /status — État du bot (réservé au staff — vérification côté serveur)

export const statusCmd = {
  data: new SlashCommandBuilder().setName("status").setDescription("🟢 État du bot (équipe uniquement)"),
  async execute(i, client: BotClient) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
      await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
      return;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const h = await client.healthCheck().catch(() => null);
    const st = await getSettings().catch(() => null);
    const notifOk = st ? !!(st.notifyChannelId || (await db.config.findFirst().catch(() => null))?.logChannel) : false;
    const min = h ? Math.floor(h.uptime / 60000) : 0;
    await i.editReply({ embeds: [new EmbedBuilder().setColor(h ? COLORS.green : COLORS.red).setTitle("🟢 AdVision Studio Assistant — État")
      .addFields(
        { name: "Discord",  value: h ? `${h.ws} ms` : "⚠️ indisponible", inline: true },
        { name: "Base de données", value: h ? `${h.db} ms` : "⚠️ indisponible", inline: true },
        { name: "Uptime",   value: `${Math.floor(min / 60)} h ${min % 60} min`, inline: true },
        { name: "Notifications", value: notifOk ? "✅ salon configuré" : "⚠️ aucun salon configuré (Admin du site → Réglages)", inline: true },
        { name: "Assistant IA", value: process.env["AI_API_KEY"] ? "✅ configuré (facultatif)" : "➖ non configuré (réponses de base)", inline: true },
      ).setTimestamp()] });
  },
} as unknown as Command;

// ═══════════════════════════════════════════════════════════════════════════════
// /projet — Commencer une demande de projet (formulaire détaillé) + rappel du parcours
// ═══════════════════════════════════════════════════════════════════════════════

export const projetCmd = {
  data: new SlashCommandBuilder().setName("projet").setDescription("Commencer une demande : montage vidéo ou serveur Discord"),
  async execute(i) {
    const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio  |  Your story, edited. Your community, built.", iconURL: BOT_LOGO })
      .setTitle("Soumettre votre projet")
      .setDescription("Le formulaire se remplit en quelques étapes ; seules les informations essentielles sont obligatoires. Vous vérifiez un récapitulatif avant l'envoi.")
      .addFields(
        { name: "Parcours", value: "1. Présentation du besoin\n2. Analyse du projet\n3. Définition du concept\n4. Évaluation et devis\n5. Production\n6. Livraison selon les conditions convenues" },
        { name: "À savoir", value: "Une demande n'est ni une commande acceptée, ni un devis validé. Tarif, délais et conditions sont confirmés après étude." },
      );
    await i.reply({
      embeds: [e], flags: MessageFlags.Ephemeral,
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("adv:c:commande").setLabel("Passer une commande").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("adv:c:devis").setLabel("Demander un devis").setStyle(ButtonStyle.Secondary),
      )],
    });
  },
} as unknown as Command;
