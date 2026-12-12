import { MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type TextChannel,
  type User,
} from "discord.js";
import { clock } from "../../studio/mailRetry.js";
import type { Command } from "../../client/BotClient.js";
import { db, getCachedConfig } from "../../services/database.js";
import { em, parseDuration, dur, COLORS } from "../../utils/helpers.js";

/** Action → permission Discord exigée de l'auteur (en plus de la permission de base « Exclure temporairement » du /mod). */
export const MOD_REQUIRED_PERMISSION: Record<string, bigint> = {
  ban: PermissionFlagsBits.BanMembers, tempban: PermissionFlagsBits.BanMembers, softban: PermissionFlagsBits.BanMembers, unban: PermissionFlagsBits.BanMembers,
  kick: PermissionFlagsBits.KickMembers,
  // Effacer de l'historique de modération = destruction de preuves : réservé à « Gérer le serveur » (avant : tout modérateur)
  delwarn: PermissionFlagsBits.ManageGuild, clearwarns: PermissionFlagsBits.ManageGuild,
  clear: PermissionFlagsBits.ManageMessages,
  slowmode: PermissionFlagsBits.ManageChannels, lock: PermissionFlagsBits.ManageChannels, unlock: PermissionFlagsBits.ManageChannels,
};

export default {
  data: new SlashCommandBuilder()
    .setName("mod")
    .setDescription("🛡️ Commandes de modération")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false)

    // ═══ 🔨 SANCTIONS ════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("sanctions").setDescription("🔨 Bannir, expulser, timeout")
      .addSubcommand(s => s.setName("ban").setDescription("🔨 Bannir un membre")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison"))
        .addIntegerOption(o => o.setName("purge").setDescription("Jours de messages à supprimer (0-7)").setMinValue(0).setMaxValue(7)))
      .addSubcommand(s => s.setName("tempban").setDescription("⏱️ Bannir temporairement")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("durée").setDescription("Durée ex: 1d 12h 30m").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("softban").setDescription("🧹 Softban (kick + purge messages)")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("kick").setDescription("👢 Expulser un membre")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("mute").setDescription("🔇 Timeout Discord")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("durée").setDescription("Durée ex: 1h 30m").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("unmute").setDescription("🔊 Retirer le timeout")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("unban").setDescription("✅ Débannir un utilisateur")
        .addStringOption(o => o.setName("user_id").setDescription("ID de l'utilisateur").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison"))))

    // ═══ ⚠️ AVERTISSEMENTS ═══════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("avertissements").setDescription("⚠️ Warns et historique")
      .addSubcommand(s => s.setName("warn").setDescription("⚠️ Avertir un membre")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
        .addStringOption(o => o.setName("raison").setDescription("Raison").setRequired(true)))
      .addSubcommand(s => s.setName("warnings").setDescription("📋 Voir les avertissements")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true)))
      .addSubcommand(s => s.setName("delwarn").setDescription("🗑️ Supprimer un avertissement")
        .addStringOption(o => o.setName("id").setDescription("ID de l'infraction (6 derniers chars)").setRequired(true)))
      .addSubcommand(s => s.setName("clearwarns").setDescription("🗑️ Effacer tous les avertissements")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true)))
      .addSubcommand(s => s.setName("infractions").setDescription("📂 Toutes les infractions d'un membre")
        .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))))

    // ═══ 🐌 SALON ════════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("salon").setDescription("🐌 Nettoyage et verrouillage de salon")
      .addSubcommand(s => s.setName("clear").setDescription("🧹 Supprimer des messages")
        .addIntegerOption(o => o.setName("nombre").setDescription("Nombre (1-100)").setMinValue(1).setMaxValue(100).setRequired(true))
        .addUserOption(o => o.setName("membre").setDescription("Filtrer par membre")))
      .addSubcommand(s => s.setName("slowmode").setDescription("🐌 Mode lent")
        .addIntegerOption(o => o.setName("secondes").setDescription("Délai (0 = désactiver)").setMinValue(0).setMaxValue(21600).setRequired(true)))
      .addSubcommand(s => s.setName("lock").setDescription("🔒 Verrouiller le salon actuel")
        .addStringOption(o => o.setName("raison").setDescription("Raison")))
      .addSubcommand(s => s.setName("unlock").setDescription("🔓 Déverrouiller le salon actuel")
        .addStringOption(o => o.setName("raison").setDescription("Raison")))),

  async execute(i, _client) {
    const sub = i.options.getSubcommand();

    // Permission Discord de CELUI QUI LANCE la commande, propre à chaque action (le bot agit avec ses propres droits :
    // sans ce contrôle, un rôle qui n'a que « Exclure temporairement » pourrait bannir ou expulser via le bot).
    // Les administrateurs passent toujours. Tests : tests/mod.test.ts.
    const need = MOD_REQUIRED_PERMISSION[sub];
    if (need !== undefined && !i.memberPermissions?.has(need)) {
      await i.reply({ embeds: [em.err("Il vous manque la permission Discord correspondante pour cette action.")], flags: MessageFlags.Ephemeral });
      return;
    }

    switch (sub) {

      // ── BAN ────────────────────────────────────────────────────────────────
      case "ban": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        const purge  = (i.options.getInteger("purge") ?? 0) * 86_400;
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const err = hier(i.member as GuildMember, target);
        if (err) { await i.reply({ embeds: [em.err(err)], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.send({ embeds: [dmEmbed("🔨 Banni", i.guild?.name ?? "", reason)] }).catch(() => {});
        await target.ban({ deleteMessageSeconds: purge, reason });
        await logInfraction(i, "ban", target.user, reason);
        await sendModLog(i, "BAN", target.user, reason);
        await i.editReply({ embeds: [modEmbed("BAN", target.user, i.user, reason)] });
        break;
      }

      // ── TEMPBAN ────────────────────────────────────────────────────────────
      case "tempban": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const dStr   = i.options.getString("durée", true);
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const ms = parseDuration(dStr);
        if (!ms) { await i.reply({ embeds: [em.err("Durée invalide. Exemples : `1d`, `12h`, `30m`")], flags: MessageFlags.Ephemeral }); return; }
        const err = hier(i.member as GuildMember, target);
        if (err) { await i.reply({ embeds: [em.err(err)], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.send({ embeds: [dmEmbed(`⏱️ Banni temporairement (${dStr})`, i.guild?.name ?? "", reason)] }).catch(() => {});
        await target.ban({ reason: `[Tempban ${dStr}] ${reason}` });
        const lastCaseTb = await db.infraction.findFirst({ orderBy: { caseId: "desc" } });
        await db.infraction.create({ data: { caseId: (lastCaseTb?.caseId ?? 0) + 1, userId: target.id, moderatorId: i.user.id, type: "tempban", reason, duration: Math.floor(ms / 1000), expiresAt: new Date(Date.now() + ms), active: true } });
        clock.tempbans.note(Date.now() + ms);
        await sendModLog(i, "TEMPBAN", target.user, reason, dStr);
        await i.editReply({ embeds: [modEmbed("TEMPBAN", target.user, i.user, reason, dStr)] });
        break;
      }

      // ── SOFTBAN ────────────────────────────────────────────────────────────
      case "softban": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const err = hier(i.member as GuildMember, target);
        if (err) { await i.reply({ embeds: [em.err(err)], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.ban({ deleteMessageSeconds: 7 * 86_400, reason: `[Softban] ${reason}` });
        await i.guild?.members.unban(target.id, "Softban — déban automatique").catch(() => {});
        await logInfraction(i, "softban", target.user, reason);
        await sendModLog(i, "SOFTBAN", target.user, reason);
        await i.editReply({ embeds: [modEmbed("SOFTBAN", target.user, i.user, reason)] });
        break;
      }

      // ── KICK ──────────────────────────────────────────────────────────────
      case "kick": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const err = hier(i.member as GuildMember, target);
        if (err) { await i.reply({ embeds: [em.err(err)], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.send({ embeds: [dmEmbed("👢 Expulsé", i.guild?.name ?? "", reason)] }).catch(() => {});
        await target.kick(reason);
        await logInfraction(i, "kick", target.user, reason);
        await sendModLog(i, "KICK", target.user, reason);
        await i.editReply({ embeds: [modEmbed("KICK", target.user, i.user, reason)] });
        break;
      }

      // ── MUTE ──────────────────────────────────────────────────────────────
      case "mute": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const dStr   = i.options.getString("durée", true);
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const ms = parseDuration(dStr);
        if (!ms || ms > 28 * 24 * 3_600_000) { await i.reply({ embeds: [em.err("Durée invalide (max 28 jours). Exemples : `1h`, `30m`")], flags: MessageFlags.Ephemeral }); return; }
        const err = hier(i.member as GuildMember, target);
        if (err) { await i.reply({ embeds: [em.err(err)], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.timeout(ms, reason);
        await target.send({ embeds: [dmEmbed(`🔇 Mis en sourdine (${dStr})`, i.guild?.name ?? "", reason)] }).catch(() => {});
        await logInfraction(i, "mute", target.user, reason, ms);
        await sendModLog(i, "MUTE", target.user, reason, dStr);
        await i.editReply({ embeds: [modEmbed("MUTE", target.user, i.user, reason, dStr)] });
        break;
      }

      // ── UNMUTE ────────────────────────────────────────────────────────────
      case "unmute": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const reason = i.options.getString("raison") ?? "Timeout retiré par un modérateur";
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        await target.timeout(null, reason);
        await sendModLog(i, "UNMUTE", target.user, reason);
        await i.editReply({ embeds: [em.ok(`🔊 Timeout retiré pour **${target.user.username}**.`)] });
        break;
      }

      // ── WARN ──────────────────────────────────────────────────────────────
      case "warn": {
        const target = i.options.getMember("membre") as GuildMember | null;
        const reason = i.options.getString("raison", true);
        if (!target) { await i.reply({ embeds: [em.err("Membre introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await i.deferReply();
        const inf = await logInfraction(i, "warn", target.user, reason);
        await target.send({ embeds: [dmEmbed("⚠️ Avertissement", i.guild?.name ?? "", reason, `Case #${inf.id.slice(-6)}`)] }).catch(() => {});
        await sendModLog(i, "WARN", target.user, reason);
        await i.editReply({ embeds: [modEmbed("WARN", target.user, i.user, reason)] });
        break;
      }

      // ── WARNINGS ──────────────────────────────────────────────────────────
      case "warnings": {
        const target = i.options.getUser("membre", true);
        await i.deferReply();
        const warns = await db.infraction.findMany({ where: { userId: target.id, type: "warn" }, orderBy: { createdAt: "desc" }, take: 10 });
        const e = new EmbedBuilder().setColor(COLORS.yellow)
          .setTitle(`⚠️ Avertissements — ${target.username}`)
          .setThumbnail(target.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
          .setDescription(warns.length > 0
            ? warns.map((w, n: number) =>
                `**#${n + 1}** · \`${w.id.slice(-6)}\` · <t:${Math.floor(w.createdAt.getTime() / 1000)}:R>\n> ${w.reason} — <@${w.moderatorId}>`
              ).join("\n\n")
            : "✅ Aucun avertissement.")
          .setFooter({ text: `${warns.length} avertissement(s) — /mod delwarn <id>` });
        await i.editReply({ embeds: [e] });
        break;
      }

      // ── DELWARN ───────────────────────────────────────────────────────────
      case "delwarn": {
        const id = i.options.getString("id", true).trim();
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        // Avant : deleteMany sur « finit par <id> » : un identifiant de 1 ou 2 caractères pouvait supprimer des dizaines d'avertissements de n'importe qui.
        if (!/^[a-z0-9]{6,30}$/i.test(id)) { await i.editReply({ embeds: [em.err("Identifiant invalide : indiquez au moins les 6 derniers caractères (visibles dans /mod avertissements warnings).")] }); return; }
        const found = await db.infraction.findMany({ where: { id: { endsWith: id }, type: "warn" }, take: 2 });
        if (found.length === 0) { await i.editReply({ embeds: [em.err("Avertissement introuvable.")] }); return; }
        if (found.length > 1) { await i.editReply({ embeds: [em.err("Plusieurs avertissements correspondent : donnez plus de caractères de l'identifiant.")] }); return; }
        await db.infraction.delete({ where: { id: found[0]!.id } });
        void import("../../studio/notify.js").then(m => m.logAudit({ action: "mod.delwarn", objetType: "config", objetId: found[0]!.id, auteur: i.user.id, details: `membre ${found[0]!.userId}` }));
        await i.editReply({ embeds: [em.ok(`✅ Avertissement \`${id}\` supprimé.`)] });
        break;
      }

      // ── CLEARWARNS ────────────────────────────────────────────────────────
      case "clearwarns": {
        const target = i.options.getUser("membre", true);
        const n = await db.infraction.count({ where: { userId: target.id, type: "warn" } });
        if (n === 0) { await i.reply({ embeds: [em.info("Aucun avertissement", `${target} n'a aucun avertissement.`)], flags: MessageFlags.Ephemeral }); return; }
        // Suppression en masse irréversible : confirmation explicite (le bouton revérifie la permission)
        await i.reply({
          embeds: [em.warn(`Effacer **${n}** avertissement(s) de ${target} ? Cette action est irréversible.`)],
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`mod:clearwarns:${target.id}`).setLabel("Oui, effacer").setStyle(ButtonStyle.Danger))],
          flags: MessageFlags.Ephemeral,
        });
        break;
      }

      // ── INFRACTIONS ───────────────────────────────────────────────────────
      case "infractions": {
        const target = i.options.getUser("membre", true);
        await i.deferReply();
        const infs = await db.infraction.findMany({ where: { userId: target.id }, orderBy: { createdAt: "desc" }, take: 15 });
        const TYPE_ICONS: Record<string, string> = { warn:"⚠️", mute:"🔇", kick:"👢", ban:"🔨", tempban:"⏱️🔨", softban:"🧹", unmute:"🔊" };
        const e = new EmbedBuilder().setColor(COLORS.blue)
          .setTitle(`📂 Infractions — ${target.username}`)
          .setThumbnail(target.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
          .setDescription(infs.length > 0
            ? infs.map((inf) =>
                `${TYPE_ICONS[inf.type] ?? "⚡"} **${inf.type.toUpperCase()}** · \`${inf.id.slice(-6)}\` · <t:${Math.floor(inf.createdAt.getTime() / 1000)}:d>\n> ${inf.reason}${inf.duration ? ` · ${dur(inf.duration * 1000)}` : ""} — <@${inf.moderatorId}>`
              ).join("\n\n")
            : "✅ Aucune infraction.")
          .setFooter({ text: `${infs.length} infraction(s) au total` });
        await i.editReply({ embeds: [e] });
        break;
      }

      // ── CLEAR ─────────────────────────────────────────────────────────────
      case "clear": {
        const n      = i.options.getInteger("nombre", true);
        const filter = i.options.getUser("membre");
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const ch = i.channel as TextChannel;
        let msgs = await ch.messages.fetch({ limit: Math.min(n + 1, 100) });
        msgs = msgs.filter(m => !m.pinned);
        if (filter) msgs = msgs.filter(m => m.author.id === filter.id);
        // Discord ne peut pas bulk-delete les messages > 14 jours
        const valid = msgs.filter(m => Date.now() - m.createdTimestamp < 14 * 24 * 3_600_000).first(n);
        const deleted = await ch.bulkDelete(valid, true);
        await i.editReply({ embeds: [em.ok(`🧹 **${deleted.size}** message(s) supprimé(s).`)] });
        break;
      }

      // ── SLOWMODE ──────────────────────────────────────────────────────────
      case "slowmode": {
        const secs = i.options.getInteger("secondes", true);
        const ch   = i.channel as TextChannel;
        await ch.setRateLimitPerUser(secs);
        await i.reply({ embeds: [em.ok(secs === 0 ? "🐌 Mode lent **désactivé**." : `🐌 Mode lent : **${secs}s** par message.`)] });
        break;
      }

      // ── LOCK ──────────────────────────────────────────────────────────────
      case "lock": {
        const reason = i.options.getString("raison") ?? "Salon verrouillé par un modérateur";
        const ch     = i.channel as TextChannel;
        await ch.permissionOverwrites.edit(i.guildId!, { SendMessages: false });
        await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription(`🔒 **Salon verrouillé** — ${reason}`)] });
        break;
      }

      // ── UNLOCK ────────────────────────────────────────────────────────────
      case "unlock": {
        const reason = i.options.getString("raison") ?? "Salon déverrouillé par un modérateur";
        const ch     = i.channel as TextChannel;
        await ch.permissionOverwrites.edit(i.guildId!, { SendMessages: null });
        await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.green).setDescription(`🔓 **Salon déverrouillé** — ${reason}`)] });
        break;
      }

      // ── UNBAN ─────────────────────────────────────────────────────────────
      case "unban": {
        const userId = i.options.getString("user_id", true).replace(/\D/g, "");
        const reason = i.options.getString("raison") ?? "Aucune raison fournie";
        await i.deferReply();
        try {
          const user = await i.guild?.members.unban(userId, reason);
          await sendModLog(i, "UNBAN", user!, reason);
          await i.editReply({ embeds: [em.ok(`✅ Utilisateur \`${userId}\` débanni.`)] });
        } catch {
          await i.editReply({ embeds: [em.err("Utilisateur introuvable dans la liste des bannis.")] });
        }
        break;
      }
    }
  },
} satisfies Command;

// ── Helpers ───────────────────────────────────────────────────────────────────
function hier(mod: GuildMember, target: GuildMember): string | null {
  if (target.id === target.guild.ownerId)        return "Impossible de modérer le propriétaire du serveur.";
  if (target.id === mod.client.user?.id)         return "Je ne peux pas me modérer moi-même.";
  if (mod.id !== mod.guild.ownerId && target.roles.highest.position >= mod.roles.highest.position)
                                                 return "Vous ne pouvez pas modérer un membre avec un rôle ≥ au vôtre.";
  if (target.roles.highest.position >= (mod.guild.members.me?.roles.highest.position ?? 0))
                                                 return "Mon rôle est trop bas pour modérer ce membre.";
  return null;
}

async function logInfraction(i: ChatInputCommandInteraction, type: string, target: User, reason: string, durationMs?: number) {
  const last = await db.infraction.findFirst({ orderBy: { caseId: "desc" } });
  const caseId = (last?.caseId ?? 0) + 1;
  return db.infraction.create({
    data: {
      caseId,
      userId:      target.id,
      moderatorId: i.user.id,
      type,
      reason,
      duration:   durationMs ? Math.floor(durationMs / 1000) : undefined,
      expiresAt:  durationMs ? new Date(Date.now() + durationMs) : undefined,
      active:     true,
    },
  });
}

async function sendModLog(i: ChatInputCommandInteraction, action: string, target: User, reason: string, duration?: string) {
  const cfg = await getCachedConfig();
  if (!cfg?.modLogChannel) return;
  const ch = i.guild?.channels.cache.get(cfg.modLogChannel) as TextChannel | undefined;
  await ch?.send({ embeds: [modEmbed(action, target, i.user, reason, duration)] }).catch(() => {});
}

function modEmbed(action: string, target: User, mod: User, reason: string, duration?: string): EmbedBuilder {
  const colors: Record<string, number> = { BAN:0xFF0000, TEMPBAN:0xFF4500, SOFTBAN:0xFF6B35, KICK:0xFF6B00, MUTE:0xFFA500, WARN:0xFFCC00, UNBAN:0x2ECC71, UNMUTE:0x2ECC71 };
  const icons:  Record<string, string> = { BAN:"🔨", TEMPBAN:"⏱️🔨", SOFTBAN:"🧹", KICK:"👢", MUTE:"🔇", WARN:"⚠️", UNBAN:"✅", UNMUTE:"🔊" };
  const e = new EmbedBuilder()
    .setColor(colors[action] ?? 0x3498DB)
    .setTitle(`${icons[action] ?? "⚡"} ${action} — ${target.username}`)
    .addFields(
      { name: "👤 Membre",     value: `${target.toString?.() ?? target} \`${target.id}\``, inline: true },
      { name: "🛡️ Modérateur", value: `${mod.toString?.() ?? mod}`,                       inline: true },
      { name: "📝 Raison",     value: reason,                                              inline: false },
    )
    .setThumbnail(target.displayAvatarURL?.() ?? null)
    .setTimestamp();
  if (duration) e.addFields({ name: "⏱️ Durée", value: duration, inline: true });
  return e;
}

function dmEmbed(title: string, guild: string, reason: string, footer?: string): EmbedBuilder {
  const e = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle(title)
    .addFields(
      { name: "Serveur", value: guild,  inline: true },
      { name: "Raison",  value: reason, inline: false },
    )
    .setTimestamp();
  if (footer) e.setFooter({ text: footer });
  return e;
}


/** Bouton de confirmation « mod:clearwarns:<userId> » : permission revérifiée, action journalisée. */
export async function handleModButton(i: import("discord.js").ButtonInteraction): Promise<boolean> {
  const [, action, userId] = i.customId.split(":");
  if (action !== "clearwarns" || !userId || !/^\d{15,25}$/.test(userId)) return false;
  if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await i.reply({ embeds: [em.err("Il vous manque la permission Discord correspondante pour cette action.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  const deleted = await db.infraction.deleteMany({ where: { userId, type: "warn" } });
  void import("../../studio/notify.js").then(m => m.logAudit({ action: "mod.clearwarns", objetType: "config", objetId: userId, auteur: i.user.id, details: `${deleted.count} avertissement(s)` }));
  await i.update({ embeds: [em.ok(`✅ **${deleted.count}** avertissement(s) supprimé(s) pour <@${userId}>.`)], components: [] });
  return true;
}
