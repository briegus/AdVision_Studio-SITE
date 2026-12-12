import {
  Events,
  type GuildMember,
  type Message,
  type MessageReaction,
  type PartialMessage,
  type User,
  type PartialGuildMember,
  type PartialMessageReaction,
  type PartialUser,
  type ColorResolvable,
  EmbedBuilder,
  type TextChannel,
  type Guild,
  type Client,
  AuditLogEvent,
} from "discord.js";
import { db, getCachedConfig } from "../services/database.js";
import { parseJson, COLORS } from "../utils/helpers.js";
import { runJoinCheck } from "../services/protectionRuntime.js";
import { canAutoAssignRole, collectStaffRoleIds, diffRoles, hasSensitivePermission } from "../services/staff.js";


/** Attribution AUTOMATIQUE d'un rôle (bienvenue, réaction) : refusée pour un rôle d'équipe, sensible, géré ou au-dessus du bot. */
async function autoAssignableRole(guild: Guild, roleId: string, cfg: Parameters<typeof collectStaffRoleIds>[0]): Promise<boolean> {
  const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
  if (!role) return false;
  const ok = canAutoAssignRole({
    roleId: role.id, guildId: guild.id, managed: role.managed, position: role.position,
    botHighest: guild.members.me?.roles.highest.position ?? 0, sensitive: hasSensitivePermission(role.permissions), protectedIds: collectStaffRoleIds(cfg),
  });
  if (!ok) console.warn(`[ROLES] Attribution automatique REFUSÉE pour « ${role.name} » (${role.id}) : rôle d'équipe, à permissions sensibles, géré, ou au-dessus du rôle du bot.`);
  return ok;
}

/** Journal des changements de rôles + alerte si un rôle sensible / d'équipe est attribué par quelqu'un d'autre que le propriétaire ou le bot. */
export function registerRoleAudit(client: Client): void {
  client.on(Events.GuildMemberUpdate, (oldM, newM) => { void auditRoleChange(oldM, newM); });
}
async function auditRoleChange(oldM: GuildMember | PartialGuildMember, newM: GuildMember): Promise<void> {
  try {
    if (oldM.partial) return;                                   // anciens rôles inconnus : rien de fiable à comparer
    const { added, removed } = diffRoles(oldM.roles.cache.keys(), newM.roles.cache.keys());
    if (added.length === 0 && removed.length === 0) return;
    const guild = newM.guild;
    const cfg = await getCachedConfig();
    const staffIds = collectStaffRoleIds(cfg);
    let by: string | null = null;                               // auteur : nécessite la permission « Voir les logs d'audit » du bot
    try {
      const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 6 });
      by = logs.entries.find((e) => e.targetId === newM.id && Date.now() - e.createdTimestamp < 15_000)?.executorId ?? null;
    } catch { /* permission absente : auteur inconnu */ }
    const sensitiveAdded = added.filter((id) => { const r = guild.roles.cache.get(id); return !!r && (hasSensitivePermission(r.permissions) || staffIds.includes(id)); });
    const trusted = by !== null && (by === guild.ownerId || by === guild.members.me?.id);
    const alert = sensitiveAdded.length > 0 && !trusted;
    const list = (ids: string[]) => ids.length ? ids.map((id) => `<@&${id}>`).join(", ") : "—";
    if (alert) console.warn(`[ROLES] ⚠️ Rôle sensible/équipe attribué à ${newM.user.tag} par ${by ?? "auteur inconnu"} : ${sensitiveAdded.join(", ")}`);
    const chId = cfg?.memberLogChannel;
    const ch = chId ? guild.channels.cache.get(chId) as TextChannel | undefined : undefined;
    await ch?.send({
      embeds: [new EmbedBuilder()
        .setColor(alert ? COLORS.red : COLORS.green)
        .setTitle(alert ? "⚠️ Rôle sensible / d'équipe attribué" : "🎭 Rôles modifiés")
        .addFields(
          { name: "Membre", value: `${newM} (${newM.id})`, inline: false },
          { name: "Par", value: by ? `<@${by}>` : "inconnu (le bot doit avoir « Voir les logs d'audit »)", inline: false },
          { name: "Ajoutés", value: list(added), inline: true },
          { name: "Retirés", value: list(removed), inline: true },
        ).setTimestamp()],
    }).catch(() => {});
  } catch (e) { console.error("[ROLES:AUDIT]", e); }
}

function formatAccountAge(createdAt: Date): string {
  const days = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / 86_400_000));
  if (days >= 365) return `${Math.floor(days / 365)} an(s)`;
  if (days >= 30) return `${Math.floor(days / 30)} mois`;
  if (days > 0) return `${days} jour(s)`;
  return "Aujourd'hui";
}

function formatPresence(member: GuildMember | PartialGuildMember): string {
  const joinedAt = "joinedAt" in member ? member.joinedAt : null;
  if (!joinedAt) return "Durée inconnue";
  const days = Math.max(0, Math.floor((Date.now() - joinedAt.getTime()) / 86_400_000));
  if (days >= 365) return `${Math.floor(days / 365)} an(s) sur le serveur`;
  if (days >= 30) return `${Math.floor(days / 30)} mois sur le serveur`;
  if (days > 0) return `${days} jour(s) sur le serveur`;
  return "A quitté le jour même";
}

// ── Guild Member Add ──────────────────────────────────────────────────────────
export const guildMemberAdd = {
  name: Events.GuildMemberAdd,
  async execute(member: GuildMember): Promise<void> {
    try {
      const cfg = await getCachedConfig();
      if (!cfg) return;

      // Anti-raid : si le membre fait partie d'une arrivée massive, il est mis en sourdine et on n'envoie ni accueil ni rôle automatique
      if (await runJoinCheck(member, cfg)) return;

      // Auto-rôles
      const autoRoles: string[] = parseJson(cfg.welcomeRoles, []);
      for (const roleId of autoRoles) {
        if (!(await autoAssignableRole(member.guild, roleId, cfg))) continue;
        await member.roles.add(roleId).catch(() => {});
      }

      // Message de bienvenue
      if (!cfg.welcomeEnabled || !cfg.welcomeChannel) return;
      const ch = member.guild.channels.cache.get(cfg.welcomeChannel) as TextChannel | undefined;
      if (!ch) return;

      const msgText = cfg.welcomeMessage
        .replace(/{user}/g,     member.toString())
        .replace(/{server}/g,   member.guild.name)
        .replace(/{count}/g,    String(member.guild.memberCount))
        .replace(/{username}/g, member.user.username);

      // ── Embed de bienvenue premium avec avatar ─────────────────────────
      const avatarBig       = member.user.displayAvatarURL({ size: 512, extension: "webp", forceStatic: false });
      const colorHex        = cfg.welcomeColor ?? "#C9CDD4";
      const color           = parseInt(colorHex.replace("#", ""), 16);
      const guildIcon       = member.guild.iconURL({ extension: "png", size: 64 }) ?? undefined;
      const accountAgeMs    = Date.now() - member.user.createdAt.getTime();
      const isRecentAccount = accountAgeMs < 7 * 24 * 60 * 60 * 1000;
      const memberNumber    = member.guild.memberCount;

      // Message sobre : le texte configuré, rien d'autre (les anciens champs « tag / ancienneté / compte créé » étaient du bruit)
      const welcomeEmbed = new EmbedBuilder()
        .setColor(isNaN(color) ? 0xC9CDD4 : color as ColorResolvable)
        .setDescription(msgText)
        .setThumbnail(avatarBig)
        .setFooter({ text: `Membre n°${memberNumber}${isRecentAccount ? " · compte récent" : ""}`, iconURL: guildIcon })
        .setTimestamp();

      // Image bannière (si configurée dans /setup)
      if (cfg.welcomeImage) welcomeEmbed.setImage(cfg.welcomeImage);

      await ch.send({ content: `${member}`, embeds: [welcomeEmbed] }).catch(() => {});

      // DM de bienvenue
      await member.send({
        embeds: [new EmbedBuilder()
          .setColor(isNaN(color) ? 0xC9CDD4 : color as ColorResolvable)
          .setTitle(`Bienvenue chez ${member.guild.name}`)
          .setDescription(
            `Bonjour **${member.user.displayName}**, et bienvenue.\n\n` +
            `AdVision Studio réalise du montage vidéo et des serveurs Discord. Pour présenter un projet, ouvrez un ticket depuis le panel du serveur : chaque demande est étudiée individuellement.`
          )
          .setThumbnail(member.guild.iconURL({ extension: "png", size: 256 }) ?? null)
          .setFooter({ text: "Message automatique" })
          .setTimestamp()],
      }).catch(() => {});

      // Log membres
      if (cfg.memberLogChannel) {
        const logCh = member.guild.channels.cache.get(cfg.memberLogChannel) as TextChannel | undefined;
        await logCh?.send({
          embeds: [new EmbedBuilder()
            .setColor(isRecentAccount ? COLORS.orange : COLORS.green)
            .setTitle("📥 Membre rejoint")
            .setThumbnail(member.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
            .addFields(
              { name: "Membre",  value: `${member} \`${member.user.username}\``, inline: true },
              { name: "ID",      value: member.id,                          inline: true },
              { name: "Compte",  value: `<t:${Math.floor(member.user.createdAt.getTime() / 1000)}:R>`, inline: true },
              { name: "Membres", value: String(member.guild.memberCount),   inline: true },
              {
                name: "Vigilance",
                value: isRecentAccount ? "⚠️ Compte créé il y a moins de 7 jours." : "Compte ancien.",
                inline: true,
              },
            )
            .setTimestamp()],
        }).catch(() => {});
      }
    } catch (e) { console.error("[EVENT:GuildMemberAdd]", e); }
  },
};

// ── Guild Member Remove ───────────────────────────────────────────────────────
export const guildMemberRemove = {
  name: Events.GuildMemberRemove,
  async execute(member: GuildMember | PartialGuildMember): Promise<void> {
    try {
      const cfg = await getCachedConfig();
      if (!cfg) return;

      // ── Embed de départ premium ──────────────────────────────────────────
      // Si leaveChannel est défini → toujours envoyer (indépendamment de leaveEnabled)
      // Si pas de leaveChannel ET leaveEnabled → fallback sur welcomeChannel
      // Priorité : leaveChannel > welcomeChannel (si défini)
      // Le départ s'envoie TOUJOURS si un salon est disponible
      const leaveChId = cfg.leaveChannel ?? cfg.welcomeChannel;
      if (cfg.leaveEnabled && leaveChId) {
        const ch = member.guild.channels.cache.get(leaveChId) as TextChannel | undefined;
        if (ch) {
          const leaveText = cfg.leaveMessage
            .replace(/{user}/g,     member.user?.toString() ?? "Utilisateur inconnu")
            .replace(/{username}/g, member.user?.username  ?? "inconnu")
            .replace(/{server}/g,   member.guild.name)
            .replace(/{count}/g,    String(member.guild.memberCount));

          const leaveAvatarPng = member.user?.displayAvatarURL({ size: 128, extension: "png",  forceStatic: true  }) ?? null;
          const leaveAvatarBig = member.user?.displayAvatarURL({ size: 512, extension: "webp", forceStatic: false }) ?? null;
          const leaveColorHex  = cfg.leaveColor ?? "#6E727A";
          const leaveColor     = parseInt(leaveColorHex.replace("#", ""), 16);
          const leaveGuildIcon = member.guild.iconURL({ extension: "png", size: 64 }) ?? undefined;

          const leaveEmbed = new EmbedBuilder()
            .setColor(isNaN(leaveColor) ? 0x6E727A : leaveColor as ColorResolvable)
            .setDescription(leaveText)
            .setFooter({ text: `${member.guild.memberCount} membres`, iconURL: leaveGuildIcon })
            .setTimestamp();

          // Image bannière (si configurée dans /setup)
          if (cfg.leaveImage) leaveEmbed.setImage(cfg.leaveImage);

          await ch.send({ embeds: [leaveEmbed] }).catch(() => {});
        }
      }

      if (cfg.memberLogChannel) {
        const logCh = member.guild.channels.cache.get(cfg.memberLogChannel) as TextChannel | undefined;
        const leftStaff = "roles" in member && collectStaffRoleIds(cfg).some((id) => member.roles.cache.has(id));
        const memberRoles = "roles" in member
          ? [...member.roles.cache.values()]
              .filter(r => r.id !== member.guild.id)
              .sort((a, b) => b.position - a.position)
              .slice(0, 5)
              .map(r => `<@&${r.id}>`)
              .join(", ") || "Aucun"
          : "Inconnu";
        await logCh?.send({
          embeds: [new EmbedBuilder()
            .setColor(COLORS.red)
            .setTitle(leftStaff ? "⚠️ Départ d'un membre de l'ÉQUIPE" : "📤 Membre parti")
            .setThumbnail(member.user?.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }) ?? null)
            .addFields(
              { name: "Membre",    value: `${member.user?.username ?? "inconnu"}`, inline: true },
              { name: "ID",        value: member.id,                               inline: true },
              { name: "Présence",  value: formatPresence(member),                  inline: true },
              { name: "Rôles",     value: memberRoles,                             inline: false },
              ...(leftStaff ? [{ name: "À faire", value: "Si cette personne connaissait le mot de passe Admin du site (ADMIN_PASSWORD) ou d'autres secrets : changez-les. Vérifiez ses tickets et accès.", inline: false }] : []),
            )
            .setTimestamp()],
        }).catch(() => {});
      }
    } catch (e) { console.error("[EVENT:GuildMemberRemove]", e); }
  },
};

// ── Message Reaction Add ──────────────────────────────────────────────────────
export const messageReactionAdd = {
  name: Events.MessageReactionAdd,
  async execute(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser): Promise<void> {
    try {
      if (user.bot) return;
      if (reaction.partial) {
        try { await reaction.fetch(); } catch { return; }
      }
      if (reaction.message.partial) {
        try { await reaction.message.fetch(); } catch { return; }
      }

      const guild = reaction.message.guild;
      if (!guild) return;

      const emojiKey = reaction.emoji.id ?? reaction.emoji.name ?? "";

      // ── Reaction Roles ──────────────────────────────────────────────────────
      const rr = await db.reactionRole.findUnique({
        where: { messageId_emoji: { messageId: reaction.message.id, emoji: emojiKey } },
      });
      if (rr) {
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (member && await autoAssignableRole(guild, rr.roleId, await getCachedConfig())) await member.roles.add(rr.roleId).catch(() => {});
      }

      // ── Starboard ───────────────────────────────────────────────────────────
      const cfg = await getCachedConfig();
      if (!cfg?.starboardEnabled || !cfg.starboardChannel) return;
      if (reaction.emoji.name !== cfg.starboardEmoji) return;
      if (reaction.message.channelId === cfg.starboardChannel) return;

      const count = reaction.count ?? 0;
      if (count < cfg.starboardThreshold) return;

      const entry = await db.starboardEntry.findUnique({ where: { messageId: reaction.message.id } });
      const ch    = guild.channels.cache.get(cfg.starboardChannel) as TextChannel | undefined;
      if (!ch) return;

      const starEmbed = new EmbedBuilder()
        .setColor(0xFFD700)
        .setAuthor({
          name:    reaction.message.author?.username ?? "Inconnu",
          iconURL: reaction.message.author?.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }),
        })
        .setDescription(reaction.message.content?.slice(0, 2000) ?? null)
        .addFields({ name: "Source", value: `[Aller au message](${reaction.message.url})` })
        .setTimestamp(reaction.message.createdAt);

      const img = reaction.message.attachments.first()?.url;
      if (img) starEmbed.setImage(img);

      const content = `${cfg.starboardEmoji} **${count}** | <#${reaction.message.channelId}>`;

      if (entry?.boardMsgId) {
        const bm = await ch.messages.fetch(entry.boardMsgId).catch(() => null);
        await bm?.edit({ content, embeds: [starEmbed] }).catch(() => {});
        await db.starboardEntry.update({ where: { messageId: reaction.message.id }, data: { starCount: count } });
      } else {
        const sent = await ch.send({ content, embeds: [starEmbed] }).catch(() => null);
        if (sent) {
          await db.starboardEntry.upsert({
            where:  { messageId: reaction.message.id },
            create: { messageId: reaction.message.id, channelId: reaction.message.channelId, authorId: reaction.message.author?.id ?? "", starCount: count, boardMsgId: sent.id },
            update: { boardMsgId: sent.id, starCount: count },
          });
        }
      }
    } catch (e) { console.error("[EVENT:ReactionAdd]", e); }
  },
};

// ── Message Reaction Remove ───────────────────────────────────────────────────
export const messageReactionRemove = {
  name: Events.MessageReactionRemove,
  async execute(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser): Promise<void> {
    try {
      if (user.bot) return;
      if (reaction.partial) {
        try { await reaction.fetch(); } catch { return; }
      }
      const guild = reaction.message.guild;
      if (!guild) return;

      const emojiKey = reaction.emoji.id ?? reaction.emoji.name ?? "";
      const rr = await db.reactionRole.findUnique({
        where: { messageId_emoji: { messageId: reaction.message.id, emoji: emojiKey } },
      });
      if (rr?.type === "toggle") {
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (member) await member.roles.remove(rr.roleId).catch(() => {});
      }
    } catch (e) { console.error("[EVENT:ReactionRemove]", e); }
  },
};

// ── Message Delete Log ────────────────────────────────────────────────────────
export const messageDelete = {
  name: Events.MessageDelete,
  async execute(message: Message): Promise<void> {
    try {
      if (message.author?.bot) return;
      const cfg = await getCachedConfig();
      if (!cfg?.messageLogChannel) return;
      const logCh = message.guild?.channels.cache.get(cfg.messageLogChannel) as TextChannel | undefined;
      if (!logCh || !message.content) return;
      await logCh.send({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle("🗑️ Message supprimé")
          .addFields(
            { name: "Auteur",  value: `${message.author ?? "Inconnu"} (\`${message.author?.username ?? "?"}\`)`, inline: true },
            { name: "Salon",   value: `<#${message.channelId}>`,       inline: true },
            { name: "Contenu", value: message.content.slice(0, 1024) || "_Aucun texte_", inline: false },
          )
          .setTimestamp()],
      }).catch(() => {});
    } catch (e) { console.error("[EVENT:MessageDelete]", e); }
  },
};

// ── Message Update Log ────────────────────────────────────────────────────────
export const messageUpdate = {
  name: Events.MessageUpdate,
  async execute(oldMsg: Message | PartialMessage, newMsg: Message | PartialMessage): Promise<void> {
    try {
      if (newMsg.author?.bot) return;
      if (oldMsg.content === newMsg.content) return;
      const cfg = await getCachedConfig();
      if (!cfg?.messageLogChannel) return;
      const logCh = newMsg.guild?.channels.cache.get(cfg.messageLogChannel) as TextChannel | undefined;
      if (!logCh) return;
      await logCh.send({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.yellow)
          .setTitle("✏️ Message modifié")
          .setURL(newMsg.url)
          .addFields(
            { name: "Auteur",  value: `${newMsg.author ?? "?"} (\`${newMsg.author?.username ?? "?"}\`)`, inline: true },
            { name: "Salon",   value: `<#${newMsg.channelId}>`, inline: true },
            { name: "Avant",   value: (oldMsg.content || "_Vide_").slice(0, 512), inline: false },
            { name: "Après",   value: (newMsg.content || "_Vide_").slice(0, 512), inline: false },
          )
          .setTimestamp()],
      }).catch(() => {});
    } catch (e) { console.error("[EVENT:MessageUpdate]", e); }
  },
};

// Export par défaut = guildMemberAdd (le handler principal)
export default guildMemberAdd;
