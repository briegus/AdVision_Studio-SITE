// ═══════════════════════════════════════════════════════════════════════════════
// studio/absences.ts — Chaque absence du staff = UN POST dans le forum « absences », avec des ÉTIQUETTES (statut + durée)
//   déclarée → post créé · statut changé → étiquette mise à jour · terminée → étiquette « Terminée », post verrouillé et archivé
// Le motif et le commentaire ne sont JAMAIS publiés. Si aucun forum n'est trouvé, rien ne change (les notifications existantes restent).
// Ne lève jamais d'exception : une erreur Discord ne doit pas empêcher d'enregistrer ou de modifier une absence.
// ═══════════════════════════════════════════════════════════════════════════════
import { ChannelType, type Client, type ForumChannel, type ThreadChannel } from "discord.js";
import { db } from "../services/database.js";
import { COLORS } from "../utils/helpers.js";
import { getSettings } from "./settings.js";
import { absencePostName, absenceTagNames, ABSENCE_STATUT_TAG } from "../services/forumPosts.js";
import { createForumPost, updateForumPost, type ForumLike, type ThreadLike } from "../services/forumPosts.js";
import { channelNameMatches } from "../utils/channelName.js";
import { CHANNEL_KEYWORDS } from "./channelRegistry.js";

/** Forum des absences : réglage du panel admin → forum dont le nom contient « absence ». */
export async function resolveAbsencesForum(client: Client): Promise<ForumChannel | null> {
  const st = await getSettings();
  if (st.absencesChannelId) {
    const ch = await client.channels.fetch(st.absencesChannelId).catch(() => null);
    if (ch?.type === ChannelType.GuildForum) return ch;
  }
  const g = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const f = g?.channels.cache.find((c) => c.type === ChannelType.GuildForum && channelNameMatches(c.name, ...CHANNEL_KEYWORDS.absences));
  return f?.type === ChannelType.GuildForum ? f : null;
}

export async function syncAbsencePost(client: Client, id: string): Promise<"created" | "updated" | "archived" | "none"> {
  try {
    const a = await db.absence.findUnique({ where: { id } });
    if (!a) return "none";
    const forum = await resolveAbsencesForum(client);
    if (!forum) return "none";

    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    const member = await guild?.members.fetch(a.userId).catch(() => null);
    const name = absencePostName(member?.displayName ?? "Membre", a);
    const tags = absenceTagNames(a);
    const payload = {
      allowedMentions: { parse: [] as never[] },
      embeds: [{
        title: "🌴 Absence", color: COLORS.gold, timestamp: new Date().toISOString(),
        fields: [
          { name: "Membre", value: `<@${a.userId}>`, inline: true },
          { name: "Statut", value: a.terminee ? "Terminée" : (ABSENCE_STATUT_TAG[a.statut] ?? a.statut), inline: true },
          { name: "Période", value: `<t:${Math.floor(a.dateDebut.getTime() / 1000)}:D> → <t:${Math.floor(a.dateRetourPrevue.getTime() / 1000)}:D>`, inline: false },
        ],
        footer: { text: "Le motif reste réservé aux responsables" },
      }],
    };

    if (a.threadId) {
      const th = await client.channels.fetch(a.threadId).catch(() => null);
      if (th?.isThread()) {
        await updateForumPost(forum as unknown as ForumLike, th as unknown as ThreadLike, { name, payload, tags, archive: a.terminee });
        return a.terminee ? "archived" : "updated";
      }
      // post supprimé à la main : on le recrée seulement si l'absence est encore en cours
    }
    if (a.terminee) return "none";
    const thread = await createForumPost(forum as unknown as ForumLike, { name, message: payload, tags, reason: "Absence déclarée" }) as unknown as ThreadChannel;
    await db.absence.update({ where: { id }, data: { threadId: thread.id } });
    return "created";
  } catch (e) {
    console.error("[ABSENCE] synchro du post impossible :", e instanceof Error ? e.message : e);
    return "none";
  }
}

/** Marque terminées les absences dont la date de retour est dépassée (et archive leur post). Appelé toutes les heures. */
export async function closeExpiredAbsences(client: Client): Promise<number> {
  const limit = new Date(Date.now() - 24 * 3_600_000);   // 1 jour de grâce après la date de retour
  const rows = await db.absence.findMany({ where: { terminee: false, dateRetourPrevue: { lt: limit } }, take: 50, select: { id: true, dateRetourPrevue: true } });
  for (const r of rows) {
    await db.absence.update({ where: { id: r.id }, data: { terminee: true, dateRetourReel: r.dateRetourPrevue } });
    await syncAbsencePost(client, r.id);
  }
  return rows.length;
}
