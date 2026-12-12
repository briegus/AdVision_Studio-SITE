// ═══════════════════════════════════════════════════════════════════════════════
// /moi — Dashboard personnel du membre staff
// ═══════════════════════════════════════════════════════════════════════════════
import {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { COLORS } from "../../utils/helpers.js";

const GRADE_LABELS: Record<string, string> = {
  fondateur:        "👑 Fondateur",
  co_fondateur:      "🤝 Co-fondateur",
  responsable:       "🏅 Responsable",
  haut_grade:        "⭐ Haut Gradé",
  membre_confirme:   "✅ Membre Confirmé",
  membre_debutant:   "🌱 Membre Débutant",
};

const GRADE_ORDER = [
  "membre_debutant", "membre_confirme", "haut_grade",
  "responsable", "co_fondateur", "fondateur",
];

export default {
  data: new SlashCommandBuilder()
    .setName("moi")
    .setDescription("📊 Voir mon dashboard staff") as SlashCommandBuilder,

  async execute(i) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    const userId = i.user.id;
    const now    = new Date();
    const lundi  = new Date(now);
    lundi.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    lundi.setHours(0, 0, 0, 0);

    // ── Données en parallèle ─────────────────────────────────────────────
    const [lastPromo, ticketsOuverts, ticketsTraitesWeek, ticketsTraitesTotal, deliveredTickets] = await Promise.all([
      db.promotion.findFirst({
        where:   { userId },
        orderBy: { createdAt: "desc" },
      }),
      db.ticket.count({
        where: { creatorId: userId, status: { notIn: ["closed", "archived"] } },
      }),
      db.ticket.count({
        where: {
          claimerId: userId,
          status:    { in: ["delivered", "closed"] },
          claimedAt: { gte: lundi },
        },
      }),
      db.ticket.count({
        where: { claimerId: userId, status: { in: ["delivered", "closed"] } },
      }),
      db.ticket.findMany({
        where:  { claimerId: userId, status: "delivered" },
        select: { id: true },
      }),
    ]);

    // ── Note moyenne reçue (avis clients sur les prestations traitées par ce membre) ──
    const avis = deliveredTickets.length
      ? await db.avis.findMany({ where: { ticketId: { in: deliveredTickets.map(t => t.id) } } })
      : [];
    const noteMoyenne = avis.length ? avis.reduce((s, a) => s + a.note, 0) / avis.length : null;

    // ── Grade ────────────────────────────────────────────────────────────
    const gradeActuel = lastPromo?.toGrade ?? null;
    const gradeLabel  = gradeActuel ? (GRADE_LABELS[gradeActuel] ?? gradeActuel) : "Aucun grade";
    const gradeIdx    = gradeActuel ? GRADE_ORDER.indexOf(gradeActuel) : -1;
    const nextGrade   = gradeIdx >= 0 && gradeIdx < GRADE_ORDER.length - 1 ? GRADE_ORDER[gradeIdx + 1] : null;
    const nextLabel   = nextGrade ? (GRADE_LABELS[nextGrade] ?? nextGrade) : "👑 Grade maximum";

    // ── Embed dashboard ──────────────────────────────────────────────────
    const embed = new EmbedBuilder()
      .setColor(gradeActuel ? 0xC9CDD4 : COLORS.gray)
      .setTitle(`📊 Mon dashboard — ${i.user.displayName}`)
      .setThumbnail(i.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
      .addFields(
        {
          name:  "👔 Grade actuel",
          value: gradeLabel + (lastPromo ? `\n*Depuis <t:${Math.floor(lastPromo.createdAt.getTime() / 1000)}:R>*` : ""),
          inline: true,
        },
        {
          name:  "🎯 Prochain grade",
          value: nextLabel,
          inline: true,
        },
        { name: "\u200b", value: "\u200b", inline: false },
        {
          name:  "🎫 Tickets ouverts",
          value: String(ticketsOuverts),
          inline: true,
        },
        {
          name:  "📦 Demandes traitées (semaine)",
          value: String(ticketsTraitesWeek),
          inline: true,
        },
        { name: "\u200b", value: "\u200b", inline: false },
        {
          name:  "📦 Demandes traitées (total)",
          value: String(ticketsTraitesTotal),
          inline: true,
        },
        {
          name:  "⭐ Note moyenne reçue",
          value: noteMoyenne !== null ? `${"⭐".repeat(Math.round(noteMoyenne))} **${noteMoyenne.toFixed(1)}/5** (${avis.length} avis)` : "Pas encore d'avis",
          inline: true,
        },
      )
      .setFooter({ text: "AdVision Studio • Dashboard staff • Semaine en cours" })
      .setTimestamp();

    await i.editReply({ embeds: [embed] });
  },
} satisfies Command;
