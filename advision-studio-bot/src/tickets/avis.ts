// ═══════════════════════════════════════════════════════════════════════════════
// avis.ts — Notation client après livraison (⭐ 1 à 5 + commentaire optionnel).
// ═══════════════════════════════════════════════════════════════════════════════
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder, MessageFlags, ChannelType, type ButtonInteraction, type ModalSubmitInteraction, type Client, type TextChannel, type ForumChannel, type GuildMember } from "discord.js";
import { db } from "../services/database.js";
import { createForumPost, updateForumPost, type ForumLike, type ThreadLike, avisTagNames } from "../services/forumPosts.js";
import { em, COLORS, BOT_LOGO, isStaffMember } from "../utils/helpers.js";
import { buildPanel, publishPanel } from "../studio/panels/build.js";
import { avisCardLayout, fitsV2, v2 } from "../studio/panelKit.js";
import { channelNameMatches, isTextLikeType } from "../utils/channelName.js";
import { CHANNEL_KEYWORDS } from "../studio/channelRegistry.js";
import { clearPublicCache } from "../services/siteAuth.js";
import { logAudit } from "../studio/notify.js";

// ═════ fusionné depuis src/studio/avisModeration.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/avisModeration.ts — Modération des avis (dashboard, commande /avis) + boutons « Approuver / Refuser » sous la notification d'un avis
// Un avis n'apparaît sur le site et dans le salon public qu'une fois APPROUVÉ.
// Les avis ne sont jamais créés ni réécrits par le staff.
// ═══════════════════════════════════════════════════════════════════════════════
export type AvisAction = "approve" | "reject" | "unpublish" | "hide" | "show" | "feature" | "unfeature";

export async function moderateAvis(client: Client, id: string, action: AvisAction, by: string) {
  const a = await db.avis.findUnique({ where: { id } });
  if (!a) throw new Error("Avis introuvable.");
  const now = new Date();
  let data: Record<string, unknown>;
  switch (action) {
    case "approve":   data = { status: "approved", hidden: false, moderatedBy: by, moderatedAt: now }; break;
    case "reject":    data = { status: "rejected", featured: false, moderatedBy: by, moderatedAt: now }; break;
    case "unpublish": data = { status: "pending", featured: false, moderatedBy: by, moderatedAt: now }; break;
    case "hide":      data = { hidden: true, featured: false }; break;
    case "show":      data = { hidden: false }; break;
    case "feature":   if (a.status !== "approved") throw new Error("Seul un avis approuvé peut être mis en avant."); data = { featured: true, hidden: false }; break;
    case "unfeature": data = { featured: false }; break;
  }
  const updated = await db.avis.update({ where: { id }, data });
  clearPublicCache();   // le site reflète la décision tout de suite
  await logAudit({ action: `avis.${action}`, objetType: "avis", objetId: id, auteur: by });

  // Première approbation → publication dans le salon public (best-effort, signalée si Discord refuse)
  let published: boolean | null = null;
  if (action === "approve" && a.status !== "approved") {
    try {
      const guild  = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
      const member = guild && a.source === "discord" ? await guild.members.fetch(a.userId).catch(() => null) : null;
      const ticket = await db.ticket.findUnique({ where: { id: a.ticketId }, select: { number: true } }).catch(() => null);
      await postAvisPublicly(client, { source: a.source, auteur: a.auteurNom ?? member?.displayName ?? "Client AdVision Studio", note: a.note, commentaire: a.commentaire, ticketNum: ticket?.number ?? null, verified: a.verified });
      published = true;
    } catch (e) { console.error("[AVIS] publication Discord échouée", e); published = false; }
  } else if (["approve", "reject", "unpublish", "hide", "show"].includes(action)) {
    await refreshAvisPanel(client).catch(() => {});
  }
  return { avis: updated, publishedOnDiscord: published };
}

// ───────────── Boutons « Approuver / Refuser » sous la notification d'un avis (site ou Discord) ─────────────
// Le staff modère directement dans Discord ; la décision est écrite en base (donc visible sur le site et le dashboard).
export const AVISMOD_PREFIX = "avismod";

export function avisModerationRow(avisId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${AVISMOD_PREFIX}:approve:${avisId}`).setLabel("Approuver et publier").setEmoji("✅").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${AVISMOD_PREFIX}:reject:${avisId}`).setLabel("Refuser").setEmoji("🚫").setStyle(ButtonStyle.Danger),
  );
}

export async function handleAvisModButton(i: ButtonInteraction): Promise<boolean> {
  const [prefix, action, id] = i.customId.split(":");
  if (prefix !== AVISMOD_PREFIX || !id || (action !== "approve" && action !== "reject")) return false;

  if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
    await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.deferUpdate();
  try {
    const r = await moderateAvis(i.client, id, action, i.user.tag);
    const base = i.message.embeds[0];
    const embed = base ? EmbedBuilder.from(base) : new EmbedBuilder();
    embed.addFields({ name: "Décision", value: `${action === "approve" ? "✅ Approuvé" : "🚫 Refusé"} par ${i.user.tag}`, inline: false });
    await i.message.edit({ embeds: [embed], components: [] });
    if (action === "approve" && r.publishedOnDiscord === false) {
      await i.followUp({ embeds: [em.warn("Avis approuvé (visible sur le site), mais Discord a refusé la publication dans le salon des avis.")], flags: MessageFlags.Ephemeral });
    }
  } catch (e) {
    await i.followUp({ embeds: [em.err(e instanceof Error ? e.message : "Modération impossible.")], flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  return true;
}
// ═════ fin de la fusion ═════

const PREFIX = "avis";

// ═══════════════════════════════════════════════════════════════════════════════
// PANEL PUBLIC (salon ⭐・avis) — un message fixe en haut avec les stats
// globales (moyenne + total), mis à jour à chaque nouvel avis. Chaque avis
// individuel est ensuite posté en dessous, dans le fil du salon.
// ═══════════════════════════════════════════════════════════════════════════════
type AvisChannel = TextChannel | ForumChannel;

function findAvisChannel(client: Client, channelIdFromConfig: string | null | undefined): AvisChannel | undefined {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  if (!guild) return undefined;
  const ok = (c: { type: ChannelType } | undefined | null): c is AvisChannel => (c != null && isTextLikeType(c.type)) || c?.type === ChannelType.GuildForum;

  if (channelIdFromConfig) {
    const ch = guild.channels.cache.get(channelIdFromConfig);
    if (ok(ch)) return ch;
  }
  // Repli : un FORUM ou salon texte dont le nom contient "avis" (insensible à l'emoji/casse) — forum prioritaire
  const named = guild.channels.cache.filter(c => ok(c) && channelNameMatches(c.name, ...CHANNEL_KEYWORDS.avis));
  return (named.find(c => c.type === ChannelType.GuildForum) ?? named.first()) as AvisChannel | undefined;
}

export function buildAvisPanelEmbed(stats: { count: number; moyenne: number | null }): EmbedBuilder {
  const stars = stats.moyenne !== null ? "⭐".repeat(Math.round(stats.moyenne)) + "☆".repeat(5 - Math.round(stats.moyenne)) : "—";
  return new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle("⭐ Avis clients AdVision Studio")
    .setDescription(
      stats.count > 0
        ? `${stars}\n**${stats.moyenne?.toFixed(1)} / 5** — basé sur **${stats.count}** avis\n\nChaque avis ci-dessous vient d'un client réel, après une prestation livrée.`
        : "Aucun avis pour le moment — les premiers arriveront après les premières prestations livrées !"
    )
    .setFooter({ text: "AdVision Studio • Panel mis à jour automatiquement" })
    .setThumbnail(BOT_LOGO)
    .setTimestamp();
}

/** (Re)poste ou met à jour LE panel des avis (statistiques, mode d'emploi, derniers avis, bouton « Laisser un avis »).
 *  - Si un panel officiel existe (créé avec /panel avis) : c'est lui qui est actualisé, rien d'autre n'est créé (jamais de doublon).
 *  - Sinon : panel dans le salon des avis (celui fourni, configuré, ou détecté par son nom), épinglé. */
export async function refreshAvisPanel(client: Client, forceChannel?: AvisChannel): Promise<void> {
  const cfg = await db.config.findFirst();
  if (!cfg) return;

  const official = await db.studioPanel.findUnique({ where: { key: "avis" } });
  if (official) {
    await publishPanel(client, "avis", official.channelId, "systeme").catch((e) => console.error("[AVIS] actualisation du panel officiel impossible :", e instanceof Error ? e.message : e));
    return;
  }

  const ch = forceChannel ?? findAvisChannel(client, cfg.avisChannel);
  if (!ch) return;

  if (ch.type === ChannelType.GuildForum) {
    // Forum : UN post « statistiques » (étiquette « Statistiques ») mis à jour à chaque avis — message classique (embed)
    const visible = { status: "approved", hidden: false } as const;
    const all = await db.avis.findMany({ where: visible, select: { note: true } });
    const embed = buildAvisPanelEmbed({ count: all.length, moyenne: all.length ? all.reduce((t, a) => t + a.note, 0) / all.length : null });
    const known = cfg.avisPanelMessageId ? await client.channels.fetch(cfg.avisPanelMessageId).catch(() => null) : null;
    if (known?.isThread() && known.parentId === ch.id) {
      await updateForumPost(ch as unknown as ForumLike, known as unknown as ThreadLike, { payload: { embeds: [embed] }, tags: ["Statistiques"] });
      return;
    }
    const t = await createForumPost(ch as unknown as ForumLike, { name: "⭐ Avis clients — statistiques", message: { embeds: [embed] }, tags: ["Statistiques"] }).catch(() => null);
    if (t) await db.config.update({ where: { id: cfg.id }, data: { avisChannel: ch.id, avisPanelMessageId: t.id } }).catch(() => {});
    return;
  }

  const { _panelId, ...payload } = await buildPanel("avis", ch.id); void _panelId;
  const sameChannelAsBefore = cfg.avisChannel === ch.id;
  let toReplace: { delete(): Promise<unknown>; unpin?(): Promise<unknown> } | null = null;
  if (sameChannelAsBefore && cfg.avisPanelMessageId) {
    const msg = await ch.messages.fetch(cfg.avisPanelMessageId).catch(() => null);
    if (msg) {
      try { await msg.edit(payload); return; }
      catch { toReplace = msg; }      // ancien panel (embed) → nouvelle mise en page : on republie, puis on retire l'ancien
    }
  }
  const msg = await ch.send(payload).catch(() => null);
  if (!msg) return;
  await msg.pin().catch(() => {});
  await db.config.update({ where: { id: cfg.id }, data: { avisChannel: ch.id, avisPanelMessageId: msg.id } }).catch(() => {});
  if (toReplace) await toReplace.delete().catch(() => {});
}

/** Poste un avis individuel dans le salon public, sous le panel de stats. */
export async function postAvisPublicly(
  client:      Client,
  opts: { auteur: string; note: number; commentaire: string | null; ticketNum: number | null; source?: string; verified?: boolean },
): Promise<void> {
  const cfg = await db.config.findFirst();
  const ch  = findAvisChannel(client, cfg?.avisChannel);
  if (!ch) return;

  const embed = new EmbedBuilder()
    .setColor(opts.note >= 4 ? COLORS.green : opts.note >= 3 ? COLORS.gold : COLORS.red)
    .setDescription(
      `${"⭐".repeat(opts.note)}${"☆".repeat(5 - opts.note)} — **${opts.auteur}**\n` +
      (opts.commentaire ? `*"${opts.commentaire}"*` : "*(sans commentaire)*")
    )
    .setFooter({ text: opts.ticketNum ? `Demande #${String(opts.ticketNum).padStart(4, "0")}` : "Avis client" })
    .setTimestamp();

  if (ch.type === ChannelType.GuildForum) {
    // Forum : chaque avis = un post, étiquettes = note + origine (Discord / site)
    await createForumPost(ch as unknown as ForumLike, {
      name: `${"⭐".repeat(opts.note)} ${opts.auteur}`, message: { embeds: [embed] },
      tags: avisTagNames({ note: opts.note, source: opts.source ?? "discord" }),
    }).catch((e) => console.error("[AVIS] post de forum impossible :", e instanceof Error ? e.message : e));
  } else {
    // Salon texte : carte moderne (origine « site » ou « Discord » indiquée) ; embed classique si Discord la refuse
    const card = v2(avisCardLayout({ note: opts.note, auteur: opts.auteur, texte: opts.commentaire, source: opts.source ?? "discord", verified: opts.verified, ticketNum: opts.ticketNum }));
    const sent = fitsV2(card) ? await ch.send(card as never).then(() => true).catch(() => false) : false;
    if (!sent) await ch.send({ embeds: [embed] }).catch(() => {});
  }
  await refreshAvisPanel(client);
}

export function buildAvisRow(ticketId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:note:${ticketId}`).setLabel("Noter cette commande").setEmoji("⭐").setStyle(ButtonStyle.Secondary),
  );
}

export async function handleAvisButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}:note:`)) return false;
  const ticketId = i.customId.split(":")[2]!;

  const ticket = await db.ticket.findUnique({ where: { id: ticketId } });
  if (!ticket) { await i.reply({ embeds: [em.err("Ticket introuvable.")], flags: MessageFlags.Ephemeral }); return true; }
  if (ticket.creatorId !== i.user.id) { await i.reply({ embeds: [em.err("Seul le client de cette commande peut la noter.")], flags: MessageFlags.Ephemeral }); return true; }

  const existing = await db.avis.findUnique({ where: { ticketId } });
  if (existing) { await i.reply({ embeds: [em.warn("Tu as déjà noté cette commande, merci ! 🙏")], flags: MessageFlags.Ephemeral }); return true; }

  const stars = new ActionRowBuilder<ButtonBuilder>().addComponents(
    [1, 2, 3, 4, 5].map(n =>
      new ButtonBuilder().setCustomId(`${PREFIX}:star:${ticketId}:${n}`).setLabel("⭐".repeat(n)).setStyle(ButtonStyle.Secondary),
    ),
  );
  await i.reply({ embeds: [em.info("⭐ Note ta commande", "Combien d'étoiles tu donnes à ce service ?")], components: [stars], flags: MessageFlags.Ephemeral });
  return true;
}

export async function handleAvisStarButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}:star:`)) return false;
  const [, , ticketId, noteStr] = i.customId.split(":");
  const note = Number(noteStr);

  const modal = new ModalBuilder().setCustomId(`${PREFIX}modal:${ticketId}:${note}`).setTitle(`Note : ${"⭐".repeat(note)}`);
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder().setCustomId("commentaire").setLabel("Un commentaire ? (optionnel)").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(400),
    ),
  );
  await i.showModal(modal);
  return true;
}

export async function handleAvisModal(i: ModalSubmitInteraction): Promise<boolean> {
  if (!i.customId.startsWith(`${PREFIX}modal:`)) return false;
  const [, ticketId, noteStr] = i.customId.split(":");
  const note = Number(noteStr);
  const commentaire = i.fields.getTextInputValue("commentaire") || null;

  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const ticket = await db.ticket.findUnique({ where: { id: ticketId } });
  if (!ticket) { await i.editReply({ embeds: [em.err("Ticket introuvable.")] }); return true; }

  // Un avis n'est jamais publié automatiquement : il arrive "pending" et attend la modération du staff.
  let created: { id: string } | null = null;
  try {
    created = await db.avis.create({ data: { ticketId: ticketId!, userId: i.user.id, note, commentaire, status: "pending" } });
  } catch (e) {
    console.error("[AVIS] sauvegarde échouée", e);
    await i.editReply({ embeds: [em.err("Ton avis n'a pas pu être enregistré (il a peut-être déjà été envoyé). Réessaie plus tard ou contacte le staff.")] });
    return true;
  }
  await i.editReply({ embeds: [em.ok(`Merci pour ta note ${"⭐".repeat(note)} ! Ton avis sera publié après vérification par l'équipe. 🙏`)] });

  try {
    const { logAudit }     = await import("../studio/notify.js");
    const { notifyStudio } = await import("../studio/notify.js");
    const { avisModerationRow } = await import("./avis.js");
    await logAudit({ action: "avis.soumis", objetType: "avis", objetId: created!.id, auteur: i.user.id, details: `${note}/5` });
    await notifyStudio(i.client, "avis", {
      title: `⭐ Nouvel avis à modérer — ${"⭐".repeat(note)}${"☆".repeat(5 - note)}`,
      description: `Demande #${String(ticket.number).padStart(4, "0")} — par <@${i.user.id}>\nÀ approuver ou refuser depuis le panel admin du site ou avec \`/avis approuver\`.`,
      fields: commentaire ? [{ name: "Commentaire", value: commentaire.slice(0, 900), inline: false }] : [],
      dedupeKey: created!.id,
      components: [avisModerationRow(created!.id)],
    });
  } catch { /* la confirmation est déjà envoyée au client */ }

  return true;
}
