// ═══════════════════════════════════════════════════════════════════════════════
// services/forumPosts.ts — UNE seule façon de publier dans un forum Discord, avec ÉTIQUETTES, pour tous les panels
//   (réalisations, panels du studio, absences, avis, prise de service…). Testé dans forumPosts.test.ts (faux forums).
//
//  • ensureTagIds    : retrouve (insensible à la casse) ou CRÉE les étiquettes demandées (≤ 20 caractères, ≤ 20 par forum,
//                      ≤ 5 par post) ; ne lève jamais d'exception (sans « Gérer le salon », on publie sans la nouvelle étiquette)
//  • createForumPost : crée le post ; si le forum EXIGE une étiquette et qu'aucune n'a pu être créée, réessaie avec une existante
//  • updateForumPost : modifie titre / contenu / étiquettes, désarchive pour modifier, peut archiver + verrouiller (post terminé)
//  • sendOrPost      : envoie dans un salon texte OU crée un post si le salon est un forum
// ═══════════════════════════════════════════════════════════════════════════════

export const CHANNEL_TEXT = 0;
export const CHANNEL_ANNOUNCEMENT = 5;
export const CHANNEL_FORUM = 15;

export const TAG_NAME_MAX = 20;
export const FORUM_TAGS_MAX = 20;
export const POST_TAGS_MAX = 5;

export interface TagLike { id: string; name: string }

export interface ThreadLike {
  id: string;
  name: string;
  archived: boolean | null;
  setArchived(v: boolean): Promise<unknown>;
  setLocked(v: boolean): Promise<unknown>;
  setName(n: string): Promise<unknown>;
  setAppliedTags(ids: string[]): Promise<unknown>;
  fetchStarterMessage(): Promise<{ edit(p: unknown): Promise<unknown> } | null>;
}

export interface ForumLike {
  id: string;
  availableTags: TagLike[];
  setAvailableTags(tags: unknown[]): Promise<unknown>;
  threads: { create(o: Record<string, unknown>): Promise<ThreadLike> };
}

export interface TextLike { send(p: unknown): Promise<{ id: string }> }

/** Noms nettoyés : ≤ 20 caractères, sans doublon — la casse ne compte pas (Discord refuse « a » et « A » comme deux étiquettes). */
const clean = (names: string[]): string[] => {
  const seen = new Set<string>(); const out: string[] = [];
  for (const raw of names) {
    const n = raw.trim().slice(0, TAG_NAME_MAX);
    if (n && !seen.has(n.toLowerCase())) { seen.add(n.toLowerCase()); out.push(n); }
  }
  return out;
};

/** Retrouve ou crée les étiquettes ; renvoie les identifiants (jamais plus de 5). Ne lève jamais d'exception. */
export async function ensureTagIds(forum: ForumLike, names: string[]): Promise<string[]> {
  const wanted = clean(names);
  const find = (n: string) => forum.availableTags.find((t) => t.name.toLowerCase() === n.toLowerCase());
  const missing = wanted.filter((n) => !find(n));
  const room = FORUM_TAGS_MAX - forum.availableTags.length;
  if (missing.length && room > 0) {
    try { await forum.setAvailableTags([...forum.availableTags, ...missing.slice(0, room).map((name) => ({ name }))]); }
    catch { /* permission « Gérer le salon » manquante : on continue avec les étiquettes existantes */ }
  }
  return wanted.map((n) => find(n)?.id).filter((x): x is string => !!x).slice(0, POST_TAGS_MAX);
}

export async function createForumPost(
  forum: ForumLike,
  o: { name: string; message: unknown; tags: string[]; reason?: string },
): Promise<ThreadLike> {
  const ids = await ensureTagIds(forum, o.tags);
  const base = { name: o.name.slice(0, 100), message: o.message, reason: o.reason ?? "Publication AdVision Studio" };
  try {
    return await forum.threads.create({ ...base, appliedTags: ids });
  } catch (e) {
    const fallback = forum.availableTags[0];
    if (ids.length === 0 && fallback) return forum.threads.create({ ...base, appliedTags: [fallback.id] });   // forum qui exige une étiquette
    throw e;
  }
}

export async function updateForumPost(
  forum: ForumLike | null,
  thread: ThreadLike,
  o: { name?: string; payload?: unknown; tags?: string[]; archive?: boolean },
): Promise<void> {
  if (thread.archived) await thread.setArchived(false).catch(() => {});             // un post archivé ne peut pas être modifié
  if (o.payload) { const starter = await thread.fetchStarterMessage().catch(() => null); await starter?.edit(o.payload).catch(() => {}); }
  if (o.name && thread.name !== o.name.slice(0, 100)) await thread.setName(o.name.slice(0, 100)).catch(() => {});
  if (o.tags && forum) { const ids = await ensureTagIds(forum, o.tags); if (ids.length) await thread.setAppliedTags(ids).catch(() => {}); }
  if (o.archive) { await thread.setLocked(true).catch(() => {}); await thread.setArchived(true).catch(() => {}); }
}

/** Salon texte → message ; forum → post étiqueté. `kind` indique ce qui a été fait. */
export async function sendOrPost(
  channel: { type: number } & Partial<TextLike> & Partial<ForumLike>,
  payload: unknown,
  o: { title: string; tags: string[] },
): Promise<{ channelId: string; messageId: string; kind: "forum" | "text" }> {
  if (channel.type === CHANNEL_FORUM) {
    const t = await createForumPost(channel as ForumLike, { name: o.title, message: payload, tags: o.tags });
    return { channelId: t.id, messageId: t.id, kind: "forum" };     // l'identifiant du post = celui de son premier message
  }
  if (!channel.send) throw new Error("Salon non compatible.");
  const m = await channel.send(payload);
  return { channelId: (channel as { id?: string }).id ?? "", messageId: m.id, kind: "text" };
}

export interface PanelTarget {
  id: string;
  type: number;
  send?: (p: unknown) => Promise<{ id: string }>;
  isThread?: () => boolean;
  parent?: unknown;
}

/**
 * Publie un panel où qu'on lui dise : salon texte → message ; FORUM → nouveau post étiqueté ; POST de forum → message dans ce post
 * (dont les étiquettes sont mises à jour). Renvoie null si la cible n'est pas utilisable. Peut lever une exception Discord (permissions).
 */
export async function postPanelAnywhere(
  target: PanelTarget | null | undefined,
  payload: unknown,
  o: { title: string; tags: string[] },
): Promise<{ channelId: string; messageId: string; where: "forum" | "post" | "text" } | null> {
  if (!target) return null;
  if (target.type === CHANNEL_FORUM) {
    const r = await sendOrPost(target as unknown as Parameters<typeof sendOrPost>[0], payload, o);
    return { channelId: r.channelId, messageId: r.messageId, where: "forum" };
  }
  const parent = target.parent as (ForumLike & { type?: number }) | null | undefined;
  if (target.isThread?.() && parent?.type === CHANNEL_FORUM && target.send) {
    const m = await target.send(payload);
    await updateForumPost(parent, target as unknown as ThreadLike, { tags: o.tags });
    return { channelId: target.id, messageId: m.id, where: "post" };
  }
  if ((target.type === CHANNEL_TEXT || target.type === CHANNEL_ANNOUNCEMENT) && target.send) {
    const m = await target.send(payload);
    return { channelId: target.id, messageId: m.id, where: "text" };
  }
  return null;
}

// ───────── (ex src/services/absencePosts.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// services/absencePosts.ts — Titre et ÉTIQUETTES des posts d'absence (pures, testées dans security.test.ts)
// Le motif et le commentaire ne sont JAMAIS publiés (ils restent réservés aux responsables).

export const ABSENCE_STATUT_TAG: Record<string, string> = {
  en_attente: "En attente", acceptee: "Acceptée", refusee: "Refusée", prise_en_compte: "Prise en compte",
};

export interface AbsenceLike { statut: string; terminee: boolean; dateDebut: Date; dateRetourPrevue: Date }

/** Étiquettes : statut (ou « Terminée ») + durée. */
export function absenceTagNames(a: AbsenceLike): string[] {
  const days = Math.max(1, Math.round((a.dateRetourPrevue.getTime() - a.dateDebut.getTime()) / 86_400_000) + 1);
  const duration = days <= 7 ? "1 semaine max" : days <= 31 ? "1 à 4 semaines" : "Plus d'un mois";
  return [a.terminee ? "Terminée" : (ABSENCE_STATUT_TAG[a.statut] ?? "En attente"), duration];
}

const fmt = (d: Date): string => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
export const absencePostName = (displayName: string, a: Pick<AbsenceLike, "dateRetourPrevue">): string =>
  `🌴 ${displayName.slice(0, 60)} — retour le ${fmt(a.dateRetourPrevue)}`;

// ───────── (ex src/services/postTags.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// services/postTags.ts — Étiquettes des posts de forum pour chaque type de contenu (pures, testées dans security.test.ts)
// Règle : TOUS les posts publiés par le bot dans un forum portent des étiquettes, quel que soit le panel.

export const REALISATION_TYPE_LABEL: Record<string, string> = {
  produit: "Publicité produit", marque: "Publicité de marque", promo: "Vidéo promo",
  concept: "Concept créatif", social: "Réseaux sociaux", autre: "Autre",
};

/** Type d'une réalisation : un type historique (produit, marque…) OU un service du catalogue (« svc:<clé> »). Valeur inconnue → null. */
export function parseRealisationType(v: unknown, serviceKeys: readonly string[]): string | null {
  if (typeof v !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(REALISATION_TYPE_LABEL, v)) return v;
  const m = /^svc:([a-z][a-z0-9_]{1,29})$/.exec(v);
  return m && serviceKeys.includes(m[1]!) ? v : null;
}

export function realisationTagNames(r: { type: string; origine: string; featured?: boolean }, serviceLabels: Record<string, string> = {}): string[] {
  return [
    REALISATION_TYPE_LABEL[r.type] ?? (r.type.startsWith("svc:") ? serviceLabels[r.type.slice(4)] : undefined) ?? "Autre",
    r.origine === "client" ? "Projet client" : "Démonstration",
    ...(r.featured ? ["En vedette"] : []),
  ];
}

export function avisTagNames(a: { note: number; source: string }): string[] {
  const n = Math.min(5, Math.max(1, Math.round(a.note)));
  return [`${n} étoile${n > 1 ? "s" : ""}`, a.source === "site" ? "Avis du site" : "Avis Discord"];
}

export const SERVICE_PANEL_TAGS = ["Prise de service", "Panel"];
