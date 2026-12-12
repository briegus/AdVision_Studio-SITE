import { MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  PermissionsBitField,
  type TextChannel,
  type GuildChannel,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, STATUS_LABEL, PRIORITY_LABEL , safeJsonParse } from "../../utils/helpers.js";
import { closeTicket } from "../../tickets/ticketConstants.js";

export default {
  data: new SlashCommandBuilder()
    .setName("ticket")
    .setDescription("🎫 Gestion des tickets")
    .setDMPermission(false)
    .addSubcommand(s => s.setName("ouvrir")  .setDescription("🎫 Ouvrir un ticket (projet, devis, question, assistance)"))
    .addSubcommand(s => s.setName("close")   .setDescription("🔒 Fermer ce ticket").addStringOption(o => o.setName("raison").setDescription("Raison").setMaxLength(300)))
    .addSubcommand(s => s.setName("claim")   .setDescription("✋ Prendre en charge ce ticket"))
    .addSubcommand(s => s.setName("unclaim") .setDescription("↩️ Libérer ce ticket"))
    .addSubcommand(s => s.setName("add")     .setDescription("➕ Ajouter un membre").addUserOption(o => o.setName("membre").setDescription("Membre à ajouter").setRequired(true)))
    .addSubcommand(s => s.setName("remove")  .setDescription("➖ Retirer un membre").addUserOption(o => o.setName("membre").setDescription("Membre à retirer").setRequired(true)))
    .addSubcommand(s => s.setName("rename")  .setDescription("✏️ Renommer le ticket").addStringOption(o => o.setName("nom").setDescription("Nouveau nom").setRequired(true).setMaxLength(100)))
    .addSubcommand(s => s.setName("info")    .setDescription("ℹ️ Infos sur ce ticket"))
    .addSubcommand(s => s.setName("list")    .setDescription("📋 Lister les tickets ouverts")),

  async execute(i, client) {
    const sub = i.options.getSubcommand();

    // ouvrir : accessible à tous — même menu et même flux que le panel (formulaire → salon privé → demande enregistrée)
    if (sub === "ouvrir") {
      const panel = await db.ticketPanel.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
      if (!panel) {
        await i.reply({ embeds: [em.err("Le système de tickets n'est pas encore configuré. Un administrateur doit poser le panel (/setup).")], flags: MessageFlags.Ephemeral });
        return;
      }
      const { buildPremiumSelectRow } = await import("../../tickets/ticketManager.js");
      await i.reply({
        embeds: [em.info("🎫 Ouvrir un ticket", "Choisissez la catégorie de votre demande. Un salon privé sera créé, visible uniquement par vous et l'équipe AdVision Studio.")],
        components: [buildPremiumSelectRow(panel.id)], flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // list ne nécessite pas d'être dans un ticket
    if (sub === "list") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les salons** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const tickets = await db.ticket.findMany({
        where:   { status: { not: "closed" } },
        include: { panel: true },
        orderBy: { openedAt: "desc" },
        take:    25,
      });
      const e = new EmbedBuilder().setColor(COLORS.blue)
        .setTitle("📋 Tickets ouverts")
        .setDescription(
          tickets.length > 0
            ? tickets.map(t =>
                `${STATUS_LABEL[t.status] ?? t.status} **#${String(t.number).padStart(4,"0")}** · <@${t.creatorId}> · <#${t.channelId}>${t.claimerId ? ` · ✋ <@${t.claimerId}>` : ""}`
              ).join("\n")
            : "Aucun ticket ouvert."
        )
        .setFooter({ text: `${tickets.length} ticket(s)` })
        .setTimestamp();
      await i.editReply({ embeds: [e] });
      return;
    }

    // Pour toutes les autres sous-commandes, on cherche le ticket du salon
    const ticket = await db.ticket.findFirst({
      where:   { channelId: i.channelId! },
      include: { panel: true },
    });

    if (!ticket) {
      await i.reply({ embeds: [em.err("Ce salon n'est pas un ticket.")], flags: MessageFlags.Ephemeral });
      return;
    }

    // Vérifier permissions staff
    const supportRoles: string[] = safeJsonParse<string[]>(ticket.panel.supportRoles, []);
    const isStaff    = supportRoles.some(r => i.member && "roles" in i.member && ("cache" in i.member.roles ? i.member.roles.cache.has(r) : false));
    const isCreator  = ticket.creatorId === i.user.id;
    const isAdmin    = i.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false;

    switch (sub) {
      // ── CLOSE ──────────────────────────────────────────────
      case "close": {
        if (!isStaff && !isCreator && !isAdmin) {
          await i.reply({ embeds: [em.err("Seul le créateur ou le staff peut fermer ce ticket.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          await closeTicket({ ticketId: ticket.id, reason, guild: i.guild!, closerId: i.user.id });
          await i.editReply({ embeds: [em.ok("Ticket fermé.")] });
        } catch (e) {
          console.error("[TICKET CLOSE]", e);
          await i.editReply({ embeds: [em.err("Erreur lors de la fermeture.")] });
        }
        break;
      }

      // ── CLAIM ──────────────────────────────────────────────
      case "claim": {
        if (!isStaff && !isAdmin) {
          await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
          return;
        }
        if (ticket.claimerId) {
          await i.reply({ embeds: [em.err(`Déjà pris en charge par <@${ticket.claimerId}>.`)], flags: MessageFlags.Ephemeral });
          return;
        }
        await db.ticket.update({ where: { id: ticket.id }, data: { claimerId: i.user.id, status: "claimed", claimedAt: new Date() } });
        await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.green).setDescription(`✋  ${i.user} prend en charge ce ticket.`)] });
        break;
      }

      // ── UNCLAIM ────────────────────────────────────────────
      case "unclaim": {
        if (ticket.claimerId !== i.user.id && !isAdmin) {
          await i.reply({ embeds: [em.err("Vous n'avez pas ce ticket en charge.")], flags: MessageFlags.Ephemeral });
          return;
        }
        await db.ticket.update({ where: { id: ticket.id }, data: { claimerId: null, status: "open", claimedAt: null } });
        await i.reply({ embeds: [em.ok("↩️  Ticket libéré.")] });
        break;
      }

      // ── ADD ────────────────────────────────────────────────
      case "add": {
        if (!isStaff && !isAdmin) { await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral }); return; }
        const target = i.options.getUser("membre", true);
        const ch = i.channel as GuildChannel;
        await ch.permissionOverwrites.create(target.id, {
          ViewChannel:        true,
          SendMessages:       true,
          ReadMessageHistory: true,
        });
        await i.reply({ embeds: [em.ok(`✅  ${target} ajouté au ticket.`)] });
        break;
      }

      // ── REMOVE ─────────────────────────────────────────────
      case "remove": {
        if (!isStaff && !isAdmin) { await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral }); return; }
        const target = i.options.getUser("membre", true);
        if (target.id === ticket.creatorId) {
          await i.reply({ embeds: [em.err("Impossible de retirer le créateur du ticket.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const ch = i.channel as GuildChannel;
        await ch.permissionOverwrites.delete(target.id).catch(() => {});
        await i.reply({ embeds: [em.ok(`✅  ${target} retiré du ticket.`)] });
        break;
      }

      // ── RENAME ─────────────────────────────────────────────
      case "rename": {
        if (!isStaff && !isAdmin) { await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral }); return; }
        const nom = i.options.getString("nom", true).slice(0, 100);
        const ch  = i.channel as TextChannel;
        await ch.edit({ name: nom });
        await i.reply({ embeds: [em.ok(`✅  Ticket renommé en \`${nom}\``)], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── INFO ───────────────────────────────────────────────
      case "info": {
        const msgCount = await db.ticketMessage.count({ where: { ticketId: ticket.id } });
        const e = new EmbedBuilder().setColor(COLORS.blue)
          .setTitle(`🎫 Ticket #${String(ticket.number).padStart(4, "0")}`)
          .addFields(
            { name: "Panel",      value: ticket.panel.name,                                       inline: true },
            { name: "Statut",     value: STATUS_LABEL[ticket.status]   ?? ticket.status,          inline: true },
            { name: "Priorité",   value: PRIORITY_LABEL[ticket.priority] ?? ticket.priority,      inline: true },
            { name: "Créateur",   value: `<@${ticket.creatorId}>`,                                inline: true },
            { name: "Staff",      value: ticket.claimerId ? `<@${ticket.claimerId}>` : "Libre",   inline: true },
            { name: "Ouvert",     value: `<t:${Math.floor(ticket.openedAt.getTime() / 1000)}:R>`, inline: true },
            { name: "Messages",   value: String(msgCount),                                        inline: true },
          )
          .setTimestamp();
        await i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
        break;
      }
    }
  },
} satisfies Command;
