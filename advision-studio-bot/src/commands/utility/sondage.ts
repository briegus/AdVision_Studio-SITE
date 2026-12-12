// ═══════════════════════════════════════════════════════════════════════════════
// /sondage — Sondages avec boutons natifs Discord (pas des réactions)
// Avantages : votes comptés en DB, anonymat possible, résultats en temps réel
// ═══════════════════════════════════════════════════════════════════════════════
import { MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type TextChannel,
  ComponentType,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, parseDuration , safeJsonParse } from "../../utils/helpers.js";

// Emojis pour les options (max 10)
const OPTION_EMOJIS = ["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣","7️⃣","8️⃣","9️⃣","🔟"];
const PROGRESS_FILLED  = "█";
const PROGRESS_EMPTY   = "░";

export function buildSondageEmbed(
  question:  string,
  options:   string[],
  votes:     Record<string, string[]>,
  authorName: string,
  endsAt:    Date | null,
  ended:     boolean,
  anonymous: boolean,
): EmbedBuilder {
  const totalVotes = Object.values(votes).reduce((acc, v) => acc + v.length, 0);

  const lines = options.map((opt, idx) => {
    const count = votes[String(idx)]?.length ?? 0;
    const pct   = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
    const fill  = Math.round(pct / 10);
    const bar   = PROGRESS_FILLED.repeat(fill) + PROGRESS_EMPTY.repeat(10 - fill);
    return `${OPTION_EMOJIS[idx]} **${opt}**\n\`${bar}\` **${pct}%** — ${count} vote(s)`;
  });

  const color = ended ? COLORS.gray : COLORS.blue;
  const e = new EmbedBuilder()
    .setColor(color)
    .setTitle(`📊  ${question}`)
    .setDescription(lines.join("\n\n"))
    .addFields(
      { name: "🗳️ Total votes", value: String(totalVotes),                              inline: true },
      { name: "👁️ Type",        value: anonymous ? "Anonyme" : "Public",                inline: true },
      { name: ended ? "✅ Terminé" : "⏰ Se termine", value: endsAt ? `<t:${Math.floor(endsAt.getTime()/1000)}:R>` : "Pas de limite", inline: true },
    )
    .setFooter({ text: `Sondage par ${authorName}` })
    .setTimestamp();

  return e;
}

export function buildVoteButtons(sondageId: string, options: string[], ended: boolean): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const chunks: string[][] = [];

  // Max 5 boutons par ligne, max 2 lignes (10 options)
  for (let i = 0; i < options.length; i += 5) {
    chunks.push(options.slice(i, i + 5));
  }

  for (let rowIdx = 0; rowIdx < chunks.length && rowIdx < 2; rowIdx++) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    chunks[rowIdx]!.forEach((opt, btnIdx) => {
      const globalIdx = rowIdx * 5 + btnIdx;
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`sondage:vote:${sondageId}:${globalIdx}`)
          .setLabel(opt.slice(0, 80))
          .setEmoji(OPTION_EMOJIS[globalIdx] ?? "▶️")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(ended)
      );
    });
    rows.push(row);
  }

  // Bouton résultats toujours visible
  const resultsRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`sondage:results:${sondageId}`)
      .setLabel("Voir mes votes / Résultats")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("📊"),
    ...(ended ? [] : [
      new ButtonBuilder()
        .setCustomId(`sondage:retract:${sondageId}`)
        .setLabel("Retirer mon vote")
        .setStyle(ButtonStyle.Danger)
        .setEmoji("↩️"),
    ]),
  );
  rows.push(resultsRow);

  return rows;
}

export default {
  data: new SlashCommandBuilder()
    .setName("sondage")
    .setDescription("📊 Créer et gérer des sondages avec boutons")
    .setDMPermission(false)

    .addSubcommand(s => s
      .setName("creer")
      .setDescription("📊 Créer un sondage avec boutons natifs")
      .addStringOption(o => o.setName("question").setDescription("Question du sondage").setRequired(true).setMaxLength(256))
      .addStringOption(o => o.setName("options").setDescription("Options séparées par | (2 à 10). Ex: Oui|Non|Peut-être").setRequired(true))
      .addStringOption(o => o.setName("duree").setDescription("Durée optionnelle. Ex: 1h, 24h, 7d"))
      .addBooleanOption(o => o.setName("anonyme").setDescription("Votes anonymes ? (défaut: non)"))
      .addChannelOption(o => o.setName("salon").setDescription("Salon cible (défaut: salon actuel)")))

    .addSubcommand(s => s
      .setName("terminer")
      .setDescription("⏹️ Terminer manuellement un sondage")
      .addStringOption(o => o.setName("message_id").setDescription("ID du message du sondage").setRequired(true)))

    .addSubcommand(s => s
      .setName("resultats")
      .setDescription("📊 Afficher les résultats d'un sondage")
      .addStringOption(o => o.setName("message_id").setDescription("ID du message du sondage").setRequired(true))),

  async execute(i, _client) {
    const sub = i.options.getSubcommand();

    // ── CRÉER ─────────────────────────────────────────────────────────────
    if (sub === "creer") {
      const question  = i.options.getString("question", true);
      const rawOpts   = i.options.getString("options", true)
        .split("|").map(s => s.trim()).filter(Boolean).slice(0, 10);
      const dureeStr  = i.options.getString("duree");
      const anonymous = i.options.getBoolean("anonyme") ?? false;
      const targetCh  = (i.options.getChannel("salon") ?? i.channel) as TextChannel;

      if (rawOpts.length < 2) {
        await i.reply({ embeds: [em.err("Minimum **2 options** séparées par `|`. Ex: `Oui|Non`")], flags: MessageFlags.Ephemeral });
        return;
      }

      const endsAt = dureeStr
        ? new Date(Date.now() + (parseDuration(dureeStr) ?? 0))
        : null;

      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const votes: Record<string, string[]> = {};
      rawOpts.forEach((_, idx) => { votes[String(idx)] = []; });

      const embed   = buildSondageEmbed(question, rawOpts, votes, i.user.username, endsAt, false, anonymous);
      const sondage = await db.sondage.create({
        data: {
          channelId: targetCh.id,
          authorId:  i.user.id,
          question,
          options:   JSON.stringify(rawOpts),
          votes:     JSON.stringify(votes),
          endsAt,
          anonymous,
        },
      });

      const buttons = buildVoteButtons(sondage.id, rawOpts, false);
      const msg     = await targetCh.send({ embeds: [embed], components: buttons });

      await db.sondage.update({ where: { id: sondage.id }, data: { messageId: msg.id } });
      await i.editReply({ embeds: [em.ok(`✅ Sondage créé dans <#${targetCh.id}>`)] });
      return;
    }

    // ── TERMINER ──────────────────────────────────────────────────────────
    if (sub === "terminer") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      const msgId   = i.options.getString("message_id", true);
      const sondage = await db.sondage.findFirst({ where: { messageId: msgId } });
      if (!sondage) { await i.reply({ embeds: [em.err("Sondage introuvable.")], flags: MessageFlags.Ephemeral }); return; }

      await db.sondage.update({ where: { id: sondage.id }, data: { ended: true } });

      const options: string[]                   = safeJsonParse<string[]>(sondage.options, []);
      const votes: Record<string, string[]>     = safeJsonParse<Record<string, string[]>>(sondage.votes, {});
      const ch = i.guild?.channels.cache.get(sondage.channelId) as TextChannel | undefined;
      const msg = ch ? await ch.messages.fetch(msgId).catch(() => null) : null;

      if (msg) {
        const embed   = buildSondageEmbed(sondage.question, options, votes, i.user.username, sondage.endsAt, true, sondage.anonymous);
        const buttons = buildVoteButtons(sondage.id, options, true);
        await msg.edit({ embeds: [embed], components: buttons });
      }

      await i.reply({ embeds: [em.ok("✅ Sondage terminé.")], flags: MessageFlags.Ephemeral });
      return;
    }

    // ── RÉSULTATS ─────────────────────────────────────────────────────────
    if (sub === "resultats") {
      const msgId   = i.options.getString("message_id", true);
      const sondage = await db.sondage.findFirst({ where: { messageId: msgId } });
      if (!sondage) { await i.reply({ embeds: [em.err("Sondage introuvable.")], flags: MessageFlags.Ephemeral }); return; }

      const options: string[]               = safeJsonParse<string[]>(sondage.options, []);
      const votes: Record<string, string[]> = safeJsonParse<Record<string, string[]>>(sondage.votes, {});
      const embed = buildSondageEmbed(sondage.question, options, votes, i.user.username, sondage.endsAt, sondage.ended, sondage.anonymous);

      await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }
  },
} satisfies Command;
