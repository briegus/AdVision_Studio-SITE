// ═══════════════════════════════════════════════════════════════════════════════
// genericStatusPanel.ts — Panel de statut cliquable pour tous les tickets
// AdVision Studio (prestations : projet de montage vidéo, serveur Discord / question /
// support / autre, ainsi que partenariat). Réutilise buildStatusEmbed +
// buildPrestationEmbed + checkStaffForTicket + sendLog de statut.ts pour
// garantir un comportement identique à /statut, sans dupliquer la logique.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  EmbedBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type TextChannel,
} from "discord.js";
import { db } from "../services/database.js";
import { em, COLORS, parseJson } from "../utils/helpers.js";
import { buildStatusEmbed, buildPrestationEmbed, checkStaffForTicket, sendLog } from "../commands/tickets/statut.js";
import { isPrestationCategoryId, LEGACY_TICKET_CATEGORIES, type TicketCategoryId } from "./ticketConstants.js";

const PREFIX = "gspanel";

export type PanelCategory = "partenariat" | "recrutement" | "prestation";

/** Catégories de ticket qui suivent le fil « prestation » (générique services). */
// "siteweb" / "sitebot" : retirés du système actif (PHASE 5), reconnus seulement pour les tickets déjà enregistrés en base (LEGACY_TICKET_CATEGORIES).
const PRESTATION_CATEGORIES: string[] = ["question", "support", "autre"];

export function detectCategory(formResponses: string | null): PanelCategory | null {
  const data = parseJson<Record<string, string>>(formResponses ?? "{}", {});
  const cat = data["_category"] as string | undefined;
  if (cat === "partenariat") return "partenariat";
  if (cat === "recrutement") return "recrutement";
  if (cat && (PRESTATION_CATEGORIES.includes(cat) || isPrestationCategoryId(cat) || cat in LEGACY_TICKET_CATEGORIES)) return "prestation";
  return null;
}

export function buildGenericPanelEmbed(category: PanelCategory, numStr: string): EmbedBuilder {
  const TITLES: Record<PanelCategory, string> = {
    partenariat: `🤝 Suivi du partenariat #${numStr}`,
    recrutement: `📬 Suivi de candidature #${numStr}`,
    prestation:  `🎫 Suivi de la demande #${numStr}`,
  };
  return new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle(TITLES[category])
    .setDescription("L'équipe traite votre demande — vous serez notifié ici de toute mise à jour.")
    .setFooter({ text: "AdVision Studio • Boutons ci-dessous réservés à l'équipe" })
    .setTimestamp();
}

export function buildGenericPanelRows(category: PanelCategory, ticketId: string): ActionRowBuilder<ButtonBuilder>[] {
  if (category === "prestation") {
    return [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${PREFIX}:pec:${ticketId}`).setLabel("Prise en charge").setEmoji("📩").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${PREFIX}:encours:${ticketId}`).setLabel("En cours").setEmoji("⚙️").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${PREFIX}:terminee:${ticketId}`).setLabel("Terminée").setEmoji("✅").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${PREFIX}:refuse:${ticketId}`).setLabel("Refuser").setEmoji("❌").setStyle(ButtonStyle.Danger),
    )];
  }
  // partenariat & recrutement partagent le même trio de boutons (accepter/attente/refuser)
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:accepte:${ticketId}`).setLabel("Accepter").setEmoji("✅").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${PREFIX}:attente:${ticketId}`).setLabel("En attente").setEmoji("⏳").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${PREFIX}:refuse:${ticketId}`).setLabel("Refuser").setEmoji("❌").setStyle(ButtonStyle.Danger),
  )];
}

const NEEDS_MODAL = new Set(["refuse"]);

async function loadAndCheck(i: ButtonInteraction | ModalSubmitInteraction, ticketId: string) {
  const ticket = await db.ticket.findUnique({ where: { id: ticketId }, include: { panel: true } });
  if (!ticket) { await i.reply({ embeds: [em.err("Ticket introuvable.")], flags: MessageFlags.Ephemeral }); return null; }
  if (ticket.status === "closed") { await i.reply({ embeds: [em.err("Ce ticket est fermé.")], flags: MessageFlags.Ephemeral }); return null; }
  const isStaff = await checkStaffForTicket(i, ticket.panel.supportRoles);
  if (!isStaff) { await i.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral }); return null; }
  const category = detectCategory(ticket.formResponses);
  if (!category) { await i.reply({ embeds: [em.err("Catégorie du ticket introuvable.")], flags: MessageFlags.Ephemeral }); return null; }
  return { ticket, category };
}

function applyStep(category: PanelCategory, action: string, numStr: string, creator: string, staffName: string, staffAva: string, note?: string) {
  if (category === "prestation") {
    const STEP_MAP: Record<string, "prise_en_charge" | "en_cours" | "terminee" | "refusee"> = {
      pec: "prise_en_charge", encours: "en_cours", terminee: "terminee", refuse: "refusee",
    };
    const step = STEP_MAP[action];
    if (!step) return null;
    const DB_STATUS: Record<string, string> = {
      prise_en_charge: "claimed", en_cours: "in_progress", terminee: "delivered", refusee: "refused",
    };
    return {
      embed: buildPrestationEmbed({ step, numStr, creator, staffName, staffAva, note }),
      dbStatus: DB_STATUS[step]!,
      label: `Demande #${numStr} — ${step}`,
    };
  }

  const K = `${category}:${action}`;
  const MAP: Record<string, { title: string; desc: string; color: number; icon: string; dbStatus: string }> = {
    "partenariat:accepte": {
      icon: "🤝", color: 0xC9CDD4, dbStatus: "accepted",
      title: `Partenariat #${numStr} — Accepté !`,
      desc: `Bonjour ${creator} ! 🎉\nNous avons le plaisir de vous annoncer que votre **partenariat est accepté** !\nBienvenue chez AdVision Studio 🎬\nUn membre de l'équipe vous contactera rapidement pour finaliser les détails.`,
    },
    "partenariat:refuse": {
      icon: "❌", color: 0xE74C3C, dbStatus: "refused",
      title: `Partenariat #${numStr} — Refusé`,
      desc: `Bonjour ${creator},\nAprès examen attentif de votre proposition, nous ne sommes malheureusement pas en mesure de donner suite à ce partenariat.\nMerci de l'intérêt que vous portez à AdVision Studio. 🙏`,
    },
    "partenariat:attente": {
      icon: "⏳", color: 0xF39C12, dbStatus: "pending",
      title: `Partenariat #${numStr} — En cours d'étude`,
      desc: `Bonjour ${creator} ! ⏳\nVotre proposition de partenariat est actuellement **à l'étude** par notre équipe.\nNous ferons de notre mieux pour vous répondre rapidement.`,
    },
    "recrutement:accepte": {
      icon: "📬", color: 0xC9CDD4, dbStatus: "accepted",
      title: `Candidature #${numStr} — Acceptée !`,
      desc: `Bonjour ${creator} ! 🎉\nFélicitations, votre candidature a été **acceptée** !\nBienvenue dans l'équipe AdVision Studio 🎬\nUn membre de l'équipe va vous contacter très prochainement pour la suite.`,
    },
    "recrutement:refuse": {
      icon: "❌", color: 0xE74C3C, dbStatus: "refused",
      title: `Candidature #${numStr} — Refusée`,
      desc: `Bonjour ${creator},\nNous avons soigneusement étudié votre candidature mais ne sommes pas en mesure d'y donner suite pour le moment.\nNe vous découragez pas, vous pouvez retenter votre chance ultérieurement ! 💪`,
    },
    "recrutement:attente": {
      icon: "⏳", color: 0xF39C12, dbStatus: "pending",
      title: `Candidature #${numStr} — En cours d'examen`,
      desc: `Bonjour ${creator} ! ⏳\nVotre candidature est actuellement **en cours d'examen** par notre équipe.\nNous vous ferons un retour dans les plus brefs délais.`,
    },
  };
  const def = MAP[K];
  if (!def) return null;
  return {
    embed: buildStatusEmbed({ color: def.color, icon: def.icon, title: def.title, desc: def.desc, staffName, staffAva, extra: note }),
    dbStatus: def.dbStatus,
    label: def.title,
  };
}

export async function handleGenericStatusButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}:`)) return false;
  const [, action, ticketId] = i.customId.split(":");

  if (action && NEEDS_MODAL.has(action)) {
    const checked = await loadAndCheck(i, ticketId!);
    if (!checked) return true;
    const modal = new ModalBuilder().setCustomId(`${PREFIX}modal:${action}:${ticketId}`).setTitle("Raison");
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("raison").setLabel("Raison").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500),
      ),
    );
    await i.showModal(modal);
    return true;
  }

  const checked = await loadAndCheck(i, ticketId!);
  if (!checked) return true;
  const { ticket, category } = checked;

  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const numStr    = String(ticket.number).padStart(4, "0");
  const creator   = `<@${ticket.creatorId}>`;
  const staffName = i.user.displayName;
  const staffAva  = i.user.displayAvatarURL({ size: 128, extension: "png", forceStatic: true });
  const ch        = (i.guild?.channels.cache.get(ticket.channelId) ?? i.channel) as TextChannel;

  const result = applyStep(category, action!, numStr, creator, staffName, staffAva);
  if (!result) { await i.editReply({ embeds: [em.err("Action inconnue.")] }); return true; }

  await ch.send({ content: creator, embeds: [result.embed] });
  await db.ticket.update({ where: { id: ticket.id }, data: { status: result.dbStatus, lastActivity: new Date(), autoCloseWarned: false } });
  sendLog(i, result.label, `${result.label} — par ${staffName}.`, COLORS.blue as number, numStr).catch(() => {});
  await i.editReply({ embeds: [em.ok("✅ Statut mis à jour.")] });
  return true;
}

export async function handleGenericStatusModal(i: ModalSubmitInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}modal:`)) return false;
  const [, action, ticketId] = i.customId.split(":");

  const checked = await loadAndCheck(i, ticketId!);
  if (!checked) return true;
  const { ticket, category } = checked;

  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const raison    = i.fields.getTextInputValue("raison");
  const numStr    = String(ticket.number).padStart(4, "0");
  const creator   = `<@${ticket.creatorId}>`;
  const staffName = i.user.displayName;
  const staffAva  = i.user.displayAvatarURL({ size: 128, extension: "png", forceStatic: true });
  const ch        = (i.guild?.channels.cache.get(ticket.channelId) ?? i.channel) as TextChannel;

  const result = applyStep(category, action!, numStr, creator, staffName, staffAva, raison);
  if (!result) { await i.editReply({ embeds: [em.err("Action inconnue.")] }); return true; }

  await ch.send({ content: creator, embeds: [result.embed] });
  await db.ticket.update({ where: { id: ticket.id }, data: { status: result.dbStatus, lastActivity: new Date(), autoCloseWarned: false } });
  sendLog(i, result.label, `${result.label} — par ${staffName}.\nRaison : ${raison}`, COLORS.red as number, numStr).catch(() => {});
  await i.editReply({ embeds: [em.ok("✅ Statut mis à jour.")] });
  return true;
}
