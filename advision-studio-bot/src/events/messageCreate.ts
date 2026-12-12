import { Events, type Message, EmbedBuilder, type TextChannel, type ColorResolvable } from "discord.js";
import { db, getCachedConfig, invalidateConfigCache } from "../services/database.js";
import { checkCooldown, parseJson, isStaffMember } from "../utils/helpers.js";
import { runSpamCheck } from "../services/protectionRuntime.js";
import { isExemptMember } from "../services/protectionRuntime.js";
import { collectExemptRoleIds } from "../services/staff.js";

type CfgRow = NonNullable<Awaited<ReturnType<typeof getCachedConfig>>>;
type CcRow  = Awaited<ReturnType<typeof db.customCommand.findUnique>>;

export default {
  name: Events.MessageCreate,

  async execute(msg: Message): Promise<void> {
    if (msg.author.bot || !msg.guild || !msg.channel) return;

    const cfg = await getCachedConfig();
    if (!cfg) return;

    // ── Requêtes DB parallèles pour réduire la latence ────────────────────
    const mentionedIds = [...msg.mentions.users.keys()].filter(id => id !== msg.author.id);
    const isInTicketCh  = msg.content.length > 0 || msg.attachments.size > 0; // texte OU pièce jointe (ex: preuve de paiement)

    const [myAfk, sticky, mentionedAfks, ticket] = await Promise.all([
      db.afk.findUnique({ where: { userId: msg.author.id } }),
      db.stickyMessage.findUnique({ where: { channelId: msg.channelId } }),
      mentionedIds.length > 0
        ? db.afk.findMany({ where: { userId: { in: mentionedIds } } })
        : Promise.resolve([]),
      isInTicketCh
        ? db.ticket.findFirst({ where: { channelId: msg.channelId, status: { not: "closed" } }, include: { panel: true } })
        : Promise.resolve(null),
    ]);

    // ── AFK : l'auteur revient ─────────────────────────────────────────────
    if (myAfk) {
      await db.afk.delete({ where: { userId: msg.author.id } }).catch(() => {});
      await msg.reply({ content: `👋 Bienvenue de retour **${msg.author.displayName}** ! Ton AFK a été retiré.` }).catch(() => {});
    }

    // ── AFK : quelqu'un mentionne un AFK ──────────────────────────────────
    if (mentionedAfks.length > 0) {
      const a = mentionedAfks[0]!;
      const ts = Math.floor(a.since.getTime() / 1000);
      const u  = msg.mentions.users.get(a.userId);
      await msg.reply({ content: `💤 **${u?.displayName ?? "Ce membre"}** est AFK depuis <t:${ts}:R> : *${a.reason}*` }).catch(() => {});
    }

    // ── Automod ───────────────────────────────────────────────────────────
    if (cfg.automodEnabled) {
      const blocked = await runAutomod(msg, cfg);
      if (blocked) return;
    }

    // ── Compteur ──────────────────────────────────────────────────────────
    if (cfg.countingChannel && msg.channelId === cfg.countingChannel) {
      await handleCounting(msg, cfg);
      return;
    }

    // ── Messages collants ─────────────────────────────────────────────────
    if (sticky?.isActive && msg.content) {
      if (sticky.lastMsgId) {
        const old = await (msg.channel as TextChannel).messages.fetch(sticky.lastMsgId).catch(() => null);
        await old?.delete().catch(() => {});
      }
      const sent = await (msg.channel as TextChannel).send({ content: sticky.content }).catch(() => null);
      if (sent) {
        await db.stickyMessage.update({ where: { channelId: msg.channelId }, data: { lastMsgId: sent.id } });
      }
    }

    // ── Commandes personnalisées ──────────────────────────────────────────
    if (msg.content.startsWith(cfg.prefix)) {
      const name = msg.content.slice(cfg.prefix.length).split(/\s+/)[0]?.toLowerCase();
      if (name) {
        const cc = await db.customCommand.findUnique({ where: { name } });
        if (cc?.isActive) await handleCustomCommand(msg, cc);
      }
    }

    // ── Transcript ticket ─────────────────────────────────────────────────
    if (ticket && (msg.content || msg.attachments.size > 0)) {
        // Même définition du « staff » que partout ailleurs (rôles du panel + rôles globaux + Gérer les salons)
        const isStaff = await isStaffMember(msg.member, msg.member?.permissions, ticket.panel.supportRoles);
        const attachmentNote = msg.attachments.size > 0
          ? `${msg.content ? "\n" : ""}[Pièce jointe] ${[...msg.attachments.values()].map(a => a.url).join(", ")}`
          : "";
        await Promise.all([
          db.ticketMessage.create({
            data: {
              ticketId:  ticket.id,
              authorId:  msg.author.id,
              authorTag: msg.author.username,
              content:   (msg.content + attachmentNote).slice(0, 2000),
              isStaff,
            },
          }),
          db.ticket.update({ where: { id: ticket.id }, data: { lastActivity: new Date(), autoCloseWarned: false } }),
        ]);
    }
  },
};

// ── Automod ───────────────────────────────────────────────────────────────────
async function runAutomod(msg: Message, cfg: CfgRow): Promise<boolean> {
  // Exemptés : « Gérer les messages » (modérateurs ET administrateurs) et rôles exemptés → testez avec un compte normal
  if (isExemptMember(msg.member, collectExemptRoleIds(cfg))) return false;

  // Anti-spam EN PREMIER : il compte tous les messages (avant, un spammeur de liens ou de majuscules n'était jamais compté)
  if (cfg.antiSpam && (await runSpamCheck(msg, cfg))) return true;

  const warn = async (reason: string, dmUser = false): Promise<void> => {
    await msg.delete().catch(() => {});
    const notice = await (msg.channel as TextChannel).send({ content: `${msg.author} ⚠️ ${reason}` }).catch(() => null);
    if (notice) setTimeout(() => notice.delete().catch(() => {}), 5_000);
    if (dmUser) await msg.author.send({ content: `⚠️ Tu as été averti sur **${msg.guild?.name}** : ${reason}` }).catch(() => {});
  };

  if (cfg.antiCaps && msg.content.length > 10) {
    const uppers = (msg.content.match(/[A-Z]/g) ?? []).length;
    if (uppers / msg.content.length > (cfg.capsThreshold ?? 70) / 100) {
      await warn("Évite les majuscules excessives."); return true;
    }
  }
  if (cfg.antiMentions && msg.mentions.users.size > (cfg.maxMentions ?? 5)) {
    await warn("Trop de mentions en même temps !");
    await msg.member?.timeout(60_000, "Anti-mentions automod").catch(() => {}); return true;
  }
  if (cfg.antiLinks && /https?:\/\/\S+/i.test(msg.content)) {
    await warn("Les liens ne sont pas autorisés ici."); return true;
  }
  return false;
}

// ── Compteur ──────────────────────────────────────────────────────────────────
async function handleCounting(msg: Message, cfg: CfgRow): Promise<void> {
  const num = parseInt(msg.content.trim());
  if (isNaN(num)) { await msg.delete().catch(() => {}); return; }
  // État relu en base (la configuration en cache pouvait être périmée : deux nombres envoyés coup sur coup étaient jugés sur la même valeur)
  // puis mise à jour CONDITIONNELLE : si quelqu'un a compté entre-temps, la mise à jour ne s'applique pas et ce message est refusé.
  const row = await db.config.findFirst({ select: { id: true, countingCurrent: true, countingRecord: true } });
  const current = row?.countingCurrent ?? cfg.countingCurrent ?? 0;
  if (row && num === current + 1) {
    const won = await db.config.updateMany({ where: { id: row.id, countingCurrent: current }, data: { countingCurrent: num } });
    if (won.count === 1) {
      const rec = await db.config.updateMany({ where: { id: row.id, countingRecord: { lt: num } }, data: { countingRecord: num } });
      invalidateConfigCache();
      await msg.react(rec.count === 1 ? "🏆" : "✅").catch(() => {});
      return;
    }
  }
  const next = (await db.config.findFirst({ select: { countingCurrent: true } }))?.countingCurrent ?? current;
  await msg.reply({ content: `❌ Mauvais nombre ! Le prochain était **${next + 1}**. Remise à zéro ! 😢` }).catch(() => {});
  await db.config.updateMany({ data: { countingCurrent: 0 } });
  invalidateConfigCache();
  await msg.react("❌").catch(() => {});
}

// ── Commandes personnalisées ───────────────────────────────────────────────────
async function handleCustomCommand(msg: Message, cc: NonNullable<CcRow>): Promise<void> {
  try {
    const cd = checkCooldown(`cc:${msg.author.id}:${cc.name}`, cc.cooldown || 3);
    if (cd > 0) return;
    const allowedCh: string[] = parseJson(cc.allowedChannels, []);
    if (allowedCh.length > 0 && !allowedCh.includes(msg.channelId)) return;
    const allowedRoles: string[] = parseJson(cc.allowedRoles, []);
    if (allowedRoles.length > 0 && !allowedRoles.some(r => msg.member?.roles.cache.has(r))) return;
    if (cc.deleteInvoke) await msg.delete().catch(() => {});
    if (cc.embedEnabled) {
      const e = new EmbedBuilder().setDescription(cc.response);
      if (cc.embedTitle) e.setTitle(cc.embedTitle);
      if (cc.embedColor) {
        const color = parseInt((cc.embedColor as string).replace("#", ""), 16);
        if (!isNaN(color)) e.setColor(color as ColorResolvable);
      }
      await (msg.channel as TextChannel).send({ embeds: [e], allowedMentions: { parse: ["users", "roles"] } }).catch(() => {});
    } else {
      // @everyone / @here ne sont jamais déclenchés par une commande personnalisée (n'importe quel membre peut l'invoquer)
      await (msg.channel as TextChannel).send({ content: cc.response, allowedMentions: { parse: ["users", "roles"] } }).catch(() => {});
    }
    await db.customCommand.update({ where: { name: cc.name }, data: { usageCount: { increment: 1 } } });
  } catch (e) { console.error("[CUSTOM_CMD]", e); }
}
