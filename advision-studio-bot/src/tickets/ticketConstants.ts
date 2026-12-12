import { db, getCachedConfig } from "../services/database.js";
import { parseJson, escHtml, timeDiff, COLORS, num, BOT_THUMB } from "../utils/helpers.js";
import type { FormField } from "../client/BotClient.js";

// ═════ fusionné depuis src/utils/ticketUtils.ts (limite de 100 fichiers GitHub) ═════
import {
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Guild,
  type GuildTextBasedChannel,
  type TextChannel,
} from "discord.js";




// ── Créer un ticket ───────────────────────────────────────────────────────────
export async function createTicket(opts: {
  guild:         Guild;
  creatorId:     string;
  panelId:       string;
  formResponses: Record<string, string> | null;
  botId:         string;
}): Promise<{ channelId: string; ticketId: string }> {
  const panel = await db.ticketPanel.findUnique({ where: { id: opts.panelId } });
  if (!panel) throw new Error("Panel introuvable");

  const num_ = (await db.ticket.count({ where: { panelId: opts.panelId } })) + 1;

  // Nom du salon
  const member = await opts.guild.members.fetch(opts.creatorId).catch(() => null);
  const chName = panel.nameFormat
    .replace("{number}",   String(num_).padStart(4, "0"))
    .replace("{username}", (member?.user.username ?? "user")
      .slice(0, 15).toLowerCase().replace(/[^a-z0-9]/g, "-"))
    .slice(0, 100);

  // Permissions
  const supportRoles: string[] = parseJson(panel.supportRoles, []);
  const perms: {
    id: string;
    allow?: bigint[];
    deny?: bigint[];
  }[] = [
    { id: opts.guild.id,  deny:  [PermissionFlagsBits.ViewChannel] },
    { id: opts.creatorId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
    { id: opts.botId,     allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.EmbedLinks] },
  ];
  for (const r of supportRoles) {
    perms.push({ id: r, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });
  }

  const channel = await opts.guild.channels.create({
    name:                 chName,
    type:                 ChannelType.GuildText,
    parent:               panel.categoryId ?? undefined,
    permissionOverwrites: perms,
    topic:                `🎫 Ticket #${String(num_).padStart(4, "0")} · <@${opts.creatorId}>`,
  }) as TextChannel;

  const ticket = await db.ticket.create({
    data: {
      panelId:       opts.panelId,
      channelId:     channel.id,
      creatorId:     opts.creatorId,
      number:        num_,
      formResponses: opts.formResponses ? JSON.stringify(opts.formResponses) : null,
    },
  });

  // Embed d'ouverture
  const color = parseInt(panel.embedColor.replace("#", ""), 16);
  const numStr_ = String(num_).padStart(4, "0");
  const openEmbed = new EmbedBuilder()
    .setColor(isNaN(color) ? COLORS.green as number : color)
    .setTitle(`🎫 Ticket #${numStr_}`)
    .setThumbnail(BOT_THUMB)
    .setDescription(
      `Bonjour <@${opts.creatorId}> ! 👋\n\n` +
      (panel.openMessage || "Votre demande a bien été reçue. Un membre de notre équipe vous répondra dans les meilleurs délais. 🌿").replace("{user}", `<@${opts.creatorId}>`)
    )
    .addFields(
      { name: "📌 Catégorie", value: panel.name,             inline: true },
      { name: "👤 Créateur",  value: `<@${opts.creatorId}>`, inline: true },
      { name: "🎫 Numéro",    value: `#${numStr_}`,           inline: true },
    )
    .setFooter({ text: "AdVision Studio • Support" })
    .setTimestamp();

  // Réponses formulaire dans l'embed
  if (opts.formResponses) {
    const fields: FormField[] = parseJson(panel.formFields, []);
    for (const f of fields) {
      const v = opts.formResponses[f.id];
      if (v) openEmbed.addFields({ name: f.label, value: v.slice(0, 1024), inline: false });
    }
  }

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tkt:close:${ticket.id}`)
      .setLabel("Fermer")
      .setStyle(ButtonStyle.Danger)
      .setEmoji("🔒"),
    new ButtonBuilder()
      .setCustomId(`tkt:claim:${ticket.id}`)
      .setLabel("Prendre en charge")
      .setStyle(ButtonStyle.Success)
      .setEmoji("✋"),
    new ButtonBuilder()
      .setCustomId(`tkt:priority:${ticket.id}`)
      .setLabel("Priorité")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("🎯"),
  );

  const ping =
    panel.pingSupport && supportRoles.length > 0
      ? supportRoles.map(r => `<@&${r}>`).join(" ")
      : undefined;

  await channel.send({ content: ping, embeds: [openEmbed], components: [actionRow] });

  // Log dans le canal de mod
  const cfg = await getCachedConfig();
  if (cfg?.modLogChannel) {
    const logCh = opts.guild.channels.cache.get(cfg.modLogChannel) as TextChannel | undefined;
    await logCh?.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.green)
        .setTitle("🎫 Nouveau ticket ouvert")
        .addFields(
          { name: "Panel",    value: panel.name,                         inline: true },
          { name: "Créateur", value: `<@${opts.creatorId}>`,             inline: true },
          { name: "Salon",    value: `<#${channel.id}>`,                 inline: true },
          { name: "Numéro",   value: `#${String(num_).padStart(4,"0")}`, inline: true },
        )
        .setTimestamp()],
    }).catch(() => {});
  }

  return { channelId: channel.id, ticketId: ticket.id };
}

// ── Fermer un ticket ──────────────────────────────────────────────────────────
export async function closeTicket(opts: {
  ticketId: string;
  reason:   string;
  guild:    Guild;
  closerId: string;
}): Promise<void> {
  // Filet de sécurité : quelle que soit la source (option slash, modal, texte fixe),
  // on tronque avant que ça atteigne un embed Discord (limite description : 4096).
  const reason = opts.reason.slice(0, 500);

  const ticket = await db.ticket.findUnique({
    where:   { id: opts.ticketId },
    include: { panel: true, messages: { orderBy: { createdAt: "asc" } } },
  });
  if (!ticket) return;

  await db.ticket.update({
    where: { id: opts.ticketId },
    data:  { status: "closed", closedAt: new Date(), closedReason: reason },
  });

  // Générer transcript HTML
  if (ticket.panel.transcriptChannel) {
    const html  = buildTranscriptHtml({
      number:       ticket.number,
      openedAt:     ticket.openedAt,
      closedAt:     ticket.closedAt,
      closedReason: ticket.closedReason,
      creatorId:    ticket.creatorId,
      claimerId:    ticket.claimerId,
      priority:     ticket.priority,
      panel:        { name: ticket.panel.name },
      messages:     ticket.messages.map(m => ({
        createdAt:  m.createdAt,
        isStaff:    m.isStaff,
        authorTag:  m.authorTag,
        content:    m.content,
      })),
    });
    const buf   = Buffer.from(html, "utf-8");
    const logCh = opts.guild.channels.cache.get(ticket.panel.transcriptChannel) as TextChannel | undefined;

    await logCh?.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.green)
        .setTitle(`📄 Transcript — Ticket #${String(ticket.number).padStart(4, "0")}`)
        .addFields(
          { name: "Panel",      value: ticket.panel.name,                         inline: true },
          { name: "Créateur",   value: `<@${ticket.creatorId}>`,                  inline: true },
          { name: "Fermé par",  value: `<@${opts.closerId}>`,                     inline: true },
          { name: "Raison",     value: opts.reason || "Aucune raison fournie",    inline: false },
          { name: "Messages",   value: String(ticket.messages.length),            inline: true },
          { name: "Durée",      value: timeDiff(ticket.openedAt, new Date()),     inline: true },
        )
        .setTimestamp()],
      files: [{ attachment: buf, name: `ticket-${String(ticket.number).padStart(4,"0")}.html` }],
    }).catch(() => {});
  }

  // Avertir dans le salon puis supprimer après 8s
  const ch = opts.guild.channels.cache.get(ticket.channelId) as TextChannel | undefined;
  if (ch) {
    await ch.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.red)
        .setTitle("🔒 Ticket fermé")
        .setDescription(`**Raison :** ${opts.reason || "Aucune raison fournie"}\n\nCe salon sera supprimé dans **8 secondes**.`)
        .setTimestamp()],
    }).catch(() => {});
    setTimeout(() => ch.delete("Ticket fermé").catch(() => {}), 8_000);
  }
}

// ── Transcript HTML ───────────────────────────────────────────────────────────
export function buildTranscriptHtml(ticket: {
  number:       number;
  openedAt:     Date;
  closedAt:     Date | null;
  closedReason: string | null;
  creatorId:    string;
  claimerId:    string | null;
  priority:     string;
  panel:        { name: string };
  messages:     { createdAt: Date; isStaff: boolean; authorTag: string; content: string }[];
}): string {
  const rows = ticket.messages.map(m => `
    <tr class="${m.isStaff ? "staff" : "user"}">
      <td class="time">${new Date(m.createdAt).toLocaleString("fr-FR")}</td>
      <td class="role">${m.isStaff ? "🛡️ Staff" : "👤 Membre"}</td>
      <td class="author"><b>${escHtml(m.authorTag)}</b></td>
      <td class="content">${escHtml(m.content).replace(/\n/g, "<br>")}</td>
    </tr>`).join("");

  const numStr = String(ticket.number).padStart(4, "0");

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Ticket #${numStr} — AdVision Studio</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body   { font-family: "Segoe UI", system-ui, sans-serif; background: #0F0F11; color: #e0e0e0; min-height: 100vh; }
    .header{ background: linear-gradient(135deg, #C9CDD4 0%, #0A0A0B 100%); padding: 28px 36px; }
    .header h1 { font-size: 22px; font-weight: 700; color: #fff; margin-bottom: 10px; }
    .meta  { display: flex; flex-wrap: wrap; gap: 16px; }
    .meta-item { background: rgba(0,0,0,.2); border-radius: 8px; padding: 6px 14px; font-size: 13px; }
    .meta-item b { color: #E8E8EC; }
    .body  { padding: 28px 36px; }
    .stats { display: flex; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
    .stat  { background: #1A1A1D; border-radius: 10px; padding: 12px 20px; flex: 1; min-width: 120px; }
    .stat .val { font-size: 22px; font-weight: 700; color: #C9CDD4; }
    .stat .lbl { font-size: 11px; color: #8A8D94; text-transform: uppercase; margin-top: 2px; }
    table  { width: 100%; border-collapse: collapse; background: #151517; border-radius: 12px; overflow: hidden; }
    thead th { background: #C9CDD4; color: #fff; padding: 12px 16px; text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .5px; }
    td     { padding: 10px 16px; border-bottom: 1px solid #2A2A2E; font-size: 13px; vertical-align: top; }
    tr.staff { background: #1B1B1F; }
    tr.user  { background: #111113; }
    tr:hover td { opacity: .85; }
    td.time  { color: #6b7280; font-size: 11px; white-space: nowrap; }
    td.role  { white-space: nowrap; }
    td.author{ font-weight: 600; color: #C9CDD4; white-space: nowrap; }
    td.content { word-break: break-word; line-height: 1.5; }
    .empty { text-align: center; padding: 40px; color: #4b5563; }
    .footer { text-align: center; padding: 20px; color: #4b5563; font-size: 12px; }
  </style>
</head>
<body>
  <div class="header">
    <h1>🎫 Transcript — Ticket #${numStr}</h1>
    <div class="meta">
      <div class="meta-item"><b>Panel :</b> ${escHtml(ticket.panel.name)}</div>
      <div class="meta-item"><b>Créateur :</b> ${ticket.creatorId}</div>
      ${ticket.claimerId ? `<div class="meta-item"><b>Staff :</b> ${ticket.claimerId}</div>` : ""}
      <div class="meta-item"><b>Priorité :</b> ${ticket.priority}</div>
      <div class="meta-item"><b>Ouvert :</b> ${new Date(ticket.openedAt).toLocaleString("fr-FR")}</div>
      <div class="meta-item"><b>Fermé :</b> ${ticket.closedAt ? new Date(ticket.closedAt).toLocaleString("fr-FR") : "—"}</div>
      ${ticket.closedReason ? `<div class="meta-item"><b>Raison :</b> ${escHtml(ticket.closedReason)}</div>` : ""}
    </div>
  </div>
  <div class="body">
    <div class="stats">
      <div class="stat"><div class="val">${ticket.messages.length}</div><div class="lbl">Messages</div></div>
      <div class="stat"><div class="val">${ticket.messages.filter(m => m.isStaff).length}</div><div class="lbl">Staff</div></div>
      <div class="stat"><div class="val">${ticket.messages.filter(m => !m.isStaff).length}</div><div class="lbl">Membres</div></div>
      <div class="stat"><div class="val">${timeDiff(ticket.openedAt, ticket.closedAt ?? new Date())}</div><div class="lbl">Durée</div></div>
    </div>
    <table>
      <thead><tr><th>Heure</th><th>Rôle</th><th>Auteur</th><th>Message</th></tr></thead>
      <tbody>
        ${rows || `<tr><td colspan="4" class="empty">Aucun message enregistré</td></tr>`}
      </tbody>
    </table>
  </div>
  <div class="footer">AdVision Studio • Ticket #${numStr}</div>
</body>
</html>`;
}
// ═════ fin de la fusion ═════

import { TextInputStyle } from "discord.js";


export const TKT2 = "tkt2";

/** Identifiant de catégorie de ticket. Les catégories d'origine sont définies ci-dessous ; les autres viennent de la base (TicketCategorie, PHASE 5) : une catégorie par service créé dans l'administration. */
export type TicketCategoryId = string;

export interface TicketModalField {
  name:        string;
  label:       string;
  placeholder: string;
  required:    boolean;
  style:       TextInputStyle;
}

export interface TicketCategoryDef {
  id:          TicketCategoryId;
  label:       string;
  emoji:       string;
  description: string;
  steps:       TicketModalField[][];
  /** Catégorie interne, jamais affichée dans le menu principal de tickets
   *  (accessible uniquement via redirection depuis une autre catégorie). */
  hidden?:     boolean;
}

/** Libellés affichés dans les embeds ticket */
export const FIELD_LABELS: Record<string, string> = {
  // Projets (montage, Discord) / support / question — « pub » et « logo » : anciennes catégories, historique seulement
  pseudo:           "Pseudo / Nom",
  type_projet:      "Type de projet",
  nom_projet:       "Marque / entreprise",
  produit:          "Produit ou sujet du projet",
  objectif:         "Objectif de la vidéo",
  style:            "Style publicitaire souhaité",
  format_duree:     "Durée · résolution · format souhaités",
  references:       "Références visuelles",
  budget:           "Budget envisagé",
  contact:          "Moyen de contact souhaité",
  description:      "Description du besoin",
  delai:            "Délai souhaité",
  infos_sup:        "Informations supplémentaires",
  prestation:       "Prestation sélectionnée",
  lien:             "Site / réseaux sociaux",
  public:           "Public visé",
  ambiance:         "Ambiance et références",
  plateforme:       "Plateforme de diffusion",
  textes:           "Textes / slogans à intégrer",
  ressources:       "Logo / ressources",
  echeance:         "Échéance souhaitée",
  infos:            "Informations complémentaires",
  reference_projet: "Référence du projet concerné",
  numero_commande:  "Commande / projet concerné",
  // Montage vidéo
  videos_lien:      "Lien vers vos vidéos / plans",
  // Création de serveur Discord
  formule:          "Formule",
  avec_logo:        "Logo en plus de la pub ?",
  style_logo:       "Style & couleurs souhaités",
  theme:            "Thème du serveur",
  fonctions:        "Bots / tickets / fonctions souhaités",
  // Partenariat
  nom_structure:    "Nom de la structure",
  nb_membres:       "Nombre de membres",
  activite:         "Activité principale",
  liens:            "Liens",
  offre:            "Offre proposée",
  pourquoi:         "Pourquoi ce partenariat ?",
  // Recrutement
  age:              "Âge",
  experience:       "Expérience & compétences",
  motivations:      "Motivations",
  disponibilites:   "Disponibilités",
  pourquoi_vous:    "Pourquoi vous choisir ?",
  portfolio_liens:  "Portfolio / réalisations",
  type_candidature: "Type de candidature",
  // Question / Support / Autre
  sujet:            "Sujet",
  capture_lien:     "Capture / lien",
};

export const TICKET_CATEGORIES: TicketCategoryDef[] = [
  {
    id:          "pub",
    hidden:      true,   // ancienne catégorie : plus proposée, conservée pour l'affichage des anciens tickets
    label:       "Publicité vidéo (ancienne catégorie)",
    emoji:       "🎬",
    description: "Ancienne catégorie : plus proposée aux nouveaux clients",
    steps: [
      [
        { name: "pseudo",     label: "Pseudo / Nom",                  placeholder: "Comment vous appeler ?",                                                       required: true, style: TextInputStyle.Short     },
        { name: "nom_projet", label: "Marque / entreprise",           placeholder: "Nom de votre marque, entreprise ou projet",                                    required: true, style: TextInputStyle.Short     },
        { name: "produit",    label: "Produit ou service à promouvoir", placeholder: "Ce que la publicité doit mettre en valeur",                                  required: true, style: TextInputStyle.Short     },
        { name: "objectif",   label: "Objectif de la vidéo",          placeholder: "Ex : lancer un produit, faire connaître la marque, promouvoir une offre…",     required: true, style: TextInputStyle.Paragraph },
      ],
      [
        { name: "style",        label: "Style publicitaire souhaité",   placeholder: "Ex : premium, minimaliste, dynamique, cinématographique…",   required: false, style: TextInputStyle.Short     },
        { name: "format_duree", label: "Durée, résolution et format souhaités", placeholder: "Ex : 20 s · 720p · 16:9 (préférences, à confirmer)",    required: false, style: TextInputStyle.Short     },
        { name: "references",   label: "Références visuelles",          placeholder: "Liens de vidéos ou visuels qui vous inspirent (optionnel)",  required: false, style: TextInputStyle.Paragraph },
        { name: "budget",       label: "Budget envisagé (optionnel)",   placeholder: "À indiquer seulement si vous souhaitez le communiquer",      required: false, style: TextInputStyle.Short     },
        { name: "avec_logo",    label: "Logo en plus de la pub ? (optionnel)", placeholder: "Ex : oui, j'ai besoin d'un logo / non, j'en ai déjà un", required: false, style: TextInputStyle.Short },
      ],
    ],
  },
  {
    id:          "montage",
    label:       "Montage vidéo",
    emoji:       "✂️",
    description: "Faire monter vos vidéos : montage, effets, étalonnage, sound design, formats réseaux sociaux — chaque projet est étudié individuellement",
    steps: [
      [
        { name: "pseudo",     label: "Pseudo / Nom",                       placeholder: "Comment vous appeler ?",                                              required: true,  style: TextInputStyle.Short     },
        { name: "nom_projet", label: "Marque / entreprise / chaîne",       placeholder: "Nom de votre marque, entreprise ou chaîne",                           required: true,  style: TextInputStyle.Short     },
        { name: "plateforme", label: "Plateforme de diffusion",            placeholder: "Ex : TikTok, Instagram, YouTube…",                         required: true,  style: TextInputStyle.Short     },
        { name: "videos_lien", label: "Lien vers vos vidéos / plans",      placeholder: "Drive, WeTransfer… (ou « à envoyer dans le ticket »)",                required: true,  style: TextInputStyle.Short     },
        { name: "description", label: "Votre besoin",                      placeholder: "Ce que vous voulez obtenir : rythme, sous-titres, musique, découpes…", required: true,  style: TextInputStyle.Paragraph },
      ],
      [
        { name: "style",        label: "Style souhaité",                   placeholder: "Ex : dynamique, sobre, premium…",                                     required: false, style: TextInputStyle.Short     },
        { name: "format_duree", label: "Format & durée finale",            placeholder: "Ex : vertical / horizontal / carré, ~30 s",                           required: false, style: TextInputStyle.Short     },
        { name: "delai",        label: "Délai souhaité (optionnel)",       placeholder: "Ex : pour le 15 du mois",                                             required: false, style: TextInputStyle.Short     },
        { name: "budget",       label: "Budget envisagé (optionnel)",      placeholder: "À indiquer seulement si vous souhaitez le communiquer",               required: false, style: TextInputStyle.Short     },
        { name: "contact",      label: "Moyen de contact souhaité",        placeholder: "Ex : Discord, e-mail…",                                               required: false, style: TextInputStyle.Short     },
      ],
    ],
  },
  {
    id:          "logo",
    hidden:      true,   // ancienne catégorie : plus proposée, conservée pour l'affichage des anciens tickets
    label:       "Création de logo (ancienne catégorie)",
    emoji:       "🖋️",
    description: "Ancienne catégorie : plus proposée aux nouveaux clients",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",                      placeholder: "Comment vous appeler ?",                                              required: true,  style: TextInputStyle.Short     },
        { name: "nom_projet",  label: "Nom de la marque / du projet",      placeholder: "Le nom qui doit apparaître dans le logo",                             required: true,  style: TextInputStyle.Short     },
        { name: "activite",    label: "Secteur / activité",                placeholder: "Ex : restauration, gaming, mode, association…",                       required: true,  style: TextInputStyle.Short     },
        { name: "style_logo",  label: "Style & couleurs souhaités",        placeholder: "Ex : minimaliste, noir et blanc, moderne…",                           required: false, style: TextInputStyle.Short     },
        { name: "description", label: "Votre besoin",                      placeholder: "Ce que le logo doit évoquer, où il sera utilisé…",                    required: true,  style: TextInputStyle.Paragraph },
      ],
      [
        { name: "references",  label: "Références (optionnel)",            placeholder: "Logos ou visuels qui vous inspirent, liens…",                         required: false, style: TextInputStyle.Paragraph },
        { name: "avec_logo",   label: "Avec une pub vidéo ? (optionnel)",  placeholder: "Ex : oui, je veux aussi une pub / non, logo seul",                    required: false, style: TextInputStyle.Short     },
        { name: "delai",       label: "Délai souhaité (optionnel)",        placeholder: "Ex : pour le 15 du mois",                                             required: false, style: TextInputStyle.Short     },
        { name: "budget",      label: "Budget envisagé (optionnel)",       placeholder: "À indiquer seulement si vous souhaitez le communiquer",               required: false, style: TextInputStyle.Short     },
        { name: "contact",     label: "Moyen de contact souhaité",         placeholder: "Ex : Discord, e-mail…",                                               required: false, style: TextInputStyle.Short     },
      ],
    ],
  },
  {
    id:          "discord",
    label:       "Création de serveur Discord",
    emoji:       "💬",
    description: "Faire créer un serveur Discord : salons, rôles et organisation pour votre projet ou votre communauté",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",                      placeholder: "Comment vous appeler ?",                                              required: true,  style: TextInputStyle.Short     },
        { name: "nom_projet",  label: "Nom du serveur / du projet",        placeholder: "Nom de votre communauté, marque ou projet",                           required: true,  style: TextInputStyle.Short     },
        { name: "theme",       label: "Thème du serveur",                  placeholder: "Ex : gaming, entreprise, créateur, RP, association…",                 required: true,  style: TextInputStyle.Short     },
        { name: "public",      label: "Public visé",                       placeholder: "Qui doit rejoindre le serveur ? Taille attendue ?",                   required: false, style: TextInputStyle.Short     },
        { name: "description", label: "Votre besoin",                      placeholder: "Salons, rôles, ambiance, règles… tout ce que vous imaginez",          required: true,  style: TextInputStyle.Paragraph },
      ],
      [
        { name: "fonctions",   label: "Bots / tickets / fonctions",        placeholder: "Ex : tickets, bienvenue, modération, avis…",                          required: false, style: TextInputStyle.Paragraph },
        { name: "references",  label: "Exemples de serveurs qui vous plaisent", placeholder: "Liens ou descriptions (optionnel)",                              required: false, style: TextInputStyle.Paragraph },
        { name: "delai",       label: "Délai souhaité (optionnel)",        placeholder: "Ex : ouverture prévue le…",                                           required: false, style: TextInputStyle.Short     },
        { name: "budget",      label: "Budget envisagé (optionnel)",       placeholder: "À indiquer seulement si vous souhaitez le communiquer",               required: false, style: TextInputStyle.Short     },
      ],
    ],
  },
  {
    id:          "devis",
    label:       "Demande de devis",
    emoji:       "🧾",
    description: "Obtenir une estimation pour votre projet (montage vidéo ou serveur Discord) — le tarif est défini après étude",
    steps: [
      [
        { name: "pseudo",     label: "Pseudo / Nom",                    placeholder: "Comment vous appeler ?",                                  required: true,  style: TextInputStyle.Short     },
        { name: "nom_projet", label: "Marque / entreprise",             placeholder: "Nom de votre marque, entreprise ou projet",               required: true,  style: TextInputStyle.Short     },
        { name: "produit",    label: "Service souhaité",                placeholder: "Montage vidéo ou serveur Discord",          required: true,  style: TextInputStyle.Short     },
        { name: "description", label: "Votre besoin",                   placeholder: "Format, durée, style, usage — ou salons, rôles, bots…",      required: true,  style: TextInputStyle.Paragraph },
        { name: "budget",     label: "Budget envisagé (optionnel)",     placeholder: "À indiquer seulement si vous souhaitez le communiquer",   required: false, style: TextInputStyle.Short     },
      ],
    ],
  },
  {
    id:          "reclamation",
    label:       "Réclamation / problème de commande",
    emoji:       "⚠️",
    description: "Signaler un problème concernant une commande ou un projet en cours",
    steps: [
      [
        { name: "pseudo",           label: "Pseudo / Nom",                   placeholder: "Comment vous appeler ?",                                        required: true,  style: TextInputStyle.Short     },
        { name: "numero_commande",  label: "Commande ou projet concerné",    placeholder: "Référence (ex : D-0001) ou description",                       required: true,  style: TextInputStyle.Short     },
        { name: "description",      label: "Description du problème",        placeholder: "Que s'est-il passé ? Qu'attendiez-vous ?",                      required: true,  style: TextInputStyle.Paragraph },
        { name: "infos_sup",        label: "Solution souhaitée (facultatif)", placeholder: "Ce qui vous conviendrait",                                     required: false, style: TextInputStyle.Paragraph },
      ],
    ],
  },
  {
    id:          "partenariat",
    label:       "Partenariat",
    emoji:       "🤝",
    description: "Proposer un partenariat avec AdVision Studio",
    steps: [
      [
        { name: "pseudo",        label: "Pseudo / Nom",         placeholder: "Comment vous appeler ?",              required: true,  style: TextInputStyle.Short },
        { name: "nom_structure", label: "Nom de la structure",  placeholder: "Ex : Serveur, association, projet…", required: true,  style: TextInputStyle.Short },
        { name: "nb_membres",    label: "Nombre de membres",    placeholder: "Ex : 500 membres",                   required: false, style: TextInputStyle.Short },
        { name: "activite",      label: "Activité principale",  placeholder: "Ex : Communauté gaming, association…", required: true, style: TextInputStyle.Short },
      ],
      [
        { name: "offre",     label: "Offre proposée",                 placeholder: "Ce que vous proposez pour ce partenariat", required: true,  style: TextInputStyle.Paragraph },
        { name: "pourquoi",  label: "Pourquoi ce partenariat ?",       placeholder: "Raisons de collaborer avec AdVision Studio",       required: true,  style: TextInputStyle.Paragraph },
        { name: "liens",     label: "Liens (Discord, site, réseaux)", placeholder: "Discord, site web, réseaux sociaux…",       required: false, style: TextInputStyle.Paragraph },
        { name: "infos_sup", label: "Informations supplémentaires",   placeholder: "Détails utiles",                           required: false, style: TextInputStyle.Paragraph },
      ],
    ],
  },
  {
    id:          "recrutement",
    label:       "Recrutement",
    emoji:       "📬",
    description: "Postuler pour rejoindre l'équipe AdVision Studio",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",     placeholder: "Comment vous appeler ?",                          required: true,  style: TextInputStyle.Short     },
        { name: "age",         label: "Âge",              placeholder: "Ex : 17",                                         required: true,  style: TextInputStyle.Short     },
        { name: "experience",  label: "Expérience & compétences", placeholder: "Montage vidéo, direction artistique, création de serveurs Discord, modération…", required: true, style: TextInputStyle.Paragraph },
      ],
      [
        { name: "disponibilites", label: "Disponibilités",       placeholder: "Combien de temps par semaine, quels créneaux…", required: true,  style: TextInputStyle.Short     },
        { name: "motivations",    label: "Motivations",          placeholder: "Pourquoi rejoindre AdVision Studio ?",                   required: true,  style: TextInputStyle.Paragraph },
        { name: "portfolio_liens", label: "Portfolio / réalisations (optionnel)", placeholder: "Liens vers vos créations (vidéo, montage, serveurs Discord…)", required: false, style: TextInputStyle.Short },
        { name: "pourquoi_vous",  label: "Pourquoi vous choisir ?", placeholder: "Ce qui vous différencie",                     required: false, style: TextInputStyle.Paragraph },
      ],
    ],
  },
  {
    id:          "question",
    label:       "Question sur les prestations",
    emoji:       "❓",
    description: "Poser une question sur AdVision Studio ou ses services",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",   placeholder: "Comment vous appeler ?",                required: true, style: TextInputStyle.Short     },
        { name: "sujet",       label: "Sujet",          placeholder: "Résumez votre question en une phrase",  required: true, style: TextInputStyle.Short     },
        { name: "description", label: "Votre question", placeholder: "Détaillez votre question",              required: true, style: TextInputStyle.Paragraph },
      ],
    ],
  },
  {
    id:          "support",
    label:       "Assistance générale",
    emoji:       "🛠️",
    description: "Besoin d'aide sur un projet en cours ou déjà livré",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",           placeholder: "Comment vous appeler ?",             required: true,  style: TextInputStyle.Short     },
        { name: "sujet",       label: "Sujet du problème",       placeholder: "Résumez le problème en une phrase", required: true,  style: TextInputStyle.Short     },
        { name: "description", label: "Description du problème", placeholder: "Détaillez ce qui ne fonctionne pas", required: true, style: TextInputStyle.Paragraph },
      ],
      [
        { name: "capture_lien", label: "Capture / lien éventuel",     placeholder: "Lien Imgur, message Discord… ou « aucun »", required: false, style: TextInputStyle.Short     },
        { name: "infos_sup",    label: "Informations supplémentaires", placeholder: "Détails complémentaires utiles",            required: false, style: TextInputStyle.Paragraph },
      ],
    ],
  },
  {
    id:          "autre",
    label:       "Autre",
    emoji:       "📌",
    description: "Une autre demande pour l'équipe AdVision Studio",
    steps: [
      [
        { name: "pseudo",      label: "Pseudo / Nom",         placeholder: "Comment vous appeler ?",             required: true,  style: TextInputStyle.Short     },
        { name: "sujet",       label: "Sujet",                placeholder: "Résumez votre demande en une phrase", required: true,  style: TextInputStyle.Short     },
        { name: "description", label: "Description complète", placeholder: "Expliquez votre demande en détail",  required: true,  style: TextInputStyle.Paragraph },
      ],
      [
        { name: "capture_lien", label: "Capture / lien éventuel",     placeholder: "Lien Imgur, message Discord… ou « aucun »", required: false, style: TextInputStyle.Short     },
        { name: "infos_sup",    label: "Informations supplémentaires", placeholder: "Détails complémentaires utiles",            required: false, style: TextInputStyle.Paragraph },
      ],
    ],
  },
];

export const CATEGORY_BY_ID = Object.fromEntries(
  TICKET_CATEGORIES.map(c => [c.id, c]),
) as Record<string, TicketCategoryDef>;

/** Anciennes catégories (« siteweb », « sitebot ») : retirées de l'offre et du système actif ; reconnues UNIQUEMENT pour afficher et suivre les tickets déjà enregistrés. */
export const LEGACY_TICKET_CATEGORIES: Record<string, string> = { siteweb: "🌐 Site web (ancienne catégorie)", sitebot: "🤖 Bot Discord (ancienne catégorie)" };

// Catégories dynamiques (base de données) : le registre (ticketCategoryRegistry.ts) les charge ici pour que l'affichage reste synchrone.
let dynamicLabels = new Map<string, string>();
let dynamicPrestationKeys = new Set<string>();
export function setDynamicTicketCategories(labels: Map<string, string>, prestationKeys: Set<string>): void { dynamicLabels = labels; dynamicPrestationKeys = prestationKeys; }
/** true pour les cinq catégories « prestation » d'origine et pour toute catégorie dynamique rattachée à un service. */
export const isPrestationCategoryId = (id: string): boolean => ["pub", "montage", "logo", "discord", "devis"].includes(id) || dynamicPrestationKeys.has(id);

export function categoryDisplay(id: TicketCategoryId): string {
  const c = CATEGORY_BY_ID[id];
  return c ? `${c.emoji} ${c.label}` : dynamicLabels.get(id) ?? LEGACY_TICKET_CATEGORIES[id] ?? id;
}

export const DRAFT_TTL_MS        = 15 * 60 * 1000;
export const CLOSE_DELETE_DELAY_MS = 10_000;

/** Types de candidature proposés en menu déroulant à la sélection de "Recrutement" */
export const RECRUIT_TYPES = [
  { value: "staff",     label: "Staff — modération & gestion",         emoji: "🛡️", desc: "Modération, gestion de la communauté, support" },
  { value: "technique", label: "Équipe créative — montage vidéo, Discord", emoji: "🎬", desc: "Montage vidéo, direction artistique, création de serveurs Discord" },
] as const;


// ── Formulaires personnalisés (dashboard → Tickets) : surcharge l'étape 1 d'une catégorie ──────────────
// Lecture synchrone (cache mémoire rempli au démarrage et à chaque sauvegarde des réglages).
const formOverrides = new Map<string, TicketModalField[][]>();
export function setTicketFormOverrides(forms: Record<string, { name: string; label: string; placeholder?: string; required: boolean; long: boolean }[]>): void {
  formOverrides.clear();
  for (const [cat, fields] of Object.entries(forms)) {
    if (!CATEGORY_BY_ID[cat as TicketCategoryId] || !fields.length) continue;
    formOverrides.set(cat, [fields.slice(0, 5).map(f => ({
      name: f.name, label: f.label, placeholder: f.placeholder ?? "", required: f.required, style: f.long ? TextInputStyle.Paragraph : TextInputStyle.Short,
    }))]);
  }
}
export function stepsOf(cat: { id: string; steps: TicketModalField[][] }): TicketModalField[][] {
  return formOverrides.get(cat.id) ?? cat.steps;
}

// ───────── (ex src/tickets/ticketCategoryRegistry.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// tickets/ticketCategoryRegistry.ts — Catégories de tickets DYNAMIQUES (PHASE 5).
// Les cinq catégories « prestation » d'origine sont recopiées en base au démarrage (une seule fois, sans écraser vos modifications) ; chaque service créé dans
// l'administration peut avoir sa propre catégorie (libellés FR/EN, émoji). Une catégorie archivée n'est plus proposée aux NOUVELLES demandes ;
// les anciens tickets gardent leur catégorie (affichage conservé). « siteweb » / « sitebot » sont créées archivées (anciennes catégories, historique seulement).

export interface TicketCatRow {
  id: string; key: string; labelFr: string; labelEn: string | null; emoji: string; descriptionFr: string; descriptionEn: string | null;
  actif: boolean; archived: boolean; systeme: boolean; ordre: number;
}
export const SYSTEM_PRESTATION_KEYS = ["pub", "montage", "logo", "discord", "devis"] as const;
/** Anciennes catégories de prestation (publicité, logo) : créées ARCHIVÉES (historique seulement), jamais proposées aux nouvelles demandes. */
export const LEGACY_SERVICE_TICKET_KEYS: string[] = ["pub", "logo"];
const ACTIVE_PRESTATION_KEYS = SYSTEM_PRESTATION_KEYS.filter(k => !LEGACY_SERVICE_TICKET_KEYS.includes(k));
export const TICKET_CAT_KEY = /^[a-z][a-z0-9_-]{1,29}$/;

/** Crée les catégories manquantes (idempotent : ne modifie jamais une ligne existante). */
export async function ensureTicketCategories(): Promise<number> {
  let created = 0;
  const existing = new Set((await db.ticketCategorie.findMany({ select: { key: true } })).map((r: { key: string }) => r.key));
  let ordre = 0;
  for (const key of SYSTEM_PRESTATION_KEYS) {
    const def = TICKET_CATEGORIES.find(c => c.id === key); ordre++;
    if (!def || existing.has(key)) continue;
    const legacy = LEGACY_SERVICE_TICKET_KEYS.includes(key);
    await db.ticketCategorie.create({ data: { key, labelFr: def.label, emoji: def.emoji, descriptionFr: def.description, systeme: true, ...(legacy ? { actif: false, archived: true, ordre: 90 } : { ordre }) } }); created++;
  }
  for (const [key, label] of Object.entries(LEGACY_TICKET_CATEGORIES)) {
    if (existing.has(key)) continue;
    const [emoji, ...rest] = label.split(" ");
    await db.ticketCategorie.create({ data: { key, labelFr: rest.join(" "), emoji: emoji ?? "🎫", systeme: true, actif: false, archived: true, ordre: 90 } }); created++;
  }
  await refreshTicketCategoryCache();
  return created;
}
export async function listTicketCategories(): Promise<TicketCatRow[]> { return db.ticketCategorie.findMany({ orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] }); }

/** Recharge l'affichage synchrone (libellés des catégories dynamiques, liste des catégories « prestation »). */
export async function refreshTicketCategoryCache(): Promise<void> {
  const rows = await listTicketCategories().catch(() => [] as TicketCatRow[]);
  const labels = new Map<string, string>(); const presta = new Set<string>();
  for (const r of rows) { labels.set(r.key, `${r.emoji} ${r.labelFr}`); if (r.actif && !r.archived) presta.add(r.key); }
  setDynamicTicketCategories(labels, presta);
}
/** Clés proposables aux NOUVELLES demandes (actives, non archivées). Table vide (avant le premier démarrage) : les cinq d'origine. */
export async function activeTicketCategoryKeys(): Promise<string[]> {
  const rows = await listTicketCategories().catch(() => [] as TicketCatRow[]);
  return rows.length ? rows.filter(r => r.actif && !r.archived).map(r => r.key) : [...ACTIVE_PRESTATION_KEYS];
}
export async function isTicketCategoryAvailable(key: string): Promise<boolean> { return (await activeTicketCategoryKeys()).includes(key); }
