// ═══════════════════════════════════════════════════════════════════════════════
// /absence — Déclaration et suivi des absences staff
//
// Permet à un membre du staff de signaler une absence à venir (motif + date de
// retour prévue), visible par l'équipe. Un panel cliquable ouvre un modal de
// déclaration ; la liste des absences en cours est consultable par le staff.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  ChannelType,
  MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type TextChannel,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, BOT_LOGO } from "../../utils/helpers.js";
import type { BotClient } from "../../client/BotClient.js";
import { syncAbsencePost } from "../../studio/absences.js";

const PREFIX = "absence";

export function buildAbsencePanelEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle("🌴 Déclarer une absence")
    .setDescription(
      "Tu pars en vacances, tu as un empêchement, tu vas être moins dispo pendant un moment ?\n" +
      "Clique sur le bouton ci-dessous pour prévenir l'équipe — pas besoin de te justifier en détail, juste de donner une idée de durée."
    )
    .setFooter({ text: "AdVision Studio • Réservé au staff" })
    .setThumbnail(BOT_LOGO)
    .setTimestamp();
}

export function buildAbsencePanelRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:declarer`).setLabel("Déclarer une absence").setEmoji("🌴").setStyle(ButtonStyle.Primary),
  );
}

export async function handleAbsenceButton(i: ButtonInteraction): Promise<boolean> {
  if (i.customId !== `${PREFIX}:declarer`) return false;

  const modal = new ModalBuilder().setCustomId(`${PREFIX}:modal`).setTitle("Déclarer une absence");
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder().setCustomId("motif").setLabel("Motif (bref)").setStyle(TextInputStyle.Short)
        .setPlaceholder("Vacances, examens, raisons perso…").setRequired(true).setMaxLength(200),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder().setCustomId("retour").setLabel("Date de retour prévue (JJ/MM/AAAA)").setStyle(TextInputStyle.Short)
        .setPlaceholder("Ex : 15/09/2026").setRequired(true).setMaxLength(10),
    ),
  );
  await i.showModal(modal);
  return true;
}

export async function handleAbsenceModal(i: ModalSubmitInteraction, client: BotClient): Promise<boolean> {
  if (i.customId !== `${PREFIX}:modal`) return false;

  const motif     = i.fields.getTextInputValue("motif");
  const retourRaw = i.fields.getTextInputValue("retour");

  const m = retourRaw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) {
    await i.reply({ embeds: [em.err("Format de date invalide. Utilise JJ/MM/AAAA (ex : 15/09/2026).")], flags: MessageFlags.Ephemeral });
    return true;
  }
  const [, dd, mm, yyyy] = m;
  const dateRetour = new Date(Number(yyyy), Number(mm) - 1, Number(dd), 23, 59);   // fin de journée : « aujourd'hui » est accepté
  const realDate = dateRetour.getDate() === Number(dd) && dateRetour.getMonth() === Number(mm) - 1;   // 31/02 devenait le 3 mars
  if (isNaN(dateRetour.getTime()) || !realDate || dateRetour < new Date()) {
    await i.reply({ embeds: [em.err("Date invalide ou déjà passée.")], flags: MessageFlags.Ephemeral });
    return true;
  }

  const absence = await db.absence.create({
    data: { userId: i.user.id, motif, dateRetourPrevue: dateRetour, channelId: i.channelId ?? undefined },
  });

  await i.reply({ embeds: [em.ok(`🌴 Absence déclarée jusqu'au **${retourRaw}**. L'équipe est prévenue, bon repos !`)], flags: MessageFlags.Ephemeral });
  await syncAbsencePost(client, absence.id);   // post étiqueté dans le forum des absences (si un forum existe)

  // Log dans le salon logs si configuré, pour info de l'équipe
  try {
    const cfg  = await db.config.findFirst();
    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    const logCh = cfg?.logChannel ? guild?.channels.cache.get(cfg.logChannel) as TextChannel | undefined : undefined;
    await logCh?.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.gold)
        .setTitle("Nouvelle absence déclarée (le motif reste réservé aux responsables)")
        .addFields(
          { name: "Membre",  value: `${i.user}`, inline: true },
          { name: "Retour prévu", value: retourRaw, inline: true },
        )
        .setTimestamp()],
    });
  } catch { /* log optionnel */ }

  void absence;
  return true;
}

export default {
  data: new SlashCommandBuilder()
    .setName("absence")
    .setDescription("🌴 Gestion des absences staff")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand(s => s.setName("panel").setDescription("Poster le panel de déclaration d'absence (salon texte, forum ou post de forum)")
      .addChannelOption(o => o.setName("salon").setDescription("Forum ou salon où le publier (par défaut : ici)").addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum)))
    .addSubcommand(s => s.setName("liste").setDescription("Voir les absences en cours"))
    .addSubcommand(s => s
      .setName("terminer")
      .setDescription("Marquer une absence comme terminée (retour anticipé ou confirmé)")
      .addUserOption(o => o.setName("membre").setDescription("Membre concerné").setRequired(true))) as SlashCommandBuilder,

  async execute(i, client: BotClient) {
    const sub = i.options.getSubcommand();

    if (sub === "panel") {
      // Même voie unique que /panel absences et /setup : le panel est actualisé, jamais dupliqué.
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { publishPanel } = await import("../../studio/panels/build.js");
        const known = await db.studioPanel.findUnique({ where: { key: "absences" } });
        const chosenCh = i.options.getChannel("salon")?.id ?? null;
        const r = await publishPanel(client, "absences", chosenCh ?? known?.channelId ?? i.channelId, i.user.id, chosenCh ? null : i.channelId);
        await i.editReply({ embeds: [em.ok(`Panel des absences ${r.action} dans <#${r.channelId}>.`)] });
      } catch (e) {
        await i.editReply({ embeds: [em.err(`Publication impossible : ${e instanceof Error ? e.message : "erreur inconnue"}. Vérifiez les permissions du bot (voir les salons, envoyer des messages, créer des posts, gérer les fils).`)] });
      }
      return;
    }

    if (sub === "liste") {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const actives = await db.absence.findMany({ where: { terminee: false }, orderBy: { dateRetourPrevue: "asc" } });

      if (actives.length === 0) {
        await i.editReply({ embeds: [em.info("🌴 Aucune absence en cours", "Tout le monde est disponible !")] });
        return;
      }

      const lines = actives.map(a =>
        `🌴 <@${a.userId}> — retour prévu <t:${Math.floor(a.dateRetourPrevue.getTime() / 1000)}:D> · *${a.motif}*`
      );
      await i.editReply({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.gold)
          .setTitle("🌴 Absences en cours")
          .setDescription(lines.join("\n"))
          .setFooter({ text: `${actives.length} absence(s) active(s)` })
          .setTimestamp()],
      });
      return;
    }

    if (sub === "terminer") {
      const membre = i.options.getUser("membre", true);
      const active  = await db.absence.findFirst({ where: { userId: membre.id, terminee: false }, orderBy: { dateRetourPrevue: "asc" } });
      if (!active) {
        await i.reply({ embeds: [em.warn(`Aucune absence active trouvée pour ${membre}.`)], flags: MessageFlags.Ephemeral });
        return;
      }
      await db.absence.update({ where: { id: active.id }, data: { terminee: true, dateRetourReel: new Date() } });
      await syncAbsencePost(client, active.id);   // étiquette « Terminée », post verrouillé et archivé
      await i.reply({ embeds: [em.ok(`✅ Absence de ${membre} marquée comme terminée. Bon retour !`)], flags: MessageFlags.Ephemeral });
    }
  },
} satisfies Command;
