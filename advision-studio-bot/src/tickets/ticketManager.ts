import {
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThreadAutoArchiveDuration,
  type ColorResolvable,
  type ButtonInteraction,
  type ForumChannel,
  type Guild,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
  type ThreadChannel,
  type InteractionReplyOptions,
} from "discord.js";
import { withKeyedLock } from "../utils/keyedLock.js";
import { db, getCachedConfig } from "../services/database.js";

import { COLORS, em, parseJson, timeDiff, BOT_THUMB, isStaffMember } from "../utils/helpers.js";
import { buildTranscriptHtml } from "./ticketConstants.js";
import type { BotClient } from "../client/BotClient.js";
import { stepsOf,
  CATEGORY_BY_ID,
  isPrestationCategoryId,
  LEGACY_SERVICE_TICKET_KEYS,
  CLOSE_DELETE_DELAY_MS,
  DRAFT_TTL_MS,
  FIELD_LABELS,
  RECRUIT_TYPES,
  TKT2,
  categoryDisplay,
  type TicketCategoryId,
  type TicketModalField,
} from "./ticketConstants.js";

// ── Brouillons multi-étapes (sans collectors) ─────────────────────────────────
interface TicketDraft {
  userId:    string;
  panelId:   string;
  category:  TicketCategoryId;
  step:      number;
  data:      Record<string, string>;
  expiresAt: number;
}

const pendingDrafts = new Map<string, TicketDraft>();

function draftKey(userId: string, panelId: string): string {
  return `${userId}:${panelId}`;
}

function purgeExpiredDrafts(): void {
  const now = Date.now();
  for (const [k, d] of pendingDrafts) {
    if (d.expiresAt <= now) pendingDrafts.delete(k);
  }
}

setInterval(purgeExpiredDrafts, 60_000).unref?.();

function touchDraft(key: string, draft: TicketDraft): void {
  draft.expiresAt = Date.now() + DRAFT_TTL_MS;
  pendingDrafts.set(key, draft);
}

// ── Panel premium (select menu — style Ticket Tool) ───────────────────────────
export function buildPremiumPanelEmbed(panel: {
  embedColor: string;
  embedTitle: string;
  embedDesc: string;
  embedFooter?: string | null;
  embedImage?: string | null;
}) {
  const color = parseInt(panel.embedColor.replace("#", ""), 16);

  const embed = new EmbedBuilder()
    .setColor(isNaN(color) ? (COLORS.green as number) : color)
    .setTitle(panel.embedTitle || "🎫 Centre de projets — AdVision Studio")
    .setDescription(
      panel.embedDesc ||
      "Bienvenue chez **AdVision Studio** — *Montage vidéo et serveurs Discord.*\n\n" +
      "Que vous souhaitiez **un montage vidéo** ou **un serveur Discord**, **proposer un partenariat** ou simplement **poser une question**, notre équipe est là pour vous accompagner. Chaque projet est étudié individuellement.\n\n" +
      "👇 **Sélectionnez une catégorie dans le menu ci-dessous pour commencer.**\n" +
      "Notre équipe vous répondra dans les meilleurs délais."
    )
    .setThumbnail(BOT_THUMB)
    .setFooter({ text: panel.embedFooter ?? "AdVision Studio · Un seul ticket par demande" })
    .setTimestamp();
  if (panel.embedImage) embed.setImage(panel.embedImage);
  return embed;
}

export function buildPremiumSelectRow(panelId: string) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${TKT2}:select:${panelId}`)
    .setPlaceholder("Choisissez une catégorie de ticket…")
    .addOptions(
      ...Object.values(CATEGORY_BY_ID).filter(c => !c.hidden).map(c => ({
        label:       c.label,
        value:       c.id,
        description: c.description.slice(0, 100),
        emoji:       c.emoji,
      })),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function buildTicketControlRow(ticketId: string, claimed = false) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${TKT2}:claim:${ticketId}`)
      .setLabel(claimed ? "Suivi en cours" : "✋ Suivre ce ticket")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(claimed ? "✅" : "👀")
      .setDisabled(claimed),
    new ButtonBuilder()
      .setCustomId(`${TKT2}:close:${ticketId}`)
      .setLabel("Fermer")
      .setStyle(ButtonStyle.Danger)
      .setEmoji("🔴"),
    new ButtonBuilder()
      .setCustomId(`${TKT2}:recap:${ticketId}`)
      .setLabel("Récapitulatif")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${TKT2}:delete:${ticketId}`)
      .setLabel("Supprimer")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("🗑️"),
  );
}

// ── Modals ────────────────────────────────────────────────────────────────────
function buildStepModal(panelId: string, category: TicketCategoryId, stepIndex: number): ModalBuilder {
  const cat   = CATEGORY_BY_ID[category];
  const allSteps = stepsOf(cat);
  const step  = allSteps[stepIndex]!;
  const modal = new ModalBuilder()
    .setCustomId(`${TKT2}:modal:${panelId}:${category}:${stepIndex + 1}`)
    .setTitle(`${cat.emoji} ${cat.label} — Étape ${stepIndex + 1}/${allSteps.length}`.slice(0, 45));

  for (const f of step) {
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId(f.name)
          .setLabel(f.label.slice(0, 45))
          .setPlaceholder(f.placeholder.slice(0, 100))
          .setStyle(f.style)
          .setRequired(f.required)
          .setMaxLength(f.style === 2 ? 1000 : 200),
      ),
    );
  }
  return modal;
}

function readModalFields(interaction: ModalSubmitInteraction, fields: TicketModalField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    try {
      const v = interaction.fields.getTextInputValue(f.name).trim();
      if (v) out[f.name] = v;
    } catch { /* champ vide optionnel */ }
  }
  return out;
}

function continueButtonRow(panelId: string, category: TicketCategoryId, nextStep: number, totalSteps: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${TKT2}:continue:${panelId}:${category}`)
      .setLabel(`Continuer → Étape ${nextStep}/${totalSteps}`)
      .setStyle(ButtonStyle.Primary)
      .setEmoji("➡️"),
  );
}

/** Envoi copie embed dans salon logs (modLog ou transcript du panel) */
async function sendTicketLogEmbed(
  guild: Guild,
  opts: {
    title: string;
    color: ColorResolvable;
    ticketNum: number;
    category: string;
    creatorId: string;
    channelId: string;
    data: Record<string, string>;
    panel: { transcriptChannel?: string | null; name: string };
  },
): Promise<void> {
  const cfg = await getCachedConfig();
  const logId = opts.panel.transcriptChannel ?? cfg?.modLogChannel;
  if (!logId) return;

  const logCh = guild.channels.cache.get(logId) as TextChannel | undefined;
  const logEmbed = new EmbedBuilder()
    .setColor(opts.color)
    .setTitle(opts.title)
    .addFields(
      { name: "Numéro",    value: `#${String(opts.ticketNum).padStart(4, "0")}`, inline: true },
      { name: "Catégorie", value: opts.category, inline: true },
      { name: "Créateur",  value: `<@${opts.creatorId}>`, inline: true },
      { name: "Salon",     value: `<#${opts.channelId}>`, inline: true },
    )
    .setTimestamp();

  for (const [key, val] of Object.entries(opts.data)) {
    if (!val || key.startsWith("_")) continue;
    logEmbed.addFields({ name: FIELD_LABELS[key] ?? key, value: val.slice(0, 1024), inline: false });
  }

  await logCh?.send({ embeds: [logEmbed] }).catch(() => {});
}

// ── Post salon Forum pour les commandes ───────────────────────────────────────

// ── Helper : récupère ou crée un tag dans un salon forum ─────────────────────
async function getOrCreateForumTag(
  forumCh: ForumChannel,
  name:    string,
  emoji:   string,
): Promise<string | null> {
  try {
    const existing = forumCh.availableTags.find(t => t.name === name);
    if (existing) return existing.id;
    if (forumCh.availableTags.length >= 20) return null; // limite Discord
    const updated = await forumCh.setAvailableTags([
      ...forumCh.availableTags,
      { name, emoji: { id: null, name: emoji }, moderated: false },
    ]);
    return updated.availableTags.find(t => t.name === name)?.id ?? null;
  } catch { return null; }
}

// ── Tags forum par statut de demande (générique, réutilisable si un forum
//    de suivi est configuré sur un panel — non utilisé par défaut pour AdVision Studio) ─
const FORUM_TAG_MAP: Record<string, { name: string; emoji: string }> = {
  open:        { name: "Nouvelle",         emoji: "🆕" },
  claimed:     { name: "Prise en charge",  emoji: "✋" },
  in_progress: { name: "En cours",         emoji: "⚙️" },
  delivered:   { name: "Terminée",         emoji: "✅" },
  refused:     { name: "Refusée",          emoji: "❌" },
  closed:      { name: "Fermée",           emoji: "🔒" },
};

/** Met à jour le tag du post forum d'une demande selon son statut (si un forum de suivi est configuré) */
export async function updateForumTag(
  guild:        Guild,
  forumId:      string,
  threadId:     string,
  status:       string,
): Promise<void> {
  try {
    const forumCh = guild.channels.cache.get(forumId) as ForumChannel | undefined;
    if (!forumCh || forumCh.type !== ChannelType.GuildForum) return;

    const meta = FORUM_TAG_MAP[status];
    if (!meta) return;

    const tagId = await getOrCreateForumTag(forumCh, meta.name, meta.emoji);
    if (!tagId) return;

    const thread = await guild.channels.fetch(threadId).catch(() => null) as ThreadChannel | null;
    if (!thread?.isThread()) return;

    const knownTagNames = new Set((Object.values(FORUM_TAG_MAP) as { name: string; emoji: string }[]).map(m => m.name));
    const keepTags = thread.appliedTags.filter(id => {
      const tag = forumCh.availableTags.find(t => t.id === id);
      return tag && !knownTagNames.has(tag.name);
    });

    await thread.setAppliedTags([...keepTags, tagId]);
  } catch (err) {
    console.error("[FORUM TAG]", err);
  }
}

// ── Création ticket ───────────────────────────────────────────────────────────
/** Sérialise les créations par panneau : évite deux tickets ouverts par double clic (règle « par membre » contournée) et deux tickets de même numéro. */
export function createTicket(opts: Parameters<typeof createTicketUnlocked>[0]): ReturnType<typeof createTicketUnlocked> {
  return withKeyedLock(`ticket-create:${opts.panelId}`, () => createTicketUnlocked(opts));
}

async function createTicketUnlocked(opts: {
  guild:     Guild;
  userId:    string;
  panelId:   string;
  category:  TicketCategoryId;
  data:      Record<string, string>;
  botId:     string;
  /** ouverture par le staff pour une demande du site : la règle « tickets par membre » ne s'applique pas */
  skipDuplicateRule?: boolean;
}): Promise<{ channelId: string; ticketId: string }> {
  const panel = await db.ticketPanel.findUnique({ where: { id: opts.panelId } });
  if (!panel || !panel.isActive) throw new Error("Panel introuvable ou inactif");

  // Règle anti-doublon configurable (dashboard → Tickets) : per_user | per_category | none
  const { getSettings: getStudioSettings } = await import("../studio/settings.js");
  const studio = await getStudioSettings();
  if (studio.ticketDuplicateRule !== "none" && !opts.skipDuplicateRule) {
    const openTickets = await db.ticket.findMany({
      where: { panelId: opts.panelId, creatorId: opts.userId, status: { not: "closed" } }, select: { formResponses: true },
    });
    const sameScope = studio.ticketDuplicateRule === "per_user"
      ? openTickets
      : openTickets.filter(t => { try { return (JSON.parse(t.formResponses ?? "{}") as Record<string, string>)["_category"] === opts.category; } catch { return false; } });
    if (sameScope.length >= Math.max(1, panel.maxPerUser)) throw new Error(`MAX_TICKETS:${panel.maxPerUser}`);
  }

  const num_ = (await db.ticket.count({ where: { panelId: opts.panelId } })) + 1;
  const member = await opts.guild.members.fetch(opts.userId).catch(() => null);
  const chName = panel.nameFormat
    .replace("{number}", String(num_).padStart(4, "0"))
    .replace("{username}", (member?.user.username ?? "user")
      .slice(0, 12).toLowerCase().replace(/[^a-z0-9]/g, "-"))
    .replace("{category}", opts.category.slice(0, 8))
    .slice(0, 100);

  const supportRoles: string[] = parseJson(panel.supportRoles, []);
  const perms: { id: string; allow?: bigint[]; deny?: bigint[] }[] = [
    { id: opts.guild.id,  deny:  [PermissionFlagsBits.ViewChannel] },
    { id: opts.userId,     allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
    { id: opts.botId,      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.EmbedLinks] },
  ];
  for (const r of supportRoles) {
    perms.push({ id: r, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });
  }

  const channel = await opts.guild.channels.create({
    name:                 chName,
    type:                 ChannelType.GuildText,
    parent:               studio.ticketDestinations[opts.category] ?? panel.categoryId ?? undefined,
    permissionOverwrites: perms,
    topic:                `🎫 #${String(num_).padStart(4, "0")} · ${categoryDisplay(opts.category)} · <@${opts.userId}>`,
  }) as TextChannel;

  const formData = { ...opts.data, _category: opts.category };
  const ticket = await db.ticket.create({
    data: {
      panelId:       opts.panelId,
      channelId:     channel.id,
      creatorId:     opts.userId,
      number:        num_,
      formResponses: JSON.stringify(formData),
      status:        "open",
    },
  });

  const color = parseInt(panel.embedColor.replace("#", ""), 16);

  // Message d'ouverture adapté à la catégorie
  const openMessages: Record<string, string> = {
    pub:           `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de projet publicitaire a bien été enregistrée. Notre équipe va l'étudier : le tarif, les possibilités et les délais seront confirmés après étude de votre projet.\n\n📋 **Récapitulatif de votre demande :**`,
    montage:       `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de montage vidéo a bien été enregistrée. Notre équipe va l'étudier : le tarif, les possibilités et les délais seront confirmés après étude. Vous pouvez déjà envoyer vos vidéos ou plans dans ce salon si le lien indiqué ne suffit pas.\n\n📋 **Récapitulatif :**`,
    logo:          `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de création de logo a bien été enregistrée. Notre équipe va l'étudier : le tarif, les livrables et les délais seront confirmés après étude de votre projet.\n\n📋 **Récapitulatif :**`,
    discord:       `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de création de serveur Discord a bien été enregistrée. Notre équipe va l'étudier : le tarif, le contenu exact et les délais seront confirmés après étude de votre projet.\n\n📋 **Récapitulatif :**`,
    devis:         `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de devis a bien été reçue. Le tarif n'est pas fixé à l'avance : il est défini après étude de votre projet.\n\n📋 **Récapitulatif :**`,
    partenariat:   `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de partenariat a bien été reçue. L'équipe AdVision Studio étudiera votre dossier.\n\n📋 **Votre dossier :**`,
    question:      `Bonjour <@${opts.userId}> ! 👋\n\nVotre question a bien été transmise. Un membre de notre équipe vous répondra rapidement.\n\n📋 **Votre question :**`,
    support:       `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande de support a bien été enregistrée. Notre équipe va s'en occuper rapidement.\n\n📋 **Votre demande :**`,
    autre:         `Bonjour <@${opts.userId}> ! 👋\n\nVotre demande a bien été transmise au staff. Un membre de notre équipe vous répondra rapidement.\n\n📋 **Votre demande :**`,
  };
  const openMsg = openMessages[opts.category] ?? `Bonjour <@${opts.userId}> ! 👋\n\n${panel.openMessage.replace("{user}", `<@${opts.userId}>`)}\n\n📋 **Récapitulatif :**`;

  const openEmbed = new EmbedBuilder()
    .setColor(isNaN(color) ? (COLORS.green as number) : color)
    .setTitle(`🎫 Ticket #${String(num_).padStart(4, "0")} — ${categoryDisplay(opts.category)}`)
    .setDescription(openMsg)
    .setThumbnail(BOT_THUMB)
    .addFields(
      { name: "👤 Créateur",  value: `<@${opts.userId}>`, inline: true },
      { name: "📂 Catégorie", value: categoryDisplay(opts.category), inline: true },
      { name: "📌 Statut",    value: "🟡 En attente de prise en charge", inline: true },
    )
    .setTimestamp();

  const catDef = CATEGORY_BY_ID[opts.category];
  const renderedKeys = new Set<string>();
  for (const step of (catDef ? stepsOf(catDef) : [])) {
    for (const f of step) {
      const val = opts.data[f.name];
      renderedKeys.add(f.name);
      if (!val) continue;
      openEmbed.addFields({
        name:  FIELD_LABELS[f.name] ?? f.label,
        value: val.slice(0, 1024),
        inline: false,
      });
    }
  }
  // Filet de sécurité : affiche aussi les champs remplis hors formulaire standard
  // (ex : type de candidature choisi via un menu déroulant avant l'ouverture du modal)
  for (const [key, val] of Object.entries(opts.data)) {
    if (key.startsWith("_") || renderedKeys.has(key) || !val) continue;
    openEmbed.addFields({ name: FIELD_LABELS[key] ?? key, value: val.slice(0, 1024), inline: false });
  }

  const ping = panel.pingSupport && supportRoles.length > 0
    ? supportRoles.map(r => `<@&${r}>`).join(" ")
    : undefined;

  const welcome = await channel.send({
    content:    ping,
    embeds:     [openEmbed],
    components: [buildTicketControlRow(ticket.id)],
  });

  // Panel de suivi cliquable — présent sur toutes les catégories de ticket
  {
    const { buildGenericPanelEmbed, buildGenericPanelRows } = await import("./genericStatusPanel.js");
    const gsCategory = opts.category === "partenariat" ? "partenariat" as const : "prestation" as const;
    const numStr = String(num_).padStart(4, "0");
    const panelMsg = await channel.send({
      embeds:     [buildGenericPanelEmbed(gsCategory, numStr)],
      components: buildGenericPanelRows(gsCategory, ticket.id),
    }).catch(() => null);
    if (panelMsg) {
      await db.ticket.update({ where: { id: ticket.id }, data: { statutPanelMessageId: panelMsg.id } }).catch(() => {});
    }
  }

  await db.ticketMessage.create({
    data: {
      ticketId:  ticket.id,
      authorId:  opts.botId,
      authorTag: "Système",
      content:   `[Ouverture ticket — ${categoryDisplay(opts.category)}]`,
      isStaff:   true,
    },
  }).catch(() => {});

  await sendTicketLogEmbed(opts.guild, {
    title:     "Nouveau ticket ouvert",
    color:     COLORS.green,
    ticketNum: num_,
    category:  categoryDisplay(opts.category),
    creatorId: opts.userId,
    channelId: channel.id,
    data:      opts.data,
    panel,
  });

  void welcome;

  // ── AdVision Studio : demande client centralisée + audit + notification ─────
  // Une demande n'est considérée comme enregistrée QUE si la sauvegarde a réussi.
  try {
    const { createDemande } = await import("../studio/demandes.js");
    const { logAudit }      = await import("../studio/notify.js");
    const { notifyStudio }  = await import("../studio/notify.js");
    const numStr = String(num_).padStart(4, "0");
    await logAudit({ action: "ticket.ouvert", objetType: "ticket", objetId: ticket.id, auteur: opts.userId, details: `#${numStr} ${opts.category}` });

    if (isPrestationCategoryId(opts.category)) {
      let ref: string | null = null;
      if (opts.data["_demandeId"]) {
        // Demande déjà enregistrée par le formulaire détaillé : on relie simplement le ticket.
        const linked = await db.demande.update({ where: { id: opts.data["_demandeId"] }, data: { ticketId: ticket.id, ticketChannelId: channel.id } }).catch(() => null);
        ref = linked?.ref ?? null;
        await db.ticket.update({ where: { id: ticket.id }, data: { demandeId: opts.data["_demandeId"] } }).catch(() => {});
      } else try {
        const d = await createDemande({
          source: "ticket", type: opts.category === "devis" ? "devis" : "commande", ticketChannelId: channel.id,
          discordId: opts.userId, demandeur: opts.data["pseudo"] ?? member?.displayName ?? null,
          marque: opts.data["nom_projet"] ?? null, typePub: ({ devis: "Demande de devis", montage: "Montage vidéo", pub: "Publicité vidéo (ancienne catégorie)", logo: "Création de logo (ancienne catégorie)", discord: /^(oui|yes|o\b)/i.test(opts.data["avec_logo"] ?? "") ? "Création de serveur Discord + logo" : "Création de serveur Discord" } as Record<string, string>)[opts.category] ?? "Demande de projet",
          description: [opts.data["produit"] && `Produit/service : ${opts.data["produit"]}`, opts.data["theme"] && `Thème : ${opts.data["theme"]}`, opts.data["plateforme"] && `Diffusion : ${opts.data["plateforme"]}`, opts.data["videos_lien"] && `Vidéos / plans : ${opts.data["videos_lien"]}`, opts.data["objectif"] ?? opts.data["description"], opts.data["fonctions"] && `Fonctions : ${opts.data["fonctions"]}`, opts.data["style_logo"] && `Style logo : ${opts.data["style_logo"]}`, opts.data["avec_logo"] && `Logo/pub : ${opts.data["avec_logo"]}`].filter(Boolean).join("\n") || null,
          format: opts.data["format_duree"] ?? null, budget: opts.data["budget"] ?? null, contact: opts.data["contact"] ?? member?.user.tag ?? null,
          references: [opts.data["style"] && `Style : ${opts.data["style"]}`, opts.data["references"]].filter(Boolean).join("\n") || null, ticketId: ticket.id,
          donnees: Object.fromEntries(Object.entries(opts.data).filter(([k]) => !k.startsWith("_"))),
        }, opts.userId);
        ref = d.ref;
        await db.ticket.update({ where: { id: ticket.id }, data: { demandeId: d.id } }).catch(() => {});
      } catch (e) {
        console.error("[DEMANDE] sauvegarde échouée pour le ticket", ticket.id, e);
        await notifyStudio(opts.guild.client, "erreur", { title: "Demande non enregistrée", description: `Le ticket #${numStr} a été créé mais la demande n'a pas pu être sauvegardée dans la base. Vérifiez les logs et recréez-la depuis le panel admin du site.`, dedupeKey: ticket.id, color: COLORS.red as number });
      }
      await notifyStudio(opts.guild.client, opts.category === "devis" ? "devis" : "demande", {
        title: opts.category === "devis" ? "🧾 Nouvelle demande de devis" : `${({ montage: "✂️ Nouvelle demande de montage vidéo", pub: "🎬 Demande de pub vidéo (ancienne catégorie)", logo: "🖋️ Demande de logo (ancienne catégorie)", discord: "💬 Nouvelle demande de serveur Discord" } as Record<string, string>)[opts.category] ?? "📩 Nouvelle demande de projet"}`,
        description: `Ticket <#${channel.id}> — <@${opts.userId}>${ref ? ` · **${ref}**` : ""}`,
        fields: [{ name: "Marque", value: opts.data["nom_projet"] ?? "—" }, { name: "Produit / service", value: opts.data["produit"] ?? opts.data["theme"] ?? opts.data["plateforme"] ?? "—" }],
        dedupeKey: ticket.id,
      });
    } else {
      await notifyStudio(opts.guild.client, "ticket_ouvert", {
        title: "Ticket ouvert", description: `#${numStr} — ${categoryDisplay(opts.category)} · <#${channel.id}> · <@${opts.userId}>`, dedupeKey: ticket.id,
      });
    }
  } catch (e) { console.error("[STUDIO HOOK]", e); }

  return { channelId: channel.id, ticketId: ticket.id };
}

// ── Handlers interactions ─────────────────────────────────────────────────────
export async function handleTicket2Select(interaction: StringSelectMenuInteraction): Promise<void> {
  const panelId  = interaction.customId.replace(`${TKT2}:select:`, "");
  const category = interaction.values[0] as TicketCategoryId;
  const cat      = CATEGORY_BY_ID[category];
  if (!cat) {
    await interaction.reply({ embeds: [em.err("Catégorie invalide.")], flags: MessageFlags.Ephemeral });
    return;
  }
  // Anciennes catégories (publicité, logo) : plus proposées. Un ancien panneau déjà publié peut encore les afficher jusqu'à son actualisation.
  if (cat.hidden && LEGACY_SERVICE_TICKET_KEYS.includes(category as string)) {
    await interaction.reply({ embeds: [em.err("Cette catégorie n'est plus proposée. AdVision Studio propose désormais le montage vidéo et la création de serveurs Discord : choisissez l'une de ces catégories.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const panel = await db.ticketPanel.findUnique({ where: { id: panelId } });
  if (!panel?.isActive) {
    await interaction.reply({ embeds: [em.err("Panel de tickets indisponible.")], flags: MessageFlags.Ephemeral });
    return;
  }

  purgeExpiredDrafts();
  pendingDrafts.delete(draftKey(interaction.user.id, panelId));

  // ── Recrutement : menu déroulant staff/technique avant le formulaire ───────
  if (category === "recrutement") {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`${TKT2}:recruittype:${panelId}`)
      .setPlaceholder("Quel type de poste souhaitez-vous rejoindre ?")
      .addOptions(RECRUIT_TYPES.map(t => ({ label: t.label, value: t.value, description: t.desc, emoji: t.emoji })));

    await interaction.reply({
      embeds: [em.info("📬 Quel type de poste souhaitez-vous rejoindre ?", "Sélectionnez une option ci-dessous pour continuer.")],
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.showModal(buildStepModal(panelId, category, 0));
}

export async function handleTicket2RecruitType(interaction: StringSelectMenuInteraction): Promise<void> {
  const panelId  = interaction.customId.replace(`${TKT2}:recruittype:`, "");
  const value    = interaction.values[0]!;
  const typeInfo = RECRUIT_TYPES.find(t => t.value === value);
  if (!typeInfo) {
    await interaction.reply({ embeds: [em.err("Type de candidature invalide.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const key   = draftKey(interaction.user.id, panelId);
  const draft: TicketDraft = {
    userId:    interaction.user.id,
    panelId,
    category:  "recrutement",
    step:      -1,
    data:      { type_candidature: `${typeInfo.emoji} ${typeInfo.label}` },
    expiresAt: Date.now() + DRAFT_TTL_MS,
  };
  touchDraft(key, draft);

  await interaction.showModal(buildStepModal(panelId, "recrutement", 0));
}

export async function handleTicket2Modal(interaction: ModalSubmitInteraction, client: BotClient): Promise<void> {
  const parts = interaction.customId.replace(`${TKT2}:modal:`, "").split(":");
  const panelId  = parts[0]!;
  const category = parts[1] as TicketCategoryId;
  const stepNum  = parseInt(parts[2] ?? "1", 10);
  const cat      = CATEGORY_BY_ID[category];
  if (!cat) {
    await interaction.reply({ embeds: [em.err("Catégorie invalide.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const stepIndex = stepNum - 1;
  const stepFields = stepsOf(cat)[stepIndex];
  if (!stepFields) {
    await interaction.reply({ embeds: [em.err("Étape invalide.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const key  = draftKey(interaction.user.id, panelId);
  const data = readModalFields(interaction, stepFields);
  const draft: TicketDraft = pendingDrafts.get(key) ?? {
    userId:    interaction.user.id,
    panelId,
    category,
    step:      stepIndex,
    data:      {},
    expiresAt: Date.now() + DRAFT_TTL_MS,
  };
  Object.assign(draft.data, data);
  draft.step = stepIndex;
  touchDraft(key, draft);

  const hasMoreSteps = stepIndex + 1 < stepsOf(cat).length;
  if (hasMoreSteps) {
    const next = stepIndex + 2;
    await interaction.reply({
      embeds:     [em.ok(`✅ Étape **${stepNum}/${stepsOf(cat).length}** enregistrée.\nCliquez sur **Continuer** pour compléter votre demande.`)],
      components: [continueButtonRow(panelId, category, next, stepsOf(cat).length)],
      flags:      MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const { channelId } = await createTicket({
      guild:    interaction.guild!,
      userId:   interaction.user.id,
      panelId,
      category,
      data:     draft.data,
      botId:    client.user!.id,
    });
    pendingDrafts.delete(key);
    await interaction.editReply({ embeds: [em.ok(`✅ Votre ticket a été créé : <#${channelId}>`)] });
  } catch (e) {
    const msg = e instanceof Error && e.message.startsWith("MAX_TICKETS:")
      ? `Vous avez atteint la limite de tickets ouverts (max **${e.message.split(":")[1]}**).`
      : "Impossible de créer le ticket. Vérifiez les permissions du bot.";
    console.error("[TKT2 CREATE]", e);
    await interaction.editReply({ embeds: [em.err(msg)] });
  }
}

export async function handleTicket2Continue(interaction: ButtonInteraction): Promise<void> {
  const parts    = interaction.customId.replace(`${TKT2}:continue:`, "").split(":");
  const panelId  = parts[0]!;
  const category = parts[1] as TicketCategoryId;
  const key      = draftKey(interaction.user.id, panelId);
  const draft    = pendingDrafts.get(key);

  if (!draft || draft.category !== category) {
    await interaction.reply({
      embeds:     [em.err("Session expirée ou introuvable. Recommencez depuis le menu de catégories.")],
      flags:      MessageFlags.Ephemeral,
    });
    return;
  }

  const nextStep = draft.step + 1;
  const cat      = CATEGORY_BY_ID[category];
  if (!cat || nextStep >= stepsOf(cat).length) {
    await interaction.reply({ embeds: [em.err("Aucune étape suivante.")], flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.showModal(buildStepModal(panelId, category, nextStep));
}

export async function handleTicket2Button(
  interaction: ButtonInteraction,
  action: string,
  ticketId: string,
  client: BotClient,
): Promise<void> {
  const ticket = await db.ticket.findUnique({
    where:   { id: ticketId },
    include: { panel: true },
  });
  if (!ticket) {
    await interaction.reply({ embeds: [em.err("Ticket introuvable.")], flags: MessageFlags.Ephemeral });
    return;
  }

  // Staff = rôles du panel OU rôles staff globaux (support / modérateurs / administrateurs choisis dans /setup) OU « Gérer les salons ».
  // Avant : seuls les rôles du panel comptaient, donc un membre du support configuré globalement voyait « Réservé au staff » sur ses propres tickets.
  const isStaff = await isStaffMember(interaction.member as import("discord.js").GuildMember | null, interaction.memberPermissions, ticket.panel.supportRoles);
  const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ?? false;

  // Récapitulatif : réservé au demandeur et au staff de CE ticket (un client ne voit jamais le ticket d'un autre)
  if (action === "recap") {
    if (!isStaff && !isAdmin && interaction.user.id !== ticket.creatorId) {
      await interaction.reply({ embeds: [em.err("Accès refusé.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const data = parseJson<Record<string, string>>(ticket.formResponses ?? "{}", {});
    const e = new EmbedBuilder().setColor(COLORS.green).setTitle(`Récapitulatif — ticket #${String(ticket.number).padStart(4, "0")}`)
      .setDescription(`Catégorie : **${categoryDisplay((data["_category"] ?? "autre") as TicketCategoryId)}**\nStatut : **${ticket.status === "closed" ? "Fermé" : "Ouvert"}**${ticket.claimerId ? `\nPris en charge par <@${ticket.claimerId}>` : ""}`);
    for (const [k, v] of Object.entries(data)) if (!k.startsWith("_") && v) e.addFields({ name: FIELD_LABELS[k] ?? k, value: String(v).slice(0, 1024), inline: false });
    if (ticket.demandeId) {
      const dem = await db.demande.findUnique({ where: { id: ticket.demandeId }, select: { ref: true } }).catch(() => null);
      if (dem) e.addFields({ name: "Demande reliée", value: dem.ref, inline: true });
    }
    await interaction.reply({ embeds: [e.setFooter({ text: "AdVision Studio" })], flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === "claim") {
    if (!isStaff && !isAdmin) {
      await interaction.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }

    // Multi-staff : le claim est INFORMATIF uniquement — aucun blocage des autres staffs
    // Sauvegarder le staff principal si pas encore défini, sinon juste notifier
    const isFirstClaim = !ticket.claimerId;
    if (isFirstClaim) {
      await db.ticket.update({
        where: { id: ticketId },
        data:  { claimerId: interaction.user.id, claimedAt: new Date() },
      });
    }

    // Mettre à jour l'embed d'ouverture pour afficher le staff principal
    const ch = interaction.guild?.channels.cache.get(ticket.channelId) as TextChannel | undefined;
    if (ch && isFirstClaim) {
      const msgs    = await ch.messages.fetch({ limit: 10 }).catch(() => null);
      const welcome = msgs?.find(m => m.author.id === client.user?.id && m.embeds.length > 0);
      if (welcome?.embeds[0]) {
        const base   = EmbedBuilder.from(welcome.embeds[0]);
        const fields = base.data.fields ?? [];
        const idx    = fields.findIndex(f => f.name === "📌 Statut" || f.name === "🛡️ Staff");
        if (idx >= 0) fields[idx] = { name: "🛡️ Staff principal", value: `<@${interaction.user.id}>`, inline: true };
        else          fields.push({ name: "🛡️ Staff principal",   value: `<@${interaction.user.id}>`, inline: true });
        base.setFields(fields);
        await welcome.edit({ embeds: [base] }).catch(() => {});
      }
    }

    // Message informatif visible par tous — les autres staffs peuvent toujours répondre
    await interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.green)
        .setDescription(
          `✋ ${interaction.user} s'occupe de ce ticket.
` +
          (isFirstClaim ? "" : `> Staff principal : <@${ticket.claimerId}>
`) +
          "> Les autres membres du staff peuvent également intervenir."
        )],
    });
    return;
  }

  if (action === "close") {
    if (!isStaff && !isAdmin && ticket.creatorId !== interaction.user.id) {
      await interaction.reply({ embeds: [em.err("Permission insuffisante.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const modal = new ModalBuilder()
      .setCustomId(`${TKT2}:close_modal:${ticketId}`)
      .setTitle("Fermer le ticket")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("raison")
            .setLabel("Raison de fermeture")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(500)
            .setPlaceholder("Problème résolu, commande traitée…"),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  // ── RÉOUVRIR ────────────────────────────────────────────────────────────
  if (action === "reopen") {
    if (!isStaff && !isAdmin) {
      await interaction.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const tReo = await db.ticket.findUnique({ where: { id: ticketId }, include: { panel: true } });
    if (!tReo) return;

    await db.ticket.update({ where: { id: ticketId }, data: { status: "open", closedAt: null, closedReason: null } });
    void import("../studio/notify.js").then(m => m.logAudit({ action: "ticket.reouvert", objetType: "ticket", objetId: ticketId, auteur: interaction.user.id }));

    const chReo = interaction.guild?.channels.cache.get(tReo.channelId) as TextChannel | undefined;
    if (chReo) {
      const newName = (tReo.panel.nameFormat ?? "ticket-{number}")
        .replace("{number}",   String(tReo.number).padStart(4, "0"))
        .replace("{username}", "client").slice(0, 100);
      await chReo.setName(newName).catch(() => {});
      await chReo.permissionOverwrites.edit(tReo.creatorId, { SendMessages: true, ViewChannel: true }).catch(() => {});
      await chReo.send({
        embeds: [new EmbedBuilder().setColor(COLORS.green)
          .setTitle("🔓 Ticket réouvert")
          .setDescription(`<@${interaction.user.id}> a réouvert ce ticket.`)
          .setTimestamp()],
        components: [buildTicketControlRow(ticketId, false)],
      }).catch(() => {});
    }
    await interaction.update({ components: [] }).catch(() =>
      interaction.reply({ embeds: [em.ok("Ticket réouvert.")], flags: MessageFlags.Ephemeral }).catch(() => {})
    );
    return;
  }

  // ── TRANSCRIPT SEUL ──────────────────────────────────────────────────────
  if (action === "transcript") {
    if (!isStaff && !isAdmin) {
      await interaction.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const tTr = await db.ticket.findUnique({
      where:   { id: ticketId },
      include: { panel: true, messages: { orderBy: { createdAt: "asc" } } },
    });
    if (!tTr) return;
    const html   = buildTranscriptHtml(tTr as Parameters<typeof buildTranscriptHtml>[0]);
    const buf    = Buffer.from(html, "utf-8");
    const numStr = String(tTr.number).padStart(4, "0");
    await interaction.reply({
      embeds: [new EmbedBuilder().setColor(COLORS.blue)
        .setTitle(`📄 Transcript — Ticket #${numStr}`)
        .addFields(
          { name: "Messages", value: String(tTr.messages.length), inline: true },
          { name: "Durée",    value: timeDiff(tTr.openedAt, tTr.closedAt ?? new Date()), inline: true },
        ).setTimestamp()],
      files:     [{ attachment: buf, name: `ticket-${numStr}.html` }],
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
    return;
  }

  // ── SUPPRIMER ────────────────────────────────────────────────────────────
  if (action === "delete") {
    if (!isStaff && !isAdmin) {
      await interaction.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }
    // Suppression IRRÉVERSIBLE du salon : confirmation explicite (un clic accidentel ne détruit plus rien)
    await interaction.reply({
      embeds: [em.warn("Supprimer ce ticket ? Le salon sera **définitivement supprimé** (l'historique reste en base).")],
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`${TKT2}:delete_ok:${ticketId}`).setLabel("Oui, supprimer").setStyle(ButtonStyle.Danger))],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "delete_ok") {
    if (!isStaff && !isAdmin) {
      await interaction.reply({ embeds: [em.err("Réservé au staff.")], flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferUpdate();
    await deleteTicket({ ticketId, guild: interaction.guild!, deleterId: interaction.user.id });
    await interaction.editReply({ embeds: [em.ok("Ticket supprimé.")], components: [] }).catch(() => {});
  }
}

export async function handleTicket2CloseModal(interaction: ModalSubmitInteraction): Promise<void> {
  const ticketId = interaction.customId.replace(`${TKT2}:close_modal:`, "");
  const reason   = interaction.fields.getTextInputValue("raison").trim();
  // Défense en profondeur : le bouton vérifie déjà les droits, on revérifie à l'envoi du formulaire (et on évite une double fermeture)
  const t = await db.ticket.findUnique({ where: { id: ticketId }, include: { panel: true } });
  if (!t) { await interaction.reply({ embeds: [em.err("Ticket introuvable.")], flags: MessageFlags.Ephemeral }); return; }
  const allowed = t.creatorId === interaction.user.id || interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ||
    await isStaffMember(interaction.member as import("discord.js").GuildMember | null, interaction.memberPermissions, t.panel.supportRoles);
  if (!allowed) { await interaction.reply({ embeds: [em.err("Permission insuffisante.")], flags: MessageFlags.Ephemeral }); return; }
  if (t.status === "closed") { await interaction.reply({ embeds: [em.warn("Ce ticket est déjà fermé.")], flags: MessageFlags.Ephemeral }); return; }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await closeTicketPremium({ ticketId, reason, guild: interaction.guild!, closerId: interaction.user.id });
    await interaction.editReply({ embeds: [em.ok("Ticket fermé. Transcript envoyé.")] });
  } catch (e) {
    console.error("[TKT2 CLOSE]", e);
    await interaction.editReply({ embeds: [em.err("Erreur lors de la fermeture.")] });
  }
}

export async function closeTicketPremium(opts: {
  ticketId: string;
  reason:   string;
  guild:    Guild;
  closerId: string;
}): Promise<void> {
  const ticket = await db.ticket.findUnique({
    where:   { id: opts.ticketId },
    include: { panel: true, messages: { orderBy: { createdAt: "asc" } } },
  });
  if (!ticket) return;

  await db.ticket.update({
    where: { id: opts.ticketId },
    data:  { status: "closed", closedAt: new Date(), closedReason: opts.reason },
  });
  void (async () => {
    const { logAudit }     = await import("../studio/notify.js");
    const { notifyStudio } = await import("../studio/notify.js");
    await logAudit({ action: "ticket.ferme", objetType: "ticket", objetId: opts.ticketId, auteur: opts.closerId, details: opts.reason.slice(0, 200) });
    await notifyStudio(opts.guild.client, "ticket_ferme", {
      title: "Ticket fermé", description: `#${String(ticket.number).padStart(4, "0")} fermé par <@${opts.closerId}>`,
      fields: [{ name: "Raison", value: opts.reason.slice(0, 300), inline: false }], dedupeKey: opts.ticketId,
    });
  })().catch(e => console.error("[STUDIO HOOK close]", e));

  const logChannelId = ticket.panel.transcriptChannel;
  if (logChannelId) {
    const html  = buildTranscriptHtml(ticket as Parameters<typeof buildTranscriptHtml>[0]);
    const buf   = Buffer.from(html, "utf-8");
    const logCh = opts.guild.channels.cache.get(logChannelId) as TextChannel | undefined;
    const cat   = (() => {
      try {
        const r = JSON.parse(ticket.formResponses ?? "{}") as { _category?: string };
        return r._category ? categoryDisplay(r._category as TicketCategoryId) : ticket.panel.name;
      } catch { return ticket.panel.name; }
    })();

    await logCh?.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.green)
        .setTitle(`📄 Transcript — Ticket #${String(ticket.number).padStart(4, "0")}`)
        .addFields(
          { name: "Catégorie",  value: cat, inline: true },
          { name: "Créateur",   value: `<@${ticket.creatorId}>`, inline: true },
          { name: "Fermé par",  value: `<@${opts.closerId}>`, inline: true },
          { name: "Raison",     value: opts.reason, inline: false },
          { name: "Messages",   value: String(ticket.messages.length), inline: true },
          { name: "Durée",      value: timeDiff(ticket.openedAt, new Date()), inline: true },
        )
        .setTimestamp()],
      files: [{ attachment: buf, name: `ticket-${String(ticket.number).padStart(4, "0")}.html` }],
    }).catch(() => {});
  }

  const ch = opts.guild.channels.cache.get(ticket.channelId) as TextChannel | undefined;
  if (ch) {
    // Renommer le salon closed-xxxx
    await ch.setName(
      `closed-${String(ticket.number).padStart(4, "0")}`,
      "Ticket fermé"
    ).catch(() => {});

    // Bloquer l'écriture du créateur (staff garde accès)
    await ch.permissionOverwrites.edit(ticket.creatorId, {
      SendMessages: false,
    }).catch(() => {});

    const cat = (() => {
      try {
        const r = JSON.parse(ticket.formResponses ?? "{}") as { _category?: string };
        return r._category ? categoryDisplay(r._category as TicketCategoryId) : ticket.panel.name;
      } catch { return ticket.panel.name; }
    })();

    // Embed de fermeture premium avec boutons
    const closeEmbed = new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle("🔒 Ticket fermé")
      .setDescription(
        `**Fermé par :** <@${opts.closerId}>\n` +
        `**Raison :** ${opts.reason}\n` +
        `**Catégorie :** ${cat}`
      )
      .addFields(
        { name: "📅 Ouvert le",  value: `<t:${Math.floor(ticket.openedAt.getTime() / 1000)}:F>`, inline: true },
        { name: "⏱️ Durée",     value: timeDiff(ticket.openedAt, new Date()),                   inline: true },
        { name: "💬 Messages",  value: String(ticket.messages?.length ?? 0),                   inline: true },
      )
      .setFooter({ text: "AdVision Studio • Tickets" })
      .setTimestamp();

    const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${TKT2}:reopen:${ticket.id}`)
        .setLabel("Réouvrir")
        .setStyle(ButtonStyle.Success)
        .setEmoji("🔓"),
      new ButtonBuilder()
        .setCustomId(`${TKT2}:transcript:${ticket.id}`)
        .setLabel("Transcript")
        .setStyle(ButtonStyle.Primary)
        .setEmoji("📄"),
      new ButtonBuilder()
        .setCustomId(`${TKT2}:delete:${ticket.id}`)
        .setLabel("Supprimer")
        .setStyle(ButtonStyle.Danger)
        .setEmoji("🗑️"),
    );

    await ch.send({ embeds: [closeEmbed], components: [closeRow] }).catch(() => {});
  }
}

export async function deleteTicket(opts: {
  ticketId:  string;
  guild:     Guild;
  deleterId: string;
}): Promise<void> {
  const ticket = await db.ticket.findUnique({ where: { id: opts.ticketId }, include: { panel: true } });
  if (!ticket) return;

  await db.ticket.update({
    where: { id: opts.ticketId },
    data:  {
      status:       "closed",
      closedAt:     new Date(),
      closedReason: `Supprimé par <@${opts.deleterId}>`,
    },
  });

  const cfg = await getCachedConfig();
  if (cfg?.modLogChannel) {
    const logCh = opts.guild.channels.cache.get(cfg.modLogChannel) as TextChannel | undefined;
    await logCh?.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.orange)
        .setTitle("🗑️ Ticket supprimé")
        .addFields(
          { name: "Numéro",   value: `#${String(ticket.number).padStart(4, "0")}`, inline: true },
          { name: "Créateur", value: `<@${ticket.creatorId}>`, inline: true },
          { name: "Par",      value: `<@${opts.deleterId}>`, inline: true },
        )
        .setTimestamp()],
    }).catch(() => {});
  }

  const ch = opts.guild.channels.cache.get(ticket.channelId) as TextChannel | undefined;
  await ch?.delete("Ticket supprimé").catch(() => {});
}

/** Routeur principal customId tkt2:* */
export async function routeTicket2Interaction(
  interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
  client: BotClient,
): Promise<boolean> {
  const id = interaction.customId;
  if (!id.startsWith(`${TKT2}:`)) return false;

  if (interaction.isStringSelectMenu() && id.startsWith(`${TKT2}:select:`)) {
    await handleTicket2Select(interaction);
    return true;
  }


  if (interaction.isStringSelectMenu() && id.startsWith(`${TKT2}:recruittype:`)) {
    await handleTicket2RecruitType(interaction);
    return true;
  }

  if (interaction.isModalSubmit()) {
    if (id.startsWith(`${TKT2}:modal:`)) {
      await handleTicket2Modal(interaction, client);
      return true;
    }
    if (id.startsWith(`${TKT2}:close_modal:`)) {
      await handleTicket2CloseModal(interaction);
      return true;
    }
  }

  if (interaction.isButton()) {
    if (id.startsWith(`${TKT2}:continue:`)) {
      await handleTicket2Continue(interaction);
      return true;
    }
    const [, action, ticketId] = id.split(":");
    if (action && ticketId && ["claim", "close", "delete", "delete_ok", "reopen", "transcript", "recap"].includes(action)) {
      await handleTicket2Button(interaction, action, ticketId, client);
      return true;
    }
  }

  return false;
}
