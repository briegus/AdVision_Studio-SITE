// ═══════════════════════════════════════════════════════════════════════════════
// promotionPanel.ts — Panel cliquable pour donner un grade ou licencier, sans
// taper /promotion donner @membre grade:... à chaque fois.
// Réutilise applyDonnerPromotion / applyLicenciement de promotion.ts — zéro
// duplication de la logique DB/DM/annonce.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  EmbedBuilder,
  type ButtonInteraction,
  type UserSelectMenuInteraction,
  type StringSelectMenuInteraction,
  type ModalSubmitInteraction,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import { em, COLORS, isStaffMember, BOT_LOGO } from "../utils/helpers.js";
import { GRADES, gradeLabel, applyDonnerPromotion, applyLicenciement, type GradeValue } from "../commands/utility/promotion.js";

const PREFIX = "promopanel";

// Session en mémoire : chaque staff qui utilise le panel a sa propre sélection en cours.
// Volontairement simple (pas de TTL) — un panel de promotion n'est pas utilisé en masse,
// et un redémarrage du bot réinitialise proprement (pas de fuite mémoire à long terme).
const sessions = new Map<string, { memberId?: string; grade?: GradeValue }>();

function getSession(userId: string) {
  if (!sessions.has(userId)) sessions.set(userId, {});
  return sessions.get(userId)!;
}

export function buildPromotionPanelEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle("👔 Panel Promotion & Staff")
    .setDescription(
      "**1.** Choisis un membre dans le menu ci-dessous\n" +
      "**2.** Choisis un grade\n" +
      "**3.** Clique **Donner** ou **Licencier**\n\n" +
      "*Pour une rétrogradation sans annonce/DM, utilise `/promotion retirer`.*"
    )
    .setFooter({ text: "AdVision Studio • Réservé au staff" })
    .setThumbnail(BOT_LOGO)
    .setTimestamp();
}

export function buildPromotionPanelRows(): [ActionRowBuilder<UserSelectMenuBuilder>, ActionRowBuilder<StringSelectMenuBuilder>, ActionRowBuilder<ButtonBuilder>] {
  const userRow = new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
    new UserSelectMenuBuilder().setCustomId(`${PREFIX}:user`).setPlaceholder("1️⃣ Choisir un membre…"),
  );
  const gradeRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`${PREFIX}:grade`).setPlaceholder("2️⃣ Choisir un grade…")
      .addOptions(GRADES.map(g => ({ label: g.label, value: g.value }))),
  );
  const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:donner`).setLabel("Donner le grade").setEmoji("✅").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${PREFIX}:licencier`).setLabel("Licencier").setEmoji("🚪").setStyle(ButtonStyle.Danger),
  );
  return [userRow, gradeRow, btnRow];
}

async function checkStaff(i: ButtonInteraction | UserSelectMenuInteraction | StringSelectMenuInteraction | ModalSubmitInteraction): Promise<boolean> {
  // Le panel annonçait « Gérer les rôles requis » sans le vérifier : tout membre du support pouvait publier une promotion / un licenciement.
  const ok = !!(i.memberPermissions?.has("ManageRoles") || i.memberPermissions?.has("Administrator")) && await isStaffMember(i.member as GuildMember | null, i.memberPermissions);
  if (!ok) await i.reply({ embeds: [em.err("Réservé à l'équipe disposant de la permission **Gérer les rôles**.")], flags: MessageFlags.Ephemeral });
  return ok;
}

export async function handlePromotionPanelUserSelect(i: UserSelectMenuInteraction): Promise<boolean> {
  if (i.customId !== `${PREFIX}:user`) return false;
  if (!(await checkStaff(i))) return true;
  const session = getSession(i.user.id);
  session.memberId = i.values[0];
  const member = i.users.first();
  await i.reply({ embeds: [em.ok(`👤 Membre sélectionné : ${member ?? "?"}`)], flags: MessageFlags.Ephemeral });
  return true;
}

export async function handlePromotionPanelGradeSelect(i: StringSelectMenuInteraction): Promise<boolean> {
  if (i.customId !== `${PREFIX}:grade`) return false;
  if (!(await checkStaff(i))) return true;
  const session = getSession(i.user.id);
  session.grade = i.values[0] as GradeValue;
  await i.reply({ embeds: [em.ok(`👔 Grade sélectionné : ${gradeLabel(session.grade)}`)], flags: MessageFlags.Ephemeral });
  return true;
}

export async function handlePromotionPanelButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}:`)) return false;
  const action = i.customId.split(":")[1];
  if (action !== "donner" && action !== "licencier") return false;
  if (!(await checkStaff(i))) return true;

  const session = getSession(i.user.id);
  if (!session.memberId) {
    await i.reply({ embeds: [em.warn("Choisis d'abord un membre dans le menu ci-dessus.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === "donner" && !session.grade) {
    await i.reply({ embeds: [em.warn("Choisis d'abord un grade dans le menu ci-dessus.")], flags: MessageFlags.Ephemeral });
    return true;
  }

  const modal = new ModalBuilder()
    .setCustomId(`${PREFIX}modal:${action}`)
    .setTitle(action === "donner" ? "Donner le grade" : "Licencier");
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("raison")
        .setLabel(action === "licencier" ? "Raison du licenciement" : "Raison (optionnelle)")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(action === "licencier")
        .setMaxLength(500),
    ),
  );
  await i.showModal(modal);
  return true;
}

export async function handlePromotionPanelModal(i: ModalSubmitInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}modal:`)) return false;
  const action = i.customId.split(":")[1];
  if (!(await checkStaff(i))) return true;

  const session = getSession(i.user.id);
  if (!session.memberId || !i.guild) {
    await i.reply({ embeds: [em.err("Sélection perdue, recommence (choisis un membre + grade).")], flags: MessageFlags.Ephemeral });
    return true;
  }

  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const target = await i.guild.members.fetch(session.memberId).catch(() => null);
  if (!target) {
    await i.editReply({ embeds: [em.err("Membre introuvable sur ce serveur (a-t-il quitté ?).")] });
    return true;
  }

  const raison = i.fields.getTextInputValue("raison") || "Aucune raison fournie";
  const ch     = (i.channel ?? undefined) as TextChannel | undefined;

  if (action === "donner") {
    if (!session.grade || !ch) { await i.editReply({ embeds: [em.err("Grade manquant ou salon introuvable.")] }); return true; }
    const { dmOk } = await applyDonnerPromotion({ target, grade: session.grade, grantedBy: i.user, raison, targetCh: ch });
    await i.editReply({ embeds: [em.ok(`Grade **${gradeLabel(session.grade)}** enregistré et annoncé pour ${target}${dmOk ? " — DM envoyé." : " (DM impossible)."}\n⚠️ **Aucun rôle Discord n'a été modifié** : ce panel n'attribue pas de rôle. Pour changer les rôles (avec contrôle de hiérarchie), utilisez \`/promotion donner\` avec l'option \`role_donner\`.`)] });
  } else {
    const embed = await applyLicenciement({ target, raison, grantedBy: i.user, channelId: i.channelId ?? "" });
    await i.editReply({ embeds: [embed] });
  }

  sessions.delete(i.user.id); // reset la sélection après usage
  return true;
}
