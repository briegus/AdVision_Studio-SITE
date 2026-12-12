// ═══════════════════════════════════════════════════════════════════════════════
// /statut — AdVision Studio
//
// Adapté d'un ancien système : la logique "commande de marchandises" (livraison /
// retrait dépôt) a été remplacée par un suivi de PRESTATION numérique
// (prise en charge → en cours → terminée / refusée), cohérent avec l'activité
// d'AdVision Studio (projets de montage vidéo ou de serveur Discord, questions, support, etc.).
//
// Conservé à l'identique (générique) :
//   • /statut partenariat accepte / refuse / en_attente
//   • /statut recrutement accepte / refuse / en_attente
//   • /statut autre resolu / non_resolu
//   • /statut ticket demander_fermeture
//   • option ticket_id universelle, vérif staff par panel, logs
// ═══════════════════════════════════════════════════════════════════════════════

import {
  MessageFlags,
  SlashCommandBuilder,
  SlashCommandStringOption,
  SlashCommandBooleanOption,
  SlashCommandSubcommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  type ChatInputCommandInteraction,
  type TextChannel,
  type GuildMember,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db, getCachedConfig } from "../../services/database.js";
import { em, COLORS , safeJsonParse } from "../../utils/helpers.js";
import { closeTicket } from "../../tickets/ticketConstants.js";
import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";

// Interactions "staff-checkable" : slash commande, bouton, ou soumission de modal
type StaffInteraction = ChatInputCommandInteraction | ButtonInteraction | ModalSubmitInteraction;

// ═══════════════════════════════════════════════════════════════════════════════
// HELPERS VISUELS
// ═══════════════════════════════════════════════════════════════════════════════

// ── Couleur dynamique par grade staff ─────────────────────────────────────────
function getStaffColor(grade: string | null | undefined): number {
  const MAP: Record<string, number> = {
    fondateur:        0xF1C40F,
    co_fondateur:      0xE67E22,
    responsable:       0x3498DB,
    haut_grade:        0x9B59B6,
    membre_confirme:   0x27AE60,
    membre_debutant:   0x95A5A6,
  };
  return MAP[grade ?? ""] ?? 0xF2F2F2;
}

// ── Fil de prestation visuel ───────────────────────────────────────────────────
export type PrestationStep = "prise_en_charge" | "en_cours" | "terminee" | "refusee";

export const STEPS_PRESTATION: { key: PrestationStep; label: string; icon: string }[] = [
  { key: "prise_en_charge", label: "Prise en charge", icon: "📩" },
  { key: "en_cours",        label: "En cours",         icon: "⚙️" },
  { key: "terminee",        label: "Terminée",         icon: "✅" },
];

function buildProgressBar(current: PrestationStep): string {
  if (current === "refusee") return "❌  Demande refusée";
  const idx = STEPS_PRESTATION.findIndex(s => s.key === current);
  return STEPS_PRESTATION.map((s, i) => {
    if (i < idx)   return `~~${s.icon} ${s.label}~~`;
    if (i === idx) return `**${s.icon} ${s.label}**`;
    return `${s.icon} ${s.label}`;
  }).join("  ›  ");
}

// ── Embed principal prestation ─────────────────────────────────────────────────
export function buildPrestationEmbed(opts: {
  step:      PrestationStep;
  numStr:    string;
  creator:   string;
  staffName: string;
  staffAva:  string;
  note?:     string;
}): EmbedBuilder {
  const STEP_COLORS: Record<PrestationStep, number> = {
    prise_en_charge: 0x3498DB,
    en_cours:         0xF39C12,
    terminee:         0xC9CDD4,
    refusee:          0xE74C3C,
  };
  const STEP_TITLES: Record<PrestationStep, string> = {
    prise_en_charge: `Demande #${opts.numStr} — Prise en charge`,
    en_cours:         `Demande #${opts.numStr} — En cours de réalisation`,
    terminee:         `Demande #${opts.numStr} — Terminée ! ✅`,
    refusee:          `Demande #${opts.numStr} — Refusée`,
  };
  const STEP_DESCS: Record<PrestationStep, string> = {
    prise_en_charge: `Bonjour ${opts.creator} ! 👋\nVotre demande a bien été **prise en charge** par notre équipe.\nNous revenons vers vous très rapidement. Merci pour votre patience ! 🚀`,
    en_cours:         `Bonjour ${opts.creator} ! ⚙️\nVotre prestation est actuellement **en cours de réalisation**.\nNous vous informerons dès qu'elle sera terminée !`,
    terminee:         `Bonjour ${opts.creator} ! ✅\nVotre prestation a été **réalisée avec succès** !\nMerci de votre confiance et à très bientôt sur AdVision Studio ! 🎬`,
    refusee:          `Bonjour ${opts.creator},\nNous sommes dans l'impossibilité de traiter votre demande pour le moment.\nNous vous prions de nous excuser pour ce désagrément. N'hésitez pas à nous recontacter. 🙏`,
  };

  const e = new EmbedBuilder()
    .setColor(STEP_COLORS[opts.step])
    .setTitle(STEP_TITLES[opts.step])
    .setDescription(STEP_DESCS[opts.step])
    .addFields({ name: "📊 Avancement", value: buildProgressBar(opts.step), inline: false })
    .setFooter({ text: `AdVision Studio • Traité par ${opts.staffName}`, iconURL: opts.staffAva })
    .setTimestamp();

  if (opts.note) e.addFields({ name: "📝 Note du staff", value: opts.note, inline: false });
  return e;
}

// ── Embed statut générique (partenariat / recrutement / autre) ─────────────────
export function buildStatusEmbed(opts: {
  color:     number;
  icon:      string;
  title:     string;
  desc:      string;
  staffName: string;
  staffAva:  string;
  grade?:    string | null;
  extra?:    string;
}): EmbedBuilder {
  const accentColor = opts.grade ? getStaffColor(opts.grade) : opts.color;
  const e = new EmbedBuilder()
    .setColor(accentColor)
    .setTitle(`${opts.icon}  ${opts.title}`)
    .setDescription(opts.desc)
    .setFooter({ text: `AdVision Studio • Traité par ${opts.staffName}`, iconURL: opts.staffAva })
    .setTimestamp();

  if (opts.extra) e.addFields({ name: "📝 Note du staff", value: opts.extra, inline: false });
  return e;
}

// ── Option ticket_id réutilisable ──────────────────────────────────────────────
const ticketIdOpt = (s: SlashCommandSubcommandBuilder) =>
  s.addStringOption((o: SlashCommandStringOption) =>
    o.setName("ticket_id")
     .setDescription("ID ou numéro du ticket (si utilisé hors du salon ticket)")
     .setRequired(false)
     .setMaxLength(50)
  );

// ═══════════════════════════════════════════════════════════════════════════════
// HELPERS SÉCURITÉ
// ═══════════════════════════════════════════════════════════════════════════════

export async function checkStaffForTicket(
  i:             StaffInteraction,
  panelSupportRolesJson: string,
): Promise<boolean> {
  if (i.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return true;

  const member = i.member as GuildMember | null;
  if (!member) return false;

  const panelRoles = safeJsonParse<string[]>(panelSupportRolesJson || "[]", []);
  if (panelRoles.length > 0 && panelRoles.some(r => member.roles.cache.has(r))) return true;

  const cfg = await getCachedConfig();
  const globalRoles = safeJsonParse<string[]>(cfg?.ticketSupportRoles ?? "[]", []);
  return globalRoles.some(r => member.roles.cache.has(r));
}

/**
 * Envoie un embed de log dans le logChannel configuré.
 * Fire-and-forget : n'interrompt jamais la commande principale.
 */
export async function sendLog(
  i:       StaffInteraction,
  title:   string,
  desc:    string,
  color:   number,
  numStr:  string,
): Promise<void> {
  try {
    const cfg     = await getCachedConfig();
    const logChId = cfg?.ticketLogChannel ?? cfg?.logChannel;
    if (!logChId) return;
    const logCh = i.guild?.channels.cache.get(logChId) as TextChannel | undefined;
    if (!logCh) return;
    await logCh.send({
      embeds: [
        new EmbedBuilder()
          .setColor(color)
          .setTitle(`📋 ${title}`)
          .setDescription(desc)
          .addFields(
            { name: "Staff",  value: `${i.user} (${i.user.displayName})`, inline: true },
            { name: "Ticket", value: `#${numStr}`,                         inline: true },
          )
          .setTimestamp(),
      ],
    });
  } catch { /* log optionnel, ne bloque jamais */ }
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMMANDE
// ═══════════════════════════════════════════════════════════════════════════════
export default {
  data: new SlashCommandBuilder()
    .setName("statut")
    .setDescription("🎫 Mettre à jour le statut d'un ticket (utilisable depuis n'importe quel salon)")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)

    // ── PRESTATION ──────────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("prestation")
      .setDescription("💻 Actions pour les tickets de demande de prestation")
      .addSubcommand(s => ticketIdOpt(s
        .setName("prise_en_charge")
        .setDescription("📩 Demande prise en charge")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Note optionnelle").setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("en_cours")
        .setDescription("⚙️ Prestation en cours de réalisation")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Note optionnelle").setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("terminee")
        .setDescription("✅ Prestation terminée")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Note optionnelle").setMaxLength(500))
        .addBooleanOption((o: SlashCommandBooleanOption) => o.setName("fermer_apres").setDescription("Fermer le ticket automatiquement après ? (défaut: non)"))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("refusee")
        .setDescription("❌ Demande refusée")
        .addStringOption((o: SlashCommandStringOption) => o.setName("raison").setDescription("Raison du refus").setRequired(true).setMaxLength(500)))))

    // ── PARTENARIAT ─────────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("partenariat")
      .setDescription("🤝 Actions pour les tickets de partenariat")
      .addSubcommand(s => ticketIdOpt(s
        .setName("accepte")
        .setDescription("✅ Partenariat accepté")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Message pour le partenaire").setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("refuse")
        .setDescription("❌ Partenariat refusé")
        .addStringOption((o: SlashCommandStringOption) => o.setName("raison").setDescription("Raison du refus").setRequired(true).setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("en_attente")
        .setDescription("⏳ Partenariat en attente / à l'étude")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Message").setMaxLength(500)))))

    // ── RECRUTEMENT ─────────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("recrutement")
      .setDescription("📬 Actions pour les tickets de recrutement")
      .addSubcommand(s => ticketIdOpt(s
        .setName("accepte")
        .setDescription("✅ Candidature acceptée")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Message pour le candidat").setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("refuse")
        .setDescription("❌ Candidature refusée")
        .addStringOption((o: SlashCommandStringOption) => o.setName("raison").setDescription("Raison du refus").setRequired(true).setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("en_attente")
        .setDescription("⏳ Candidature en attente / à l'étude")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Message").setMaxLength(500)))))

    // ── AUTRE ───────────────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("autre")
      .setDescription("❓ Actions pour les tickets divers")
      .addSubcommand(s => ticketIdOpt(s
        .setName("resolu")
        .setDescription("✅ Demande résolue")
        .addStringOption((o: SlashCommandStringOption) => o.setName("note").setDescription("Note optionnelle").setMaxLength(500))))
      .addSubcommand(s => ticketIdOpt(s
        .setName("non_resolu")
        .setDescription("❌ Demande non résolue")
        .addStringOption((o: SlashCommandStringOption) => o.setName("raison").setDescription("Raison").setRequired(true).setMaxLength(500)))))

    // ── TICKET (actions générales) ───────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("ticket")
      .setDescription("🎫 Actions générales sur le ticket")
      .addSubcommand(s => ticketIdOpt(s
        .setName("demander_fermeture")
        .setDescription("🔒 Demander au client de fermer le ticket lui-même")
        .addStringOption((o: SlashCommandStringOption) => o.setName("message").setDescription("Message personnalisé (optionnel)").setMaxLength(500))))),

  async execute(i: ChatInputCommandInteraction) {

    // ── Trouver le ticket : salon courant OU ticket_id fourni ──────────────────
    const rawId  = i.options.getString("ticket_id");
    const ticket = rawId
      ? await db.ticket.findFirst({
          where:   { OR: [{ id: rawId }, { channelId: rawId }] },
          include: { panel: true },
        })
      : await db.ticket.findFirst({
          where:   { channelId: i.channelId! },
          include: { panel: true },
        });

    if (!ticket) {
      await i.reply({
        embeds: [em.err(
          rawId
            ? `Ticket \`${rawId}\` introuvable.`
            : "Aucun ticket dans ce salon. Utilisez l'option `ticket_id` pour cibler un ticket depuis un autre salon.",
        )],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (ticket.status === "closed") {
      await i.reply({
        embeds: [em.warn(
          `Le ticket **#${String(ticket.number).padStart(4, "0")}** est déjà **fermé**.\n` +
          `Impossible de mettre à jour le statut d'un ticket archivé.`,
        )],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const isStaff = await checkStaffForTicket(i, ticket.panel.supportRoles);
    if (!isStaff) {
      await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }

    const group     = i.options.getSubcommandGroup(true);
    const sub       = i.options.getSubcommand(true);
    const note      = i.options.getString("note") ?? i.options.getString("raison") ?? "";

    const staffName = i.user.displayName;
    const staffAva  = i.user.displayAvatarURL({ size: 128, extension: "png", forceStatic: true });
    const numStr    = String(ticket.number).padStart(4, "0");
    const creator   = `<@${ticket.creatorId}>`;

    const ch = (
      i.guild?.channels.cache.get(ticket.channelId) ??
      i.channel
    ) as TextChannel;

    const staffPromo = await db.promotion
      .findFirst({ where: { userId: i.user.id }, orderBy: { createdAt: "desc" } })
      .catch(() => null);
    const staffGrade = staffPromo?.toGrade ?? null;

    await i.deferReply({ flags: MessageFlags.Ephemeral });

    // ═══════════════════════════════════════════════════════════════════════════
    // PRESTATION
    // ═══════════════════════════════════════════════════════════════════════════
    if (group === "prestation") {

      if (sub === "prise_en_charge") {
        if (ticket.claimerId && ticket.claimerId !== i.user.id) {
          const alreadyClaimer = await i.client.users.fetch(ticket.claimerId).catch(() => null);
          const name = alreadyClaimer?.displayName ?? "un membre du staff";
          await i.followUp({
            embeds: [em.warn(
              `⚠️ Cette demande était déjà prise en charge par **${name}** (<@${ticket.claimerId}>).\n` +
              `Elle vous est maintenant réassignée.`,
            )],
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
        }

        await ch.send({
          content: creator,
          embeds:  [buildPrestationEmbed({ step: "prise_en_charge", numStr, creator, staffName, staffAva, note: note || undefined })],
        });

        await db.ticket.update({
          where: { id: ticket.id },
          data:  {
            status:       "claimed",
            claimerId:    i.user.id,
            claimedAt:    new Date(),
            lastActivity: new Date(),
          },
        });
        await i.editReply({ embeds: [em.ok("✅ Demande prise en charge.")] });
      }

      else if (sub === "en_cours") {
        await ch.send({
          content: creator,
          embeds:  [buildPrestationEmbed({ step: "en_cours", numStr, creator, staffName, staffAva, note: note || undefined })],
        });
        await db.ticket.update({
          where: { id: ticket.id },
          data:  { status: "in_progress", lastActivity: new Date(), autoCloseWarned: false },
        });
        await i.editReply({ embeds: [em.ok("✅ Statut mis à jour — En cours.")] });
      }

      else if (sub === "terminee") {
        const { buildAvisRow } = await import("../../tickets/avis.js");
        await ch.send({
          content: creator,
          embeds:  [buildPrestationEmbed({ step: "terminee", numStr, creator, staffName, staffAva, note: note || undefined })],
          components: [buildAvisRow(ticket.id)],
        });

        const fermerApres = i.options.getBoolean("fermer_apres") ?? false;

        if (fermerApres && i.guild) {
          await db.ticket.update({
            where: { id: ticket.id },
            data:  { lastActivity: new Date(), autoCloseWarned: false },
          });
          await closeTicket({
            ticketId: ticket.id,
            reason:   "Prestation terminée — fermeture automatique",
            guild:    i.guild,
            closerId: i.user.id,
          });
          sendLog(i, "Prestation terminée & fermée", `Demande #${numStr} terminée et ticket fermé par ${staffName}.`, COLORS.green as number, numStr).catch(() => {});
          await i.editReply({ embeds: [em.ok("✅ Prestation terminée. Ticket fermé et archivé.")] });
        } else {
          await db.ticket.update({
            where: { id: ticket.id },
            data:  { status: "delivered", lastActivity: new Date(), autoCloseWarned: false },
          });
          sendLog(i, "Prestation terminée", `Demande #${numStr} marquée comme terminée par ${staffName}.`, COLORS.green as number, numStr).catch(() => {});
          await i.editReply({ embeds: [em.ok("✅ Prestation terminée. Ticket laissé ouvert.")] });
        }
      }

      else if (sub === "refusee") {
        await ch.send({
          content: creator,
          embeds:  [buildPrestationEmbed({ step: "refusee", numStr, creator, staffName, staffAva, note: note || undefined })],
        });
        await db.ticket.update({
          where: { id: ticket.id },
          data:  { status: "refused", lastActivity: new Date(), autoCloseWarned: false },
        });
        sendLog(i, "Demande refusée", `Demande #${numStr} refusée par ${staffName}.\nRaison : ${note || "—"}`, COLORS.red as number, numStr).catch(() => {});
        await i.editReply({ embeds: [em.ok("Demande refusée. Ticket laissé ouvert.")] });
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PARTENARIAT
    // ═══════════════════════════════════════════════════════════════════════════
    else if (group === "partenariat") {

      if (sub === "accepte") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xC9CDD4, icon: "🤝",
          title: `Partenariat #${numStr} — Accepté !`,
          desc:  `Bonjour ${creator} ! 🎉\nNous avons le plaisir de vous annoncer que votre **partenariat est accepté** !\nBienvenue chez AdVision Studio 🎬\nUn membre de l'équipe vous contactera rapidement pour finaliser les détails.`,
          staffName, staffAva, grade: staffGrade, extra: note || undefined,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "accepted", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("✅ Partenariat accepté.")] });
      }

      else if (sub === "refuse") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xE74C3C, icon: "❌",
          title: `Partenariat #${numStr} — Refusé`,
          desc:  `Bonjour ${creator},\nAprès examen attentif de votre proposition, nous ne sommes malheureusement pas en mesure de donner suite à ce partenariat.\nMerci de l'intérêt que vous portez à AdVision Studio. 🙏`,
          staffName, staffAva, grade: staffGrade, extra: note,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "refused", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("Partenariat refusé.")] });
      }

      else if (sub === "en_attente") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xF39C12, icon: "⏳",
          title: `Partenariat #${numStr} — En cours d'étude`,
          desc:  `Bonjour ${creator} ! ⏳\nVotre proposition de partenariat est actuellement **à l'étude** par notre équipe.\nNous ferons de notre mieux pour vous répondre rapidement.`,
          staffName, staffAva, grade: staffGrade, extra: note || undefined,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "pending", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("Statut mis à jour.")] });
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // RECRUTEMENT
    // ═══════════════════════════════════════════════════════════════════════════
    else if (group === "recrutement") {

      if (sub === "accepte") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xC9CDD4, icon: "📬",
          title: `Recrutement #${numStr} — Candidature acceptée !`,
          desc:  `Bonjour ${creator} ! 🎉\nFélicitations, votre candidature a été **acceptée** !\nBienvenue dans l'équipe AdVision Studio ! 🌐\nUn membre de l'équipe va vous contacter très prochainement pour la suite.`,
          staffName, staffAva, grade: staffGrade, extra: note || undefined,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "accepted", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("✅ Candidature acceptée.")] });
      }

      else if (sub === "refuse") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xE74C3C, icon: "❌",
          title: `Recrutement #${numStr} — Candidature refusée`,
          desc:  `Bonjour ${creator},\nNous avons soigneusement étudié votre candidature mais ne sommes pas en mesure d'y donner suite pour le moment.\nNe vous découragez pas, vous pouvez retenter votre chance ultérieurement ! 💪`,
          staffName, staffAva, grade: staffGrade, extra: note,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "refused", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("Candidature refusée.")] });
      }

      else if (sub === "en_attente") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xF39C12, icon: "⏳",
          title: `Recrutement #${numStr} — En cours d'examen`,
          desc:  `Bonjour ${creator} ! ⏳\nVotre candidature est actuellement **en cours d'examen** par notre équipe.\nNous vous ferons un retour dans les plus brefs délais.`,
          staffName, staffAva, grade: staffGrade, extra: note || undefined,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "pending", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("Statut mis à jour.")] });
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // TICKET — actions générales
    // ═══════════════════════════════════════════════════════════════════════════
    else if (group === "ticket") {

      if (sub === "demander_fermeture") {
        const msgPerso = i.options.getString("message");
        const embed = new EmbedBuilder()
          .setColor(0xF39C12)
          .setTitle("🔒  Demande de fermeture")
          .setDescription(
            msgPerso
              ? msgPerso
              : `Bonjour ${creator} ! 👋\nVotre ticket semble traité. Pourriez-vous le **fermer vous-même** lorsque tout est bon pour vous ?\nMerci ! 🙏`
          )
          .setFooter({ text: `AdVision Studio • Demande du staff`, iconURL: staffAva })
          .setTimestamp();

        await ch.send({ content: creator, embeds: [embed] });
        sendLog(i, "Demande de fermeture", `Fermeture demandée par ${staffName} sur ticket #${numStr}.`, COLORS.orange as number, numStr).catch(() => {});
        await db.ticket.update({ where: { id: ticket.id }, data: { lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("✅ Demande de fermeture envoyée.")] });
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // AUTRE
    // ═══════════════════════════════════════════════════════════════════════════
    else if (group === "autre") {

      if (sub === "resolu") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xC9CDD4, icon: "✅",
          title: `Ticket #${numStr} — Demande résolue`,
          desc:  `Bonjour ${creator} ! ✅\nVotre demande a été **traitée et résolue**.\nMerci d'avoir contacté le support AdVision Studio. N'hésitez pas à revenir si besoin ! 🌐`,
          staffName, staffAva, grade: staffGrade, extra: note || undefined,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "resolved", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("✅ Demande résolue.")] });
      }

      else if (sub === "non_resolu") {
        await ch.send({ content: creator, embeds: [buildStatusEmbed({
          color: 0xE74C3C, icon: "❌",
          title: `Ticket #${numStr} — Impossible à traiter`,
          desc:  `Bonjour ${creator},\nNous ne sommes malheureusement pas en mesure de traiter votre demande pour le moment.\nN'hésitez pas à nous recontacter si la situation évolue. 🙏`,
          staffName, staffAva, grade: staffGrade, extra: note,
        })] });
        await db.ticket.update({ where: { id: ticket.id }, data: { status: "unresolved", lastActivity: new Date(), autoCloseWarned: false } });
        await i.editReply({ embeds: [em.ok("Statut mis à jour.")] });
      }
    }
  },
} satisfies Command;
