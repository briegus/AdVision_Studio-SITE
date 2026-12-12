// ═══════════════════════════════════════════════════════════════════════════════
// /service — Prise de service staff (pointeuse)
//
// Permet à un membre du staff de signaler qu'il commence/termine une session
// de travail (développement, gestion de tickets, modération...). Génère un
// panel cliquable posté dans le salon staff dédié, plus une commande pour
// consulter qui est actuellement en service.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ButtonInteraction,
  type GuildMember,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, dur, BOT_LOGO, isStaffMember } from "../../utils/helpers.js";

const PREFIX = "service";

export function buildServicePanelEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.green)
    .setTitle("🕓 Prise de service")
    .setDescription(
      "Réservé à l'équipe.\n\n" +
      "🟢 **Commencer** : vous apparaissez « en service ».\n" +
      "🔴 **Terminer** : la durée de votre session est enregistrée.\n" +
      "👥 **En service** : voir qui est actif et votre propre statut.\n\n" +
      "-# Une session oubliée est clôturée automatiquement au bout de 12 h."
    )
    .setFooter({ text: "AdVision Studio • Équipe" })
    .setThumbnail(BOT_LOGO);
}

export function buildServicePanelRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:start`).setLabel("Commencer").setEmoji("🟢").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${PREFIX}:stop`).setLabel("Terminer").setEmoji("🔴").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`${PREFIX}:list`).setLabel("En service").setEmoji("👥").setStyle(ButtonStyle.Secondary),
  );
}

/** Une session ouverte depuis plus de ce délai est considérée comme oubliée : elle est clôturée à la durée plafond, jamais comptée en entier. */
export const MAX_SESSION_MS = 12 * 3600_000;
const ts = (d: Date): string => `<t:${Math.floor(d.getTime() / 1000)}:R>`;

/** Clôture les sessions oubliées (> 12 h). Les heures enregistrées restent donc plausibles. */
export async function closeStaleSessions(userId?: string): Promise<number> {
  const limit = new Date(Date.now() - MAX_SESSION_MS);
  const stale = await db.priseDeService.findMany({ where: { endedAt: null, startedAt: { lt: limit }, ...(userId ? { userId } : {}) } });
  for (const a of stale) {
    const endedAt = new Date(a.startedAt.getTime() + MAX_SESSION_MS);
    await db.priseDeService.update({ where: { id: a.id }, data: { endedAt, duration: Math.floor(MAX_SESSION_MS / 1000), note: "Clôturée automatiquement (session oubliée)" } });
  }
  return stale.length;
}

async function todayTotalSeconds(userId: string): Promise<number> {
  const since = new Date(); since.setHours(0, 0, 0, 0);
  const rows = await db.priseDeService.findMany({ where: { userId, startedAt: { gte: since }, endedAt: { not: null } }, select: { duration: true } });
  return rows.reduce((t, r) => t + (r.duration ?? 0), 0);
}

export async function handleServiceButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}:`)) return false;
  const action = i.customId.split(":")[1];
  if (action !== "start" && action !== "stop" && action !== "list") return false;

  // Réservé à l'équipe (le panel l'annonçait mais ne le vérifiait pas)
  const member = i.member as GuildMember | null;
  if (!(await isStaffMember(member, i.memberPermissions))) {
    await i.reply({ embeds: [em.err("Ce panel est réservé à l'équipe.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  await closeStaleSessions(i.user.id).catch(() => 0);

  if (action === "start") {
    const active = await db.priseDeService.findFirst({ where: { userId: i.user.id, endedAt: null } });
    if (active) {
      await i.reply({ embeds: [em.warn(`Vous êtes déjà en service depuis ${ts(active.startedAt)}. Cliquez sur **Terminer** pour clôturer la session.`)], flags: MessageFlags.Ephemeral });
      return true;
    }
    const row = await db.priseDeService.create({ data: { userId: i.user.id, channelId: i.channelId ?? undefined } });
    await i.reply({ embeds: [em.ok(`🟢 **En service** depuis ${ts(row.startedAt)}. Cliquez sur **Terminer** à la fin de votre session.`)], flags: MessageFlags.Ephemeral });
    return true;
  }

  if (action === "stop") {
    const active = await db.priseDeService.findFirst({ where: { userId: i.user.id, endedAt: null }, orderBy: { startedAt: "desc" } });
    if (!active) {
      await i.reply({ embeds: [em.warn("Vous n'êtes pas en service. Cliquez sur **Commencer** pour démarrer une session.")], flags: MessageFlags.Ephemeral });
      return true;
    }
    const endedAt  = new Date();
    const duration = Math.floor((endedAt.getTime() - active.startedAt.getTime()) / 1000);
    await db.priseDeService.update({ where: { id: active.id }, data: { endedAt, duration } });
    const total = await todayTotalSeconds(i.user.id);
    await i.reply({ embeds: [em.ok(`🔴 **Hors service.** Session : **${dur(duration * 1000)}** · total aujourd'hui : **${dur(total * 1000)}**.`)], flags: MessageFlags.Ephemeral });
    return true;
  }

  // list : qui est en service + statut de l'utilisateur
  const actifs = await db.priseDeService.findMany({ where: { endedAt: null }, orderBy: { startedAt: "asc" } });
  const mine = actifs.find(a => a.userId === i.user.id);
  const lines = actifs.map(a => `🟢 <@${a.userId}> — depuis ${ts(a.startedAt)}`);
  await i.reply({
    embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("👥 Équipe en service")
      .setDescription((lines.length ? lines.join("\n") : "Personne n'est en service pour le moment.") + `\n\n**Votre statut :** ${mine ? `🟢 en service depuis ${ts(mine.startedAt)}` : "⚪ hors service"}`)],
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

export default {
  data: new SlashCommandBuilder()
    .setName("service")
    .setDescription("🕓 Prise de service staff")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand(s => s.setName("panel").setDescription("Poster le panel de prise de service dans ce salon"))
    .addSubcommand(s => s.setName("actifs").setDescription("Voir qui est actuellement en service")) as SlashCommandBuilder,

  async execute(i) {
    const sub = i.options.getSubcommand();

    if (sub === "panel") {
      // Une seule voie de publication (même mécanisme que /panel service et /setup) : jamais de doublon.
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { publishPanel } = await import("../../studio/panels/build.js");
        const known = await db.studioPanel.findUnique({ where: { key: "service" } });
        const r = await publishPanel(i.client, "service", known?.channelId ?? i.channelId, i.user.id, i.channelId);
        await i.editReply({ embeds: [em.ok(`Panel de prise de service ${r.action} dans <#${r.channelId}>.`)] });
      } catch (e) {
        await i.editReply({ embeds: [em.err(`Publication impossible : ${e instanceof Error ? e.message : "erreur inconnue"}. Vérifiez les permissions du bot.`)] });
      }
      return;
    }

    if (sub === "actifs") {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await closeStaleSessions().catch(() => 0);
      const actifs = await db.priseDeService.findMany({ where: { endedAt: null }, orderBy: { startedAt: "asc" } });

      if (actifs.length === 0) {
        await i.editReply({ embeds: [em.info("🕓 Personne en service", "Aucun membre du staff n'est actuellement en session active.")] });
        return;
      }

      const lines = actifs.map(a => `🟢 <@${a.userId}> — depuis <t:${Math.floor(a.startedAt.getTime() / 1000)}:R>`);
      await i.editReply({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.green)
          .setTitle("🕓 Staff actuellement en service")
          .setDescription(lines.join("\n"))
          .setFooter({ text: `${actifs.length} session(s) active(s)` })
          .setTimestamp()],
      });
    }
  },
} satisfies Command;
