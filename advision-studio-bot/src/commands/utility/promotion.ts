// ═══════════════════════════════════════════════════════════════════════════════
// /promotion — Système de grades/promotions pour AdVision Studio
// Commande unique (fusion de l'ancien /promotion + /promotion-employe) :
// donner / retirer / licencier / voir / liste, avec gestion multi-rôles.
// ═══════════════════════════════════════════════════════════════════════════════
import { MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  type GuildMember,
  type TextChannel,
  type Role,
  type APIRole,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, BOT_THUMB } from "../../utils/helpers.js";
import { checkRoleChange, hasSensitivePermission, type RoleLike } from "../../services/staff.js";

// ── Grades d'AdVision Studio ─────────────────────────────────────────────
// Modifiez cette liste selon votre hiérarchie (ordre = ordre hiérarchique)
export const GRADES = [
  { label: "👑 FONDATEUR",          value: "fondateur" },
  { label: "🤝 CO-FONDATEUR",       value: "co_fondateur" },
  { label: "🏅 RESPONSABLE",        value: "responsable" },
  { label: "⭐ HAUT GRADÉ",         value: "haut_grade" },
  { label: "✅ MEMBRE CONFIRMÉ",    value: "membre_confirme" },
  { label: "🆕 MEMBRE DÉBUTANT",    value: "membre_debutant" },
] as const;

export type GradeValue = typeof GRADES[number]["value"];
export function gradeLabel(value: string): string {
  if (value === "licencie") return "🚪 LICENCIÉ";
  return GRADES.find(g => g.value === value)?.label ?? value;
}

// Applique jusqu'à 3 changements de rôles Discord en une fois (best-effort, log sur échec)
export async function applyRoles(
  target: GuildMember,
  toAdd: (Role | APIRole | null | undefined)[],
  toRemove: (Role | APIRole | null | undefined)[],
): Promise<void> {
  for (const r of toRemove) if (r) await target.roles.remove(r.id).catch(e => console.error("[ROLES:REMOVE]", e));
  for (const r of toAdd)    if (r) await target.roles.add(r.id).catch(e => console.error("[ROLES:ADD]", e));
}


// ── Contrôle de hiérarchie AVANT de toucher aux rôles (le bot agit avec ses propres droits) ──
async function roleGuard(i: ChatInputCommandInteraction, target: GuildMember, add: (Role | APIRole | null)[], remove: (Role | APIRole | null)[]): Promise<string | null> {
  const guild = i.guild;
  if (!guild) return "Serveur introuvable.";
  const toLike = (r: Role | APIRole | null): RoleLike | "inconnu" | null => {
    if (!r) return null;
    const full = guild.roles.cache.get(r.id);
    return full ? { id: full.id, position: full.position, managed: full.managed, sensitive: hasSensitivePermission(full.permissions) } : "inconnu";
  };
  const a = add.map(toLike), d = remove.map(toLike);
  if ([...a, ...d].includes("inconnu")) return "Rôle introuvable sur ce serveur.";
  const invoker = i.member as GuildMember;
  return checkRoleChange({
    guildId: guild.id, ownerId: guild.ownerId, botHighest: guild.members.me?.roles.highest.position ?? 0,
    invoker: { id: i.user.id, isAdmin: i.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false, highest: invoker.roles.highest.position },
    target: { id: target.id, highest: target.roles.highest.position },
    add: a.filter((x): x is RoleLike => !!x && x !== "inconnu"), remove: d.filter((x): x is RoleLike => !!x && x !== "inconnu"),
  });
}

// ── Logique partagée "donner un grade" — utilisée par /promotion donner ET le panel ──
export async function applyDonnerPromotion(opts: {
  target:      GuildMember;
  grade:       GradeValue;
  grantedBy:   import("discord.js").User;
  raison:      string;
  targetCh:    TextChannel;
  roleDonner?: Role | APIRole | null;
  roleRet1?:   Role | APIRole | null;
  roleRet2?:   Role | APIRole | null;
}): Promise<{ dmOk: boolean; fromGrade: string | null }> {
  const { target, grade, grantedBy, raison, targetCh } = opts;

  const lastPromo = await db.promotion.findFirst({ where: { userId: target.id }, orderBy: { createdAt: "desc" } });
  const fromGrade = lastPromo?.toGrade ?? null;

  const newPromo = await db.promotion.create({
    data: { userId: target.id, grantedBy: grantedBy.id, fromGrade, toGrade: grade, reason: raison, channelId: targetCh.id },
  });

  await applyRoles(target, [opts.roleDonner], [opts.roleRet1, opts.roleRet2]);

  const isUpgrade = fromGrade
    ? GRADES.findIndex(g => g.value === grade) > GRADES.findIndex(g => g.value === fromGrade)
    : true;

  const embed = new EmbedBuilder()
    .setColor(isUpgrade ? COLORS.green : COLORS.orange)
    .setTitle(isUpgrade ? "🎉 Promotion !" : "🔄 Changement de grade")
    .setDescription(`${target} vient de recevoir le grade **${gradeLabel(grade)}** !`)
    .setThumbnail(target.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
    .addFields(
      { name: "👤 Membre",        value: `${target} \`${target.user.username}\``, inline: true },
      { name: "👔 Nouveau grade", value: gradeLabel(grade),                        inline: true },
      ...(fromGrade ? [{ name: "📌 Ancien grade", value: gradeLabel(fromGrade),    inline: true }] : []),
      { name: "👑 Accordé par",   value: `${grantedBy}`,                           inline: true },
      ...(opts.roleDonner ? [{ name: "🎭 Rôle attribué", value: `${opts.roleDonner}`, inline: true }] : []),
      { name: "📝 Raison",        value: raison,                                   inline: false },
    )
    .setFooter({ text: "AdVision Studio • Ressources Humaines" })
    .setTimestamp();

  const msg = await targetCh.send({ content: `Félicitations ${target} ! 🎉`, embeds: [embed] }).catch(() => null);
  if (msg) await db.promotion.update({ where: { id: newPromo.id }, data: { messageId: msg.id } }).catch(() => {});

  const dmEmbed = new EmbedBuilder()
    .setColor(isUpgrade ? COLORS.green : COLORS.orange)
    .setTitle(isUpgrade ? "🎉 Félicitations pour votre promotion !" : "🔄 Changement de grade")
    .setDescription(
      isUpgrade
        ? `Bonjour **${target.user.displayName}** ! 👋\n\nVous avez été promu(e) au grade **${gradeLabel(grade)}** au sein d'**AdVision Studio**.\n\nCette promotion est la reconnaissance de votre investissement et de votre sérieux. Continuez comme ça ! 🎬`
        : `Bonjour **${target.user.displayName}**,\n\nVotre grade a été modifié vers **${gradeLabel(grade)}** au sein d'**AdVision Studio**.\n\nSi vous avez des questions, n'hésitez pas à contacter la direction.`
    )
    .addFields(
      { name: "👔 Nouveau grade", value: gradeLabel(grade),                     inline: true },
      ...(fromGrade ? [{ name: "📌 Ancien grade", value: gradeLabel(fromGrade), inline: true }] : []),
      { name: "📝 Raison",        value: raison,                                inline: false },
    )
    .setThumbnail(BOT_THUMB)
    .setFooter({ text: "AdVision Studio • Ressources Humaines" })
    .setTimestamp();
  const dmOk = await target.user.send({ embeds: [dmEmbed] }).then(() => true).catch(() => false);

  return { dmOk, fromGrade };
}

// ── Logique partagée "licencier" — utilisée par /promotion licencier ET le panel ──
export async function applyLicenciement(opts: {
  target:     GuildMember;
  raison:     string;
  grantedBy:  import("discord.js").User;
  channelId:  string;
  roleRet1?:  Role | APIRole | null;
  roleRet2?:  Role | APIRole | null;
}) {
  const { target, raison, grantedBy, channelId } = opts;

  await applyRoles(target, [], [opts.roleRet1, opts.roleRet2]);

  await db.promotion.create({
    data: { userId: target.id, grantedBy: grantedBy.id, fromGrade: null, toGrade: "licencie", reason: raison, channelId },
  });

  const embed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle("🚪 Licenciement")
    .setThumbnail(target.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
    .addFields(
      { name: "👤 Membre",     value: `${target} \`${target.user.username}\``, inline: true },
      { name: "👑 Décidé par", value: `${grantedBy}`,                          inline: true },
      { name: "📝 Raison",     value: raison,                                  inline: false },
    )
    .setFooter({ text: "AdVision Studio • Ressources Humaines" })
    .setTimestamp();

  await target.user.send({
    embeds: [new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle("📨 Notification RH — AdVision Studio")
      .setDescription(`Vous avez été **licencié(e)** d'AdVision Studio.\n\n**Raison :** ${raison}`)
      .setThumbnail(BOT_THUMB)
      .setTimestamp()],
  }).catch(() => {});

  return embed;
}

export default {
  data: new SlashCommandBuilder()
    .setName("promotion")
    .setDescription("👔 Système de grades et promotions")
    .setDMPermission(false)

    // ── PROMOUVOIR ────────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("donner")
      .setDescription("⬆️ Donner un grade à un membre")
      .addUserOption(o => o.setName("membre").setDescription("Membre à promouvoir").setRequired(true))
      .addStringOption(o => o
        .setName("grade")
        .setDescription("Grade à attribuer")
        .setRequired(true)
        .addChoices(...GRADES.map(g => ({ name: g.label, value: g.value }))))
      .addRoleOption(o => o.setName("role_donner").setDescription("Rôle Discord à attribuer"))
      .addRoleOption(o => o.setName("role_retirer").setDescription("Ancien rôle Discord à retirer"))
      .addRoleOption(o => o.setName("role_retirer_2").setDescription("2ème ancien rôle à retirer"))
      .addStringOption(o => o.setName("raison").setDescription("Raison de la promotion").setMaxLength(300))
      .addChannelOption(o => o.setName("salon").setDescription("Salon pour l'annonce (défaut: salon actuel)")))

    // ── RÉTROGRADER ───────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("retirer")
      .setDescription("⬇️ Rétrograder ou retirer le grade d'un membre")
      .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
      .addStringOption(o => o
        .setName("grade")
        .setDescription("Nouveau grade (après rétrogradation)")
        .setRequired(true)
        .addChoices(...GRADES.map(g => ({ name: g.label, value: g.value }))))
      .addRoleOption(o => o.setName("role_retirer").setDescription("Rôle Discord à retirer"))
      .addRoleOption(o => o.setName("role_retirer_2").setDescription("2ème rôle Discord à retirer"))
      .addStringOption(o => o.setName("raison").setDescription("Raison").setMaxLength(300)))

    // ── LICENCIER ─────────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("licencier")
      .setDescription("🚪 Licencier un membre (retire tous ses grades)")
      .addUserOption(o => o.setName("membre").setDescription("Membre").setRequired(true))
      .addStringOption(o => o.setName("raison").setDescription("Raison du licenciement").setRequired(true).setMaxLength(500))
      .addRoleOption(o => o.setName("role_retirer").setDescription("Rôle à retirer"))
      .addRoleOption(o => o.setName("role_retirer_2").setDescription("2ème rôle à retirer")))

    // ── VOIR ──────────────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("voir")
      .setDescription("📋 Voir le grade et l'historique d'un membre")
      .addUserOption(o => o.setName("membre").setDescription("Membre (défaut: vous-même)")))

    // ── LISTE ─────────────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("liste")
      .setDescription("📋 Voir toutes les promotions récentes"))

    // ── PANEL ─────────────────────────────────────────────────────────────
    .addSubcommand(s => s
      .setName("panel")
      .setDescription("📌 Poster le panel promotion cliquable dans ce salon")) as SlashCommandBuilder,

  async execute(i, _client) {
    const sub = i.options.getSubcommand();

    // ── PANEL ─────────────────────────────────────────────────────────────
    if (sub === "panel") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      const { buildPromotionPanelEmbed, buildPromotionPanelRows } = await import("../../tickets/promotionPanel.js");
      await i.reply({ embeds: [buildPromotionPanelEmbed()], components: buildPromotionPanelRows() });
      return;
    }

    // ── DONNER ────────────────────────────────────────────────────────────
    if (sub === "donner") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const target = i.options.getMember("membre") as GuildMember | null;
      if (!target) { await i.editReply({ embeds: [em.err("Membre introuvable sur ce serveur (a-t-il quitté ?).")] }); return; }
      const grade      = i.options.getString("grade", true) as GradeValue;
      const roleDonner = i.options.getRole("role_donner");
      const roleRet1   = i.options.getRole("role_retirer");
      const roleRet2   = i.options.getRole("role_retirer_2");
      const raison     = i.options.getString("raison") ?? "Aucune raison fournie";
      const targetCh   = (i.options.getChannel("salon") ?? i.channel) as TextChannel;

      const guardErr = await roleGuard(i, target, [roleDonner], [roleRet1, roleRet2]);
      if (guardErr) { await i.editReply({ embeds: [em.err(guardErr)] }); return; }

      const { dmOk } = await applyDonnerPromotion({
        target, grade, grantedBy: i.user, raison, targetCh,
        roleDonner, roleRet1, roleRet2,
      });

      await i.editReply({ embeds: [em.ok(`Grade **${gradeLabel(grade)}** attribué à ${target}${dmOk ? " — DM envoyé." : " (DM impossible, DMs probablement fermés)."}`)] });
      return;
    }

    // ── RETIRER / RÉTROGRADER ─────────────────────────────────────────────
    if (sub === "retirer") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const target = i.options.getMember("membre") as GuildMember | null;
      if (!target) { await i.editReply({ embeds: [em.err("Membre introuvable sur ce serveur (a-t-il quitté ?).")] }); return; }
      const grade     = i.options.getString("grade", true) as GradeValue;
      const roleRet1  = i.options.getRole("role_retirer");
      const roleRet2  = i.options.getRole("role_retirer_2");
      const raison    = i.options.getString("raison") ?? "Rétrogradation";

      const guardErr = await roleGuard(i, target, [], [roleRet1, roleRet2]);
      if (guardErr) { await i.editReply({ embeds: [em.err(guardErr)] }); return; }

      const lastPromo = await db.promotion.findFirst({
        where:   { userId: target.id },
        orderBy: { createdAt: "desc" },
      });

      await db.promotion.create({
        data: {
          userId:    target.id,
          grantedBy: i.user.id,
          fromGrade: lastPromo?.toGrade ?? null,
          toGrade:   grade,
          reason:    raison,
          channelId: i.channelId!,
        },
      });

      await applyRoles(target, [], [roleRet1, roleRet2]);

      await i.editReply({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.orange)
          .setTitle("🔄 Grade modifié")
          .addFields(
            { name: "Membre",        value: `${target}`,       inline: true },
            { name: "Nouveau grade", value: gradeLabel(grade), inline: true },
            { name: "Raison",        value: raison,            inline: false },
          )
          .setTimestamp()],
      });
      return;
    }

    // ── LICENCIER ─────────────────────────────────────────────────────────
    if (sub === "licencier") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const target = i.options.getMember("membre") as GuildMember | null;
      if (!target) { await i.editReply({ embeds: [em.err("Membre introuvable sur ce serveur (a-t-il quitté ?).")] }); return; }
      const raison   = i.options.getString("raison", true);
      const roleRet1 = i.options.getRole("role_retirer");
      const roleRet2 = i.options.getRole("role_retirer_2");

      const guardErr = await roleGuard(i, target, [], [roleRet1, roleRet2]);
      if (guardErr) { await i.editReply({ embeds: [em.err(guardErr)] }); return; }

      await applyRoles(target, [], [roleRet1, roleRet2]);

      await db.promotion.create({
        data: {
          userId:    target.id,
          grantedBy: i.user.id,
          fromGrade: null,
          toGrade:   "licencie",
          reason:    raison,
          channelId: i.channelId!,
        },
      });

      const embed = new EmbedBuilder()
        .setColor(COLORS.red)
        .setTitle("🚪 Licenciement")
        .setThumbnail(target.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
        .addFields(
          { name: "👤 Membre",     value: `${target} \`${target.user.username}\``, inline: true },
          { name: "👑 Décidé par", value: `${i.user}`,                             inline: true },
          { name: "📝 Raison",     value: raison,                                  inline: false },
        )
        .setFooter({ text: "AdVision Studio • Ressources Humaines" })
        .setTimestamp();

      await target.user.send({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle("📨 Notification RH — AdVision Studio")
          .setDescription(`Vous avez été **licencié(e)** d'AdVision Studio.\n\n**Raison :** ${raison}`)
          .setThumbnail(BOT_THUMB)
          .setTimestamp()],
      }).catch(() => {});

      await i.editReply({ embeds: [embed] });
      return;
    }

    // ── VOIR ──────────────────────────────────────────────────────────────
    if (sub === "voir") {
      const target = (i.options.getMember("membre") as GuildMember | null) ?? (i.member as GuildMember);
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const promos = await db.promotion.findMany({
        where:   { userId: target.id },
        orderBy: { createdAt: "desc" },
        take:    10,
      });

      const currentGrade = promos[0]?.toGrade ?? null;

      const e = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle(`👔 Dossier RH — ${target.user.displayName}`)
        .setThumbnail(target.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }))
        .addFields(
          {
            name:  "🏅 Grade actuel",
            value: currentGrade ? gradeLabel(currentGrade) : "`Aucun grade attribué`",
            inline: false,
          },
          {
            name:  "📋 Historique (10 derniers)",
            value: (() => {
              if (promos.length === 0) return "`Aucun historique`";
              const lines = promos.map(p =>
                `${p.fromGrade ? `~~${gradeLabel(p.fromGrade)}~~` : "Entrée"} → **${gradeLabel(p.toGrade)}** <t:${Math.floor(p.createdAt.getTime()/1000)}:R>`
              );
              // Protéger la limite 1024 chars
              let result = "";
              for (const line of lines) {
                if ((result + "\n" + line).length > 1020) { result += "\n*…et plus*"; break; }
                result += (result ? "\n" : "") + line;
              }
              return result;
            })(),
            inline: false,
          },
        )
        .setFooter({ text: "AdVision Studio • Ressources Humaines" })
        .setTimestamp();

      await i.editReply({ embeds: [e] });
      return;
    }

    // ── LISTE ─────────────────────────────────────────────────────────────
    if (sub === "liste") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const recent = await db.promotion.findMany({
        orderBy: { createdAt: "desc" },
        take:    20,
      });

      const e = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("📋 Promotions récentes")
        .setDescription(
          recent.length > 0
            ? recent.map(p =>
                `<@${p.userId}> → **${gradeLabel(p.toGrade)}** par <@${p.grantedBy}> <t:${Math.floor(p.createdAt.getTime()/1000)}:R>`
              ).join("\n")
            : "Aucune promotion enregistrée."
        )
        .setFooter({ text: `${recent.length} entrée(s)` })
        .setTimestamp();

      await i.editReply({ embeds: [e] });
      return;
    }
  },
} satisfies Command;
