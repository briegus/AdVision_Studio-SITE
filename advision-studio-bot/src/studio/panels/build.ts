// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/build.ts — Construction et publication des panels AdVision Studio.
// Identifiants d'interaction STABLES (préfixe "adv:") : les boutons/menus fonctionnent
// après un redémarrage sans republication. Les données sont relues en base à chaque clic.
// publishPanel() met à jour le message existant au lieu de créer un doublon.
// ═══════════════════════════════════════════════════════════════════════════════
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, type BaseMessageOptions, type Client, type InteractionReplyOptions, type ForumChannel, type TextChannel, type ThreadChannel } from "discord.js";
import { db } from "../../services/database.js";
import { COLORS, BOT_LOGO } from "../../utils/helpers.js";
import { getSettings } from "../settings.js";
import { ensureDefaultCategories, catalogueIntro, panelScopes } from "../catalog.js";
import { logAudit } from "../notify.js";
import { createForumPost, updateForumPost, type ForumLike, type ThreadLike } from "../../services/forumPosts.js";
import { isTextLikeType } from "../../utils/channelName.js";
import { absencesPanelLayout, avisPanelLayout, centralPanelLayout, fitsV2, prestationsPanelLayout, servicesPanelLayout, v2, type AvisPanelData } from "../panelKit.js";

// ═════ fusionné depuis src/studio/panels/adopt.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/adopt.ts — Détection FIABLE des panels déjà installés (source unique : table StudioPanel)
//
// Avant : plusieurs mémoires parallèles (Config.servicePanel*, Config.absencePanel*, Config.avisPanelMessageId, TicketPanel.messageId)
// et une détection par nom de salon qui POSTAIT de nouveaux panels à chaque démarrage → /setup affichait « pas publié »
// pour des panels bel et bien présents, et des doublons apparaissaient.
// Maintenant : le bot ne publie plus rien tout seul. Il ADOPTE (enregistre) ce qui existe déjà et vérifie l'état de chaque panel.
// ═══════════════════════════════════════════════════════════════════════════════
export type PanelHealth = "ok" | "absent" | "broken";
export interface PanelState { key: PanelKey; health: PanelHealth; channelId: string | null; detail: string }

const isId = (v: unknown): v is string => typeof v === "string" && /^\d{15,25}$/.test(v);

/** Le message (ou post de forum) existe-t-il encore, et appartient-il bien au bot ? */
export async function messageStatus(client: Client, channelId: string, messageId: string): Promise<"ok" | "gone" | "foreign"> {
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch) return "gone";
  if (ch.isThread() && channelId === messageId) return "ok";              // post de forum : l'identifiant du post est celui de son 1er message
  if (!ch.isTextBased() || ch.isDMBased()) return "gone";
  const msg = await ch.messages.fetch(messageId).catch(() => null);
  if (!msg) return "gone";
  return msg.author.id === client.user?.id ? "ok" : "foreign";
}

/** État réel d'un panel : « ok » (installé et présent), « absent » (jamais publié), « broken » (enregistré mais message/salon disparu). */
export async function inspectPanel(client: Client, key: PanelKey): Promise<PanelState> {
  const rec = await db.studioPanel.findUnique({ where: { key } });
  if (!rec) return { key, health: "absent", channelId: null, detail: "pas encore publié" };
  const st = await messageStatus(client, rec.channelId, rec.messageId);
  if (st === "ok") return { key, health: "ok", channelId: rec.channelId, detail: "en place" };
  return { key, health: "broken", channelId: rec.channelId, detail: st === "gone" ? "le message ou le salon a disparu : actualisez pour le republier" : "le message n'appartient pas au bot : actualisez pour le republier" };
}

/** Anciennes références (avant la table StudioPanel) : [clé, salon, message]. */
async function legacyRefs(): Promise<[PanelKey, string | null, string | null][]> {
  const cfg = await db.config.findFirst().catch(() => null);
  const tkt = await db.ticketPanel.findFirst({ where: { isActive: true, messageId: { not: null } }, orderBy: { createdAt: "asc" } }).catch(() => null);
  return [
    ["service", cfg?.servicePanelChannel ?? null, cfg?.servicePanelMessageId ?? null],
    ["absences", cfg?.absencePanelChannel ?? null, cfg?.absencePanelMessageId ?? null],
    ["avis", cfg?.avisChannel ?? null, cfg?.avisPanelMessageId ?? null],
    ["tickets", tkt?.channelId ?? null, tkt?.messageId ?? null],
  ];
}

/**
 * Enregistre dans StudioPanel les panels qui existent déjà (anciennes références vérifiées sur Discord). N'envoie JAMAIS de message
 * et n'écrase jamais un panel déjà enregistré. Renvoie les clés adoptées.
 */
export async function adoptExistingPanels(client: Client): Promise<PanelKey[]> {
  const adopted: PanelKey[] = [];
  for (const [key, channelId, messageId] of await legacyRefs()) {
    if (!isId(channelId) || !isId(messageId)) continue;
    if (await db.studioPanel.findUnique({ where: { key } })) continue;
    if ((await messageStatus(client, channelId, messageId)) !== "ok") continue;
    await db.studioPanel.create({ data: { key, channelId, messageId } }).catch(() => {});
    adopted.push(key);
  }
  return adopted;
}
// ═════ fin de la fusion ═════

export const PANEL_KEYS = ["central", "services", "prestations", "tickets", "avis", "service", "absences"] as const;
export type PanelKey = typeof PANEL_KEYS[number];
export const PANEL_LABELS: Record<PanelKey, string> = {
  central: "Panel central", services: "Services", prestations: "Prestations", tickets: "Tickets", avis: "Avis clients", service: "Prise de service (staff)", absences: "Absences du staff",
};

/**
 * Réponse éphémère à partir d'un message de panel. IMPORTANT : un panel « composants V2 » porte le drapeau IsComponentsV2 ;
 * le remplacer par « éphémère » (ancien code : `{ ...p, flags: Ephemeral }`) fait refuser le message par Discord
 * (« échec de l'interaction » sur les boutons Services / Prestations du panel central). On CUMULE donc les drapeaux.
 */
export function asEphemeral(p: BaseMessageOptions): InteractionReplyOptions {
  const prev = Number((p as { flags?: unknown }).flags ?? 0) || 0;
  return { ...p, flags: prev | MessageFlags.Ephemeral } as unknown as InteractionReplyOptions;
}

const FOOTER = "AdVision Studio  |  Your story, edited. Your community, built.";
const base = () => new EmbedBuilder().setColor(COLORS.green).setFooter({ text: FOOTER });
const btn = (id: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

async function centralPanelClassic(): Promise<BaseMessageOptions> {
  const st = await getSettings();
  const e = base().setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Bienvenue chez AdVision Studio")
    .setDescription("Du montage vidéo et la création de serveurs Discord, pour les entreprises, les marques, les créateurs et les communautés.\n\nChaque projet est étudié individuellement : tarif, format et délais sont confirmés après étude de votre demande.\n\nChoisissez une action ci-dessous.");
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn("adv:c:services", "Découvrir nos services"), btn("adv:c:prestations", "Consulter les prestations"),
    btn("adv:c:commande", "Passer une commande", ButtonStyle.Primary), btn("adv:c:devis", "Demander un devis", ButtonStyle.Primary),
    btn("adv:c:ticket", "Ouvrir un ticket"),
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn("adv:c:avis", "Donner un avis"), btn("adv:c:absence", "Déclarer une absence (staff)"),
    ...(st.siteUrl ? [new ButtonBuilder().setLabel("Accéder au site").setStyle(ButtonStyle.Link).setURL(st.siteUrl)] : []),
    btn("adv:c:contact", "Contacter l'équipe"),
  );
  return { embeds: [e], components: [row1, row2] };
}

async function servicesPanelClassic(): Promise<BaseMessageOptions> {
  await ensureDefaultCategories();
  const cats = await panelScopes();
  const e = base().setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Nos services")
    .setDescription(cats.length
      ? "Sélectionnez une catégorie pour la découvrir, consulter les prestations associées ou démarrer un projet."
      : "Le catalogue de services est en cours de mise à jour. Ouvrez un ticket pour nous présenter votre projet.");
  const components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (cats.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId("adv:svc:select").setPlaceholder("Choisir une catégorie de services")
      .addOptions(cats.map(c => ({ label: c.nom.slice(0, 100), value: c.id, ...(c.description ? { description: c.description.slice(0, 100) } : {}) })))));
  return { embeds: [e], components };
}

async function prestationsPanelClassic(): Promise<BaseMessageOptions> {
  await ensureDefaultCategories();
  const cats = await panelScopes();
  const e = base().setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Catalogue des prestations")
    .setDescription("Consultez les prestations actuellement proposées. Les informations de tarif et de délai ne sont affichées que lorsqu'elles ont été renseignées par l'équipe ; sinon elles sont confirmées sur devis.");
  const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (cats.length) rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId("adv:pre:cat").setPlaceholder("Filtrer par catégorie")
      .addOptions([{ label: "Toutes les prestations", value: "all" }, ...cats.slice(0, 24).map(c => ({ label: c.nom.slice(0, 100), value: c.id }))])));
  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btn("adv:pre:list:all:0", "Parcourir les prestations", ButtonStyle.Primary), btn("adv:c:devis", "Demander un devis")));
  return { embeds: [e], components: rows };
}

async function avisPanelClassic(): Promise<BaseMessageOptions> {
  const e = base().setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Votre avis compte")
    .setDescription("Donnez une note et un commentaire sur AdVision Studio. Votre avis sera publié après vérification par l'équipe.\n\nSi votre avis concerne un projet précis, vous pouvez indiquer sa référence (ex : D-0001).");
  return { embeds: [e], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(btn("adv:avis:open", "Donner un avis", ButtonStyle.Primary))] };
}

async function absencesPanelClassic(): Promise<BaseMessageOptions> {
  const e = base().setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Absences du staff")
    .setDescription("Réservé aux membres du staff autorisés.\n\nDéclarez une période d'absence : les dates sont enregistrées et transmises aux responsables. Le motif n'est jamais publié dans un salon.");
  return { embeds: [e], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn("adv:abs:declare", "Déclarer une absence", ButtonStyle.Primary), btn("adv:abs:manage", "Gérer les absences (responsables)"))] };
}

/** Panel de tickets : réutilise le panel existant (TicketPanel) et ses menus déjà persistants. */
async function ticketsPanel(channelId: string): Promise<BaseMessageOptions & { _panelId: string }> {
  const { buildPremiumPanelEmbed, buildPremiumSelectRow } = await import("../../tickets/ticketManager.js");
  let panel = await db.ticketPanel.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
  if (!panel) {
    panel = await db.ticketPanel.create({ data: { name: "Tickets AdVision Studio", channelId, embedColor: "#C9CDD4", embedTitle: "Centre de projets — AdVision Studio", buttonLabel: "Ouvrir un ticket" } });
  } else if (panel.embedColor.toUpperCase() === "#7C5CBF") {
    panel = await db.ticketPanel.update({ where: { id: panel.id }, data: { embedColor: "#C9CDD4" } });   // ancien violet → argent
  }
  return { embeds: [buildPremiumPanelEmbed(panel)], components: [buildPremiumSelectRow(panel.id)], _panelId: panel.id };
}

/** Données du panel des avis (statistiques + derniers avis), relues en base à chaque actualisation. */
export async function getAvisPanelData(): Promise<AvisPanelData> {
  const st = await getSettings();
  const visible = { status: "approved", hidden: false } as const;
  const rows = await db.avis.findMany({ where: visible, select: { note: true } });
  const distribution = [0, 0, 0, 0, 0];
  for (const r of rows) distribution[Math.min(5, Math.max(1, r.note)) - 1]!++;
  const moyenne = rows.length ? rows.reduce((t, r) => t + r.note, 0) / rows.length : null;
  const latest = await db.avis.findMany({ where: visible, orderBy: [{ featured: "desc" }, { createdAt: "desc" }], take: 3,
    select: { note: true, auteurNom: true, commentaire: true, source: true, verified: true } });
  return {
    count: rows.length, moyenne, distribution, siteUrl: st.siteUrl,
    latest: latest.map(a => ({ note: a.note, auteur: a.auteurNom ?? "Client AdVision Studio", texte: a.commentaire, source: a.source, verified: a.verified })),
  };
}

/** Panels « composants V2 » (mise en page moderne). Les identifiants d'interaction sont ceux d'origine. */
async function buildPanelV2(key: PanelKey): Promise<BaseMessageOptions | null> {
  const st = await getSettings();
  switch (key) {
    case "central":     return v2(centralPanelLayout({ siteUrl: st.siteUrl, logoUrl: BOT_LOGO })) as unknown as BaseMessageOptions;
    case "services":    await ensureDefaultCategories(); return v2(servicesPanelLayout(await panelScopes(), await catalogueIntro())) as unknown as BaseMessageOptions;
    case "prestations": await ensureDefaultCategories(); return v2(prestationsPanelLayout(await panelScopes())) as unknown as BaseMessageOptions;
    case "avis":        return v2(avisPanelLayout(await getAvisPanelData())) as unknown as BaseMessageOptions;
    case "absences":    return v2(absencesPanelLayout()) as unknown as BaseMessageOptions;
    default:            return null;     // « tickets » : reste un message classique (sa mise à jour est faite à plusieurs endroits du bot)
  }
}

/** Panel prêt à publier : mise en page moderne si elle respecte les limites de Discord, sinon version classique. */
export async function buildPanel(key: PanelKey, channelId: string): Promise<BaseMessageOptions & { _panelId?: string }> {
  try {
    const modern = await buildPanelV2(key);
    if (modern && fitsV2(modern as unknown as ReturnType<typeof v2>)) return modern;
    if (modern) console.error(`[PANEL ${key}] mise en page moderne hors limites Discord : version classique utilisée.`);
  } catch (e) { console.error(`[PANEL ${key}] mise en page moderne impossible : version classique utilisée :`, e instanceof Error ? e.message : e); }
  return buildPanelClassic(key, channelId);
}

/** Version classique (embeds + boutons) : solution de repli si Discord refuse la mise en page moderne. */
export async function buildPanelClassic(key: PanelKey, channelId: string): Promise<BaseMessageOptions & { _panelId?: string }> {
  switch (key) {
    case "central":     return centralPanelClassic();
    case "services":    return servicesPanelClassic();
    case "prestations": return prestationsPanelClassic();
    case "avis":        return avisPanelClassic();
    case "absences":    return absencesPanelClassic();
    case "service": {
      const { buildServicePanelEmbed, buildServicePanelRow } = await import("../../commands/utility/service.js");
      return { embeds: [buildServicePanelEmbed()], components: [buildServicePanelRow()] };
    }
    case "tickets":     return ticketsPanel(channelId);
  }
}

/**
 * Publie ou actualise un panel SANS doublon :
 *  - message connu et salon identique → modification du message existant
 *  - message introuvable → nouveau message
 *  - salon différent → nouveau message dans le nouveau salon, ancien supprimé (best-effort)
 */
export async function publishPanel(client: Client, key: PanelKey, requestedChannelId: string | null, by: string, fallbackChannelId?: string | null): Promise<{ channelId: string; messageId: string; action: "créé" | "mis à jour" | "déplacé" }> {
  const known = await db.studioPanel.findUnique({ where: { key } });
  let channelId = requestedChannelId ?? known?.channelId;
  if (!channelId) throw new Error("Aucun salon indiqué pour ce panel.");
  let ch = await client.channels.fetch(channelId).catch(() => null);
  // Salon ENREGISTRÉ introuvable (typiquement : identifiant de l'ancien serveur Discord resté en base après une migration) : on publie dans le salon
  // courant de l'appelant au lieu d'échouer. Un salon choisi EXPLICITEMENT (fallbackChannelId absent) n'est jamais remplacé en silence.
  if (!ch && fallbackChannelId && fallbackChannelId !== channelId) {
    console.warn(`[PANEL] ${key} : salon enregistré ${channelId} introuvable (ancien serveur ?) → publication dans le salon courant ${fallbackChannelId}.`);
    channelId = fallbackChannelId;
    ch = await client.channels.fetch(channelId).catch(() => null);
  }
  if (!ch) throw new Error(`Salon introuvable (${channelId}) : le bot doit y avoir accès, et l'identifiant peut venir de l'ancien serveur. Relancez la commande dans le bon salon ou choisissez-le avec l'option « salon ».`);

  // FORUM : le panel devient un POST étiqueté (avant, tout salon non textuel était refusé → un panel d'absences en forum échouait)
  const forumTarget = ch.type === ChannelType.GuildForum ? (ch as ForumChannel)
    : (ch.isThread() && ch.parent?.type === ChannelType.GuildForum ? (ch.parent as ForumChannel) : null);
  if (forumTarget) return publishForumPanel(client, key, forumTarget, ch.isThread() ? (ch as ThreadChannel) : null, known, by);

  if (!isTextLikeType(ch.type)) throw new Error("Salon non pris en charge : choisissez un salon texte ou un forum.");
  const tch = ch as TextChannel;

  const { _panelId, ...payload } = await buildPanel(key, channelId);
  let action: "créé" | "mis à jour" | "déplacé" = "créé";
  let messageId: string | null = null;
  let toReplace: { delete(): Promise<unknown> } | null = null;

  if (known && known.channelId === channelId) {
    const old = await tch.messages.fetch(known.messageId).catch(() => null);
    if (old && old.author.id === client.user?.id) {
      try { await old.edit(payload); messageId = old.id; action = "mis à jour"; }
      catch { toReplace = old; }   // un message classique ne peut pas devenir « composants V2 » (et inversement) : on republie puis on retire l'ancien
    }
  }
  if (!messageId) {
    let sent: { id: string };
    try { sent = await tch.send(payload); }
    catch (e) {
      console.error(`[PANEL ${key}] envoi de la mise en page moderne refusé par Discord, version classique utilisée :`, e instanceof Error ? e.message : e);
      const { _panelId: _ignored, ...classic } = await buildPanelClassic(key, channelId); void _ignored;
      sent = await tch.send(classic);
    }
    messageId = sent.id;
    if (toReplace) { await toReplace.delete().catch(() => {}); action = "mis à jour"; }
    else if (known && known.channelId !== channelId) {
      action = "déplacé";
      const oldCh = await client.channels.fetch(known.channelId).catch(() => null);
      if (oldCh?.isTextBased()) await oldCh.messages.delete(known.messageId).catch(() => {});
    }
  }
  await db.studioPanel.upsert({ where: { key }, create: { key, channelId, messageId }, update: { channelId, messageId } });
  await syncLegacyRefs(key, channelId, messageId);
  if (key === "avis") await retireLegacyAvisPanel(client, messageId);
  if (key === "tickets" && _panelId) await db.ticketPanel.update({ where: { id: _panelId }, data: { channelId, messageId } }).catch(() => {});
  await logAudit({ action: `panel.${action === "créé" ? "publie" : action === "déplacé" ? "deplace" : "actualise"}`, objetType: "config", objetId: key, auteur: by, details: `${PANEL_LABELS[key]} → <#${channelId}>` });
  return { channelId, messageId, action };
}

const PANEL_TAGS: Record<PanelKey, string> = { central: "Panel central", services: "Services", prestations: "Prestations", tickets: "Tickets", avis: "Avis", service: "Prise de service", absences: "Absences" };

/** Publie ou actualise un panel dans un FORUM : un post par panel, étiquettes = type de panel + « Panel ». Idempotent (pas de doublon). */
async function publishForumPanel(
  client: Client, key: PanelKey, forum: ForumChannel, given: ThreadChannel | null,
  known: { channelId: string; messageId: string } | null, by: string,
): Promise<{ channelId: string; messageId: string; action: "créé" | "mis à jour" | "déplacé" }> {
  const { _panelId, ...payload } = await buildPanel(key, forum.id);
  const tags = [PANEL_TAGS[key], "Panel"];
  let thread: ThreadChannel | null = given;
  if (!thread && known) {
    const kt = await client.channels.fetch(known.channelId).catch(() => null);
    if (kt?.isThread() && kt.parentId === forum.id) thread = kt;
  }
  let action: "créé" | "mis à jour" | "déplacé" = "créé";
  const classicPayload = async () => { const { _panelId: _x, ...c } = await buildPanelClassic(key, forum.id); void _x; return c; };
  if (thread) {
    try { await updateForumPost(forum as unknown as ForumLike, thread as unknown as ThreadLike, { name: PANEL_LABELS[key], payload, tags }); }
    catch (e) {
      console.error(`[PANEL ${key}] mise à jour du post de forum refusée (mise en page moderne), version classique utilisée :`, e instanceof Error ? e.message : e);
      await updateForumPost(forum as unknown as ForumLike, thread as unknown as ThreadLike, { name: PANEL_LABELS[key], payload: await classicPayload(), tags });
    }
    action = "mis à jour";
  } else {
    const make = (message: BaseMessageOptions) => createForumPost(forum as unknown as ForumLike, { name: PANEL_LABELS[key], message, tags, reason: "Panel AdVision Studio" });
    thread = (await make(payload).catch(async (e: unknown) => {
      console.error(`[PANEL ${key}] création du post de forum refusée (mise en page moderne), version classique utilisée :`, e instanceof Error ? e.message : e);
      return make(await classicPayload());
    })) as unknown as ThreadChannel;
    if (known) {
      action = "déplacé";
      const old = await client.channels.fetch(known.channelId).catch(() => null);
      if (old?.isThread()) await old.delete("Panel déplacé").catch(() => {});
      else if (old?.isTextBased() && !old.isDMBased()) await old.messages.delete(known.messageId).catch(() => {});
    }
  }
  const channelId = thread.id, messageId = thread.id;     // l'identifiant d'un post de forum est celui de son premier message
  await db.studioPanel.upsert({ where: { key }, create: { key, channelId, messageId }, update: { channelId, messageId } });
  await syncLegacyRefs(key, channelId, messageId);
  if (key === "avis") await retireLegacyAvisPanel(client, messageId);
  if (key === "tickets" && _panelId) await db.ticketPanel.update({ where: { id: _panelId }, data: { channelId, messageId } }).catch(() => {});
  await logAudit({ action: `panel.${action === "créé" ? "publie" : action === "déplacé" ? "deplace" : "actualise"}`, objetType: "config", objetId: key, auteur: by, details: `${PANEL_LABELS[key]} (forum, post ${thread.id})` });
  return { channelId, messageId, action };
}


/** Garde les anciennes références (Config) alignées sur le panel officiel : une seule vérité, aucun panel « fantôme ». */
async function syncLegacyRefs(key: PanelKey, channelId: string, messageId: string): Promise<void> {
  const cfg = await db.config.findFirst().catch(() => null);
  if (!cfg) return;
  if (key === "service") await db.config.update({ where: { id: cfg.id }, data: { servicePanelChannel: channelId, servicePanelMessageId: messageId } }).catch(() => {});
  if (key === "absences") await db.config.update({ where: { id: cfg.id }, data: { absencePanelChannel: channelId, absencePanelMessageId: messageId } }).catch(() => {});
}

/** Le panel officiel des avis remplace l'ancien panel de statistiques : on retire l'ancien message pour éviter tout doublon. */
async function retireLegacyAvisPanel(client: Client, officialMessageId: string): Promise<void> {
  const cfg = await db.config.findFirst().catch(() => null);
  if (!cfg?.avisPanelMessageId || cfg.avisPanelMessageId === officialMessageId || !cfg.avisChannel) return;
  const ch = await client.channels.fetch(cfg.avisChannel).catch(() => null);
  if (ch?.isTextBased() && !ch.isDMBased()) await ch.messages.delete(cfg.avisPanelMessageId).catch(() => {});
  else if (ch?.isThread()) await ch.delete("Remplacé par le panel officiel des avis").catch(() => {});
  await db.config.update({ where: { id: cfg.id }, data: { avisPanelMessageId: null } }).catch(() => {});
}

/** Met à jour (sans en créer) les panels déjà publiés qui dépendent du catalogue. Renvoie le nombre de panels actualisés / en échec. */
export async function refreshCatalogPanels(client: Client, by = "systeme"): Promise<{ updated: number; failed: number }> {
  let updated = 0, failed = 0;
  for (const key of ["services", "prestations"] as PanelKey[]) {
    const k = await db.studioPanel.findUnique({ where: { key } });
    if (!k) continue;
    try { await publishPanel(client, key, k.channelId, by); updated++; }
    catch (e) { failed++; console.error(`[PANEL ${key}] actualisation impossible :`, e instanceof Error ? e.message : e); }
  }
  return { updated, failed };
}
