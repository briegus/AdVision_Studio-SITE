// studio/serverCore.ts — Serveurs Discord clients : logique PURE (validation, référence, historique). Testée dans tests/news.test.ts.
/** Lien https sans identifiants, ≤ 2000 caractères ; sinon null. */


// ═════ fusionné depuis src/studio/vimeo.ts (limite de 100 fichiers GitHub) ═════
// studio/vimeo.ts — Miniature Vimeo via oEmbed (côté serveur, 4 s max, jamais bloquant : null en cas d'échec → couverture manuelle).


// ═════ fusionné depuis src/studio/realisationCore.ts (limite de 100 fichiers GitHub) ═════
// studio/realisationCore.ts — Réalisations typées (montage vidéo / création Discord) : logique PURE, testée dans tests/news.test.ts.
export type VideoInfo = { provider: "youtube" | "vimeo" | "file" | "other"; embedUrl: string | null; thumbnailUrl: string | null };
const YT_ID = /^[\w-]{11}$/;
/** Reconnaît YouTube, Vimeo et les fichiers vidéo directs ; tout autre lien https reste valide (ouvert dans un nouvel onglet, sans lecteur intégré). */
export function parseVideoUrl(raw: string | null | undefined): VideoInfo | null {
  const s = httpsUrl(raw); if (!s) return null;
  const u = new URL(s); const host = u.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const id = host === "youtu.be" ? u.pathname.slice(1).split("/")[0] : u.pathname === "/watch" ? u.searchParams.get("v") : /^\/(embed|shorts|live)\//.test(u.pathname) ? u.pathname.split("/")[2] : null;
    if (id && YT_ID.test(id)) return { provider: "youtube", embedUrl: `https://www.youtube-nocookie.com/embed/${id}`, thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
    return { provider: "other", embedUrl: null, thumbnailUrl: null };
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = /\/(?:video\/)?(\d{6,12})(?:\/([0-9a-f]{8,12}))?\/?$/.exec(u.pathname);
    if (m) return { provider: "vimeo", embedUrl: `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ""}`, thumbnailUrl: null };   // miniature : oEmbed côté bot (fetchVimeoThumbnail)
    return { provider: "other", embedUrl: null, thumbnailUrl: null };
  }
  if (/\.(mp4|webm|ogg)$/i.test(u.pathname)) return { provider: "file", embedUrl: s, thumbnailUrl: null };
  return { provider: "other", embedUrl: null, thumbnailUrl: null };
}

export const MONTAGE_CATEGORIES = ["youtube", "court", "clip", "gaming", "corporate", "reseaux", "autre"] as const;
export type RealisationExtras = { categorie: string | null; clientNom: string | null; previewUrl: string | null; gallery: string[]; realiseAt: Date | null; inviteUrl: string | null; features: string[]; extra: string | null };

/** Normalise les champs propres au type. Les champs d'un autre type sont forcés à vide (« uniquement les informations adaptées à son type »). */
export function normalizeExtras(type: string, b: Record<string, unknown>, o: { requireMedia: boolean }): { ok: true; data: Partial<RealisationExtras> & { videoUrl?: string | null } } | { ok: false; errors: string[] } {
  const errors: string[] = []; const d: Partial<RealisationExtras> & { videoUrl?: string | null } = {};
  const has = (k: string) => k in b;
  if (has("clientNom")) d.clientNom = str(b["clientNom"], 120);
  if (has("realiseAt")) { if (!b["realiseAt"]) d.realiseAt = null; else { const t = new Date(String(b["realiseAt"])); if (isNaN(+t) || +t > Date.now() + 366 * 86_400_000) errors.push("Date de réalisation invalide."); else d.realiseAt = t; } }
  if (has("gallery")) {
    const raw = Array.isArray(b["gallery"]) ? b["gallery"] : [];
    const urls = raw.map(httpsUrl); if (urls.some(u => !u)) errors.push("Images supplémentaires : liens https valides requis."); else d.gallery = (urls as string[]).slice(0, 12);
  }
  if (type === "svc:montage") {
    if (has("categorie")) { const c = str(b["categorie"], 40); if (c && !MONTAGE_CATEGORIES.includes(c as never)) errors.push("Catégorie de montage inconnue."); else d.categorie = c; }
    if (has("videoUrl")) { if (b["videoUrl"] && !parseVideoUrl(String(b["videoUrl"]))) errors.push("Lien de la vidéo finale : lien https valide requis."); else d.videoUrl = b["videoUrl"] ? httpsUrl(b["videoUrl"]) : null; }
    else if (o.requireMedia) errors.push("Lien de la vidéo finale requis pour un montage.");
    if (has("previewUrl")) { if (b["previewUrl"] && !httpsUrl(b["previewUrl"])) errors.push("Lien de prévisualisation invalide."); else d.previewUrl = b["previewUrl"] ? httpsUrl(b["previewUrl"]) : null; }
    Object.assign(d, { inviteUrl: null, features: [], extra: null });
  } else if (type === "svc:discord") {
    if (has("inviteUrl")) { const u = b["inviteUrl"] ? httpsUrl(b["inviteUrl"]) : null; if (b["inviteUrl"] && (!u || !INVITE_RE.test(u))) errors.push("Invitation : lien discord.gg/… attendu."); else d.inviteUrl = u; }
    if (has("features")) d.features = (Array.isArray(b["features"]) ? b["features"] : []).map(x => str(x, 160)).filter((x): x is string => !!x).slice(0, 20);
    if (has("extra")) d.extra = str(b["extra"], 1500);
    Object.assign(d, { videoUrl: null, previewUrl: null, categorie: null });                // aucun lien vidéo pour un serveur Discord
  }
  return errors.length ? { ok: false, errors } : { ok: true, data: d };
}
export const publicButton = (type: string): string => (type === "svc:montage" ? "Voir le montage" : type === "svc:discord" ? "Rejoindre le serveur" : "Voir");
// ═════ fin de la fusion ═════

export async function fetchVimeoThumbnail(videoUrl: string): Promise<string | null> {
  try {
    const u = new URL(videoUrl); if (!/(^|\.)vimeo\.com$/.test(u.hostname)) return null;
    const r = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(videoUrl)}`, { signal: AbortSignal.timeout(4000), redirect: "error" });
    if (!r.ok) return null;
    const j = await r.json() as { thumbnail_url?: unknown };
    return typeof j.thumbnail_url === "string" && /^https:\/\/i\.vimeocdn\.com\//.test(j.thumbnail_url) ? j.thumbnail_url : null;
  } catch { return null; }
}
// ═════ fin de la fusion ═════

export const httpsUrl = (v: unknown): string | null => {
  if (typeof v !== "string") return null; const s = v.trim();
  if (!/^https:\/\/[^\s<>"'\\]+$/i.test(s) || s.length > 2000) return null;
  try { const u = new URL(s); return u.username || u.password ? null : u.toString(); } catch { return null; }
};

export const BUILD_STATUSES = ["a_creer", "en_creation", "cree"] as const;
export const DELIVERY_STATUSES = ["non_livre", "en_livraison", "livre"] as const;
/** Invitations acceptées : discord.gg/<code>, discord.com/invite/<code>. */
export const INVITE_RE = /^https:\/\/(?:discord\.gg|(?:www\.)?discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})\/?$/;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.replace(/\u0000/g, "").trim().slice(0, max) : null);
export const parseJsonArray = <T = unknown>(s: string | null | undefined): T[] => { try { const a = JSON.parse(s ?? "[]"); return Array.isArray(a) ? a as T[] : []; } catch { return []; } };

export type ServerInput = { nom?: string; description?: string | null; logoUrl?: string | null; inviteUrl?: string | null; channelLinks?: { label: string; url: string }[];
  clientNom?: string | null; clientDiscordId?: string | null; demandeId?: string | null; projetId?: string | null; buildStatus?: string; deliveryStatus?: string; progress?: number; prestations?: string[] };

export function validateServerInput(b: Record<string, unknown>, partial: boolean): { ok: true; data: ServerInput } | { ok: false; errors: string[] } {
  const errors: string[] = []; const d: ServerInput = {}; const has = (k: string) => k in b;
  if (!partial || has("nom")) { const n = str(b["nom"], 100); if (!n) errors.push("Nom du serveur requis."); else d.nom = n; }
  if (has("description")) d.description = str(b["description"], 1000);
  for (const k of ["logoUrl"] as const) if (has(k)) { if (!b[k]) d[k] = null; else { const u = httpsUrl(b[k]); if (!u) errors.push("Logo : lien https valide requis."); else d[k] = u; } }
  if (has("inviteUrl")) { if (!b["inviteUrl"]) d.inviteUrl = null; else { const u = httpsUrl(b["inviteUrl"]); if (!u || !INVITE_RE.test(u)) errors.push("Invitation : lien discord.gg/… ou discord.com/invite/… attendu."); else d.inviteUrl = u; } }
  if (has("channelLinks")) {
    const raw = Array.isArray(b["channelLinks"]) ? b["channelLinks"] as Record<string, unknown>[] : [];
    const out: { label: string; url: string }[] = [];
    for (const l of raw.slice(0, 20)) { const label = str(l?.["label"], 60), url = httpsUrl(l?.["url"]); if (!label || !url || !/^https:\/\/(?:www\.)?discord(?:app)?\.com\/channels\//.test(url)) { errors.push("Lien de salon invalide (https://discord.com/channels/… attendu)."); break; } out.push({ label, url }); }
    d.channelLinks = out;
  }
  if (has("clientNom")) d.clientNom = str(b["clientNom"], 120);
  if (has("clientDiscordId")) { const v = str(b["clientDiscordId"], 25); if (v && !/^\d{17,20}$/.test(v)) errors.push("Identifiant Discord du client invalide."); else d.clientDiscordId = v; }
  for (const k of ["demandeId", "projetId"] as const) if (has(k)) d[k] = str(b[k], 40);
  if (has("buildStatus")) { if (!BUILD_STATUSES.includes(b["buildStatus"] as never)) errors.push("Statut de création invalide."); else d.buildStatus = b["buildStatus"] as string; }
  if (has("deliveryStatus")) { if (!DELIVERY_STATUSES.includes(b["deliveryStatus"] as never)) errors.push("Statut de livraison invalide."); else d.deliveryStatus = b["deliveryStatus"] as string; }
  if (has("progress")) { const p = Number(b["progress"]); if (!Number.isInteger(p) || p < 0 || p > 100) errors.push("Avancement : entier de 0 à 100."); else d.progress = p; }
  if (has("prestations")) d.prestations = (Array.isArray(b["prestations"]) ? b["prestations"] : []).map(x => str(x, 120)).filter((x): x is string => !!x).slice(0, 30);
  // Cohérence : un serveur « livré » doit être créé.
  const build = d.buildStatus, del = d.deliveryStatus;
  if (del === "livre" && build && build !== "cree") errors.push("Un serveur livré doit avoir le statut de création « créé ».");
  return errors.length ? { ok: false, errors } : { ok: true, data: d };
}
export const nextServerRef = (last: string | null | undefined): string => { const n = last ? Number(/^S-(\d+)$/.exec(last)?.[1]) : 0; return `S-${String((Number.isFinite(n) ? n : 0) + 1).padStart(4, "0")}`; };
export type Change = { champ: string; avant: unknown; apres: unknown };
const TRACKED = ["nom", "description", "logoUrl", "inviteUrl", "channelLinks", "clientNom", "clientDiscordId", "demandeId", "projetId", "buildStatus", "deliveryStatus", "progress", "prestations", "archived"];
export function diffServer(cur: Record<string, unknown>, next: Record<string, unknown>): Change[] {
  return TRACKED.filter(k => k in next && String(next[k] ?? "") !== String(cur[k] ?? "")).map(k => ({ champ: k, avant: cur[k] ?? null, apres: next[k] ?? null }));
}
export function appendHistory(prev: unknown[], by: string, changes: Change[]): unknown[] {
  const at = new Date().toISOString();
  return [...prev, ...changes.map(c => ({ at, by, champ: c.champ, avant: String(c.avant ?? "").slice(0, 200), apres: String(c.apres ?? "").slice(0, 200) }))].slice(-300);
}
