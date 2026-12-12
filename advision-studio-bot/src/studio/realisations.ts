// ═══════════════════════════════════════════════════════════════════════════════
// studio/realisations.ts — Réalisations : UNE seule logique pour Discord, dashboard et SITE
//
// Source de vérité = base Neon. Le FORUM Discord « réalisations » en est le MIROIR (un post par réalisation) :
//   • création (commande /realisation ou admin du site)          → post créé dans le forum (étiquette = type)
//   • modification (titre, vidéo…)                                → post et titre mis à jour
//   • masquée                                                     → post supprimé ; ré-affichée → ré-publié
//   • suppression                                                 → post supprimé
// Le site lit la même base via GET /api/public/realisations : tout ce qui est fait sur Discord apparaît sur le site.
// Une erreur Discord ne fait JAMAIS échouer l'opération en base (le résultat indique « discord »).
// ═══════════════════════════════════════════════════════════════════════════════
import { ChannelType, EmbedBuilder, type Client, type ForumChannel, type TextChannel } from "discord.js";
import type { Realisation } from "@prisma/client";
import { db } from "../services/database.js";
import { COLORS, BOT_LOGO } from "../utils/helpers.js";
import { logAudit } from "./notify.js";
import { getSettings } from "./settings.js";
import { clearPublicCache } from "../services/siteAuth.js";
import { createForumPost, updateForumPost, type ForumLike, type ThreadLike } from "../services/forumPosts.js";
import { realisationTagNames } from "../services/forumPosts.js";
import { channelNameMatches, isTextLikeType } from "../utils/channelName.js";
import { CHANNEL_KEYWORDS } from "./channelRegistry.js";
import { serviceLabelMap } from "./catalog.js";

/** Types HISTORIQUES : conservés pour afficher les anciennes réalisations (jamais proposés pour une nouvelle). */
export const REALISATION_TYPES = [
  { name: "Publicité produit",       value: "produit"  },
  { name: "Publicité de marque",     value: "marque"   },
  { name: "Vidéo promotionnelle",    value: "promo"    },
  { name: "Concept créatif",         value: "concept"  },
  { name: "Format réseaux sociaux",  value: "social"   },
  { name: "Autre",                   value: "autre"    },
] as const;

/** Types proposés pour une NOUVELLE réalisation : les deux services du studio. */
export const REALISATION_TYPES_ACTIVE = [
  { name: "Montage vidéo",                value: "svc:montage" },
  { name: "Création de serveur Discord",  value: "svc:discord" },
] as const;
export const TYPE_LABEL: Record<string, string> = Object.fromEntries([...REALISATION_TYPES, ...REALISATION_TYPES_ACTIVE].map(t => [t.value, t.name]));
export const isHttps = (u: string | null | undefined): u is string => !!u && /^https:\/\/\S+$/i.test(u);

export type DiscordSync = "posted" | "updated" | "removed" | "none" | "failed";

export type RealisationsTarget = { channel: ForumChannel | TextChannel; kind: "forum" | "text"; via: string };

/**
 * Où publier ? Dans l'ordre : réglage du panel admin → REALISATIONS_CHANNEL_ID → FORUM dont le nom contient « réalisations »
 * → salon texte portant ce nom. Un forum est toujours préféré : chaque réalisation y devient un post (fil) avec son titre
 * et une étiquette par type.
 */
export async function resolveRealisationsTarget(client: Client): Promise<RealisationsTarget | null> {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const wrap = (ch: unknown, via: string): RealisationsTarget | null => {
    const c = ch as { type?: ChannelType } | null | undefined;
    if (c?.type === ChannelType.GuildForum) return { channel: ch as ForumChannel, kind: "forum", via };
    if (c && c.type !== undefined && isTextLikeType(c.type)) return { channel: ch as TextChannel, kind: "text", via };
    return null;
  };
  const byId = async (id: string | null | undefined, via: string) => (id ? wrap(await client.channels.fetch(id).catch(() => null), via) : null);

  const st = await getSettings();
  const direct = (await byId(st.realisationsChannelId, "réglage du panel admin")) ?? (await byId(process.env["REALISATIONS_CHANNEL_ID"], "variable REALISATIONS_CHANNEL_ID"));
  if (direct) return direct;

  const re = (n: string) => channelNameMatches(n, ...CHANNEL_KEYWORDS.realisations);
  const forum = guild?.channels.cache.find(c => c.type === ChannelType.GuildForum && re(c.name));
  if (forum) return wrap(forum, `forum détecté (#${forum.name})`);
  const text = guild?.channels.cache.find(c => isTextLikeType(c.type) && re(c.name));
  return text ? wrap(text, `salon texte détecté (#${text.name})`) : null;
}

export function buildRealisationEmbed(r: Pick<Realisation, "titre" | "description" | "marque" | "type" | "format" | "duree" | "videoUrl" | "imageUrl" | "origine"> & Partial<Pick<Realisation, "clientNom" | "inviteUrl" | "features" | "realiseAt" | "categorie">>): EmbedBuilder {
  const e = new EmbedBuilder()
    .setColor(COLORS.green)
    .setAuthor({ name: r.type === "svc:discord" ? "💬 AdVision Studio — Création de serveur Discord" : "🎬 AdVision Studio — Montage vidéo", iconURL: BOT_LOGO })
    .setTitle(r.titre.slice(0, 256))
    .setDescription((r.description ?? "").slice(0, 3000) || null)
    .addFields({ name: "🎞️ Type", value: TYPE_LABEL[r.type] ?? "Autre", inline: true })
    .setFooter({ text: "AdVision Studio • Your story, edited. Your community, built." })
    .setTimestamp();
  // Seules les informations adaptées au type sont affichées (aucun champ vidéo pour un serveur Discord, et inversement).
  if (r.type === "svc:discord") {
    let feats: string[] = []; try { const a = JSON.parse(r.features ?? "[]"); if (Array.isArray(a)) feats = a.filter((x): x is string => typeof x === "string"); } catch { /* ignoré */ }
    if (feats.length) e.addFields({ name: "⚙️ Fonctionnalités", value: feats.map(f => `• ${f}`).join("\n").slice(0, 1000) });
    if (isHttps(r.inviteUrl)) e.addFields({ name: "🔗 Rejoindre le serveur", value: r.inviteUrl });
  } else {
    if (r.categorie) e.addFields({ name: "🏷️ Catégorie", value: r.categorie.slice(0, 60), inline: true });
    if (r.clientNom) e.addFields({ name: "👤 Client", value: r.clientNom.slice(0, 120), inline: true });
    if (r.videoUrl) e.addFields({ name: "▶️ Voir le montage", value: r.videoUrl.slice(0, 500) });
  }
  if (r.marque && r.type !== "svc:montage" && r.type !== "svc:discord") e.addFields({ name: "🏷️ Marque", value: r.marque.slice(0, 200), inline: true });   // anciennes réalisations uniquement
  if (isHttps(r.imageUrl)) e.setImage(r.imageUrl);
  return e;
}

/** Retire le miroir Discord : fil de forum supprimé, ou message supprimé dans un salon texte. */
async function removeMirror(client: Client, r: Realisation): Promise<boolean> {
  if (!r.discordChannelId) return true;
  try {
    const ch = await client.channels.fetch(r.discordChannelId).catch(() => null);
    if (!ch) return true;                                               // déjà supprimé à la main : OK
    if (ch.isThread()) { await ch.delete("Réalisation retirée").catch(() => {}); return true; }
    if (ch.isTextBased() && !ch.isDMBased() && r.discordMessageId) await ch.messages.delete(r.discordMessageId).catch(() => {});
    return true;
  } catch { return false; }
}

/**
 * Aligne Discord sur l'état en base. `post` : autorise la première publication
 * (false = on ne fait que modifier/retirer ce qui existe déjà).
 */
export async function syncRealisationToDiscord(client: Client, id: string, post: boolean): Promise<{ realisation: Realisation | null; discord: DiscordSync }> {
  const r = await db.realisation.findUnique({ where: { id } });
  if (!r) return { realisation: null, discord: "none" };
  try {
    if (!r.published) {
      if (!r.discordChannelId) return { realisation: r, discord: "none" };
      await removeMirror(client, r);
      const u = await db.realisation.update({ where: { id }, data: { discordChannelId: null, discordMessageId: null } });
      return { realisation: u, discord: "removed" };
    }

    const embed = buildRealisationEmbed(r);

    // 1) Le miroir existe déjà → on le met à jour
    if (r.discordChannelId) {
      const ch = await client.channels.fetch(r.discordChannelId).catch(() => null);
      if (ch?.isThread()) {                                             // post de forum : titre, contenu ET étiquettes
        const parent = ch.parent?.type === ChannelType.GuildForum ? (ch.parent as ForumChannel) : null;
        await updateForumPost(parent as unknown as ForumLike | null, ch as unknown as ThreadLike, { name: r.titre, payload: { embeds: [embed] }, tags: realisationTagNames(r, await serviceLabelMap()) });
        return { realisation: r, discord: "updated" };
      }
      if (ch?.isTextBased() && !ch.isDMBased() && r.discordMessageId) {   // message d'un salon texte
        const msg = await ch.messages.fetch(r.discordMessageId).catch(() => null);
        if (msg) { await msg.edit({ embeds: [embed] }); return { realisation: r, discord: "updated" }; }
      }
      // supprimé à la main dans Discord : on republie seulement si autorisé
    }
    if (!post) return { realisation: r, discord: "none" };

    // 2) Première publication
    const target = await resolveRealisationsTarget(client);
    if (!target) return { realisation: r, discord: "failed" };
    if (target.kind === "forum") {
      const forum = target.channel as ForumChannel;
      const thread = await createForumPost(forum as unknown as ForumLike, {
        name: r.titre, message: { embeds: [embed], allowedMentions: { parse: [] } }, tags: realisationTagNames(r, await serviceLabelMap()), reason: "Nouvelle réalisation AdVision Studio",
      });
      const u = await db.realisation.update({ where: { id }, data: { discordChannelId: thread.id, discordMessageId: thread.id } });
      return { realisation: u, discord: "posted" };
    }
    const sent = await (target.channel as TextChannel).send({ embeds: [embed], allowedMentions: { parse: [] } });
    const u = await db.realisation.update({ where: { id }, data: { discordChannelId: target.channel.id, discordMessageId: sent.id } });
    return { realisation: u, discord: "posted" };
  } catch (e) {
    console.error("[REALISATION] synchro Discord échouée :", e instanceof Error ? e.message : e);
    return { realisation: r, discord: "failed" };
  }
}

export type RealisationData = Partial<Pick<Realisation, "titre" | "description" | "marque" | "type" | "format" | "duree" | "videoUrl" | "imageUrl" | "featured" | "published" | "origine" | "ordre" | "categorie" | "clientNom" | "previewUrl" | "realiseAt" | "inviteUrl" | "extra">> & { gallery?: string; features?: string };

export async function createRealisation(client: Client, data: RealisationData & { titre: string }, o: { source: "discord" | "site" | "dashboard"; authorId?: string | null; postToDiscord?: boolean; by: string }) {
  const r = await db.realisation.create({ data: { ...data, source: o.source, authorId: o.authorId ?? null } });
  await logAudit({ action: "realisation.creee", objetType: "realisation", objetId: r.id, auteur: o.by, details: `${r.titre} (via ${o.source})` });
  const sync = o.postToDiscord === false || !r.published ? { realisation: r, discord: "none" as DiscordSync } : await syncRealisationToDiscord(client, r.id, true);
  clearPublicCache();
  return { realisation: sync.realisation ?? r, discord: sync.discord };
}

/** `repost` : si la réalisation redevient visible et n'a plus de message, la republier. */
export async function updateRealisation(client: Client, id: string, data: RealisationData, o: { by: string; repost?: boolean }) {
  const r = await db.realisation.update({ where: { id }, data });
  await logAudit({ action: "realisation.modifiee", objetType: "realisation", objetId: id, auteur: o.by, details: Object.keys(data).join(", ") });
  const sync = await syncRealisationToDiscord(client, id, !!o.repost);
  clearPublicCache();
  return { realisation: sync.realisation ?? r, discord: sync.discord };
}

export async function deleteRealisation(client: Client, id: string, by: string): Promise<boolean> {
  const r = await db.realisation.findUnique({ where: { id } });
  if (!r) return false;
  await removeMirror(client, r);
  await db.realisation.delete({ where: { id } });
  clearPublicCache();
  await logAudit({ action: "realisation.supprimee", objetType: "realisation", objetId: id, auteur: by, details: r.titre });
  return true;
}
