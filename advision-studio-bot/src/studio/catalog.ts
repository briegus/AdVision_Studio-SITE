// ═══════════════════════════════════════════════════════════════════════════════
// studio/catalog.ts — Catalogue des services et prestations (source : base de données)
// Aucun prix, délai ou option n'est jamais inventé : tout champ vide n'est pas affiché.
// Une prestation désactivée / archivée / masquée n'est jamais présentée comme disponible.
// ═══════════════════════════════════════════════════════════════════════════════
import { db } from "../services/database.js";
import { COLORS, BOT_LOGO } from "../utils/helpers.js";
import { getSettings, saveSettings } from "./settings.js";
import { refreshCatalogPanels } from "./panels/build.js";
import { archiveLegacyEntries, sanitizeCatalogue, LEGACY_PUB_CATEGORY_NAMES, DEFAULT_CATALOGUE, activeServices, availableFormules, assignCategories, categoryAvailable, type CategoryAssignment, type Catalogue, type CatalogueResult } from "./catalogue.js";
import { LEGACY_SERVICE_TICKET_KEYS } from "../tickets/ticketConstants.js";

// ═════ fusionné depuis src/studio/catalogueStore.ts (limite de 100 fichiers GitHub) ═════
// studio/catalogueStore.ts — Lecture / écriture du catalogue (ligne « catalogue » de StudioSetting, aucune migration).
// getCatalogue() ne lève JAMAIS d'erreur : base indisponible, JSON illisible ou catalogue invalide → valeurs par défaut (le site et les demandes continuent de fonctionner).
const KEY = "catalogue";
const TTL_MS = 30_000;
let cache: { at: number; value: Catalogue; source: "db" | "default" } | null = null;

export const invalidateCatalogue = (): void => { cache = null; };

export async function getCatalogueWithSource(): Promise<{ catalogue: Catalogue; source: "db" | "default" }> {
  if (cache && Date.now() - cache.at < TTL_MS) return { catalogue: cache.value, source: cache.source };
  let value: Catalogue = DEFAULT_CATALOGUE, source: "db" | "default" = "default";
  try {
    const row = await db.studioSetting.findUnique({ where: { id: KEY } });
    if (row) {
      const r = sanitizeCatalogue(JSON.parse(row.data));
      if (r.ok) { value = r.catalogue; source = "db"; }
      else console.error("[CATALOGUE] catalogue enregistré invalide, valeurs par défaut utilisées :", r.errors.slice(0, 3).join(" | "));
    }
  } catch (e) {
    console.error("[CATALOGUE] lecture impossible, valeurs par défaut utilisées :", e instanceof Error ? e.message : e);
    return { catalogue: DEFAULT_CATALOGUE, source: "default" };      // pas de mise en cache d'une erreur : on réessaie au prochain appel
  }
  cache = { at: Date.now(), value, source };
  return { catalogue: value, source };
}
export const getCatalogue = async (): Promise<Catalogue> => (await getCatalogueWithSource()).catalogue;

/** Valide puis enregistre. Rien n'est écrit si une erreur est trouvée. */
export async function saveCatalogue(raw: unknown): Promise<CatalogueResult> {
  const r = sanitizeCatalogue(raw);
  if (!r.ok) return r;
  // PHASE 5 : aucune suppression. Tout service / formule déjà enregistré doit rester dans le catalogue (on l'ARCHIVE, on ne le retire pas).
  const before = await getCatalogue();
  const errors: string[] = [];
  for (const s of before.services) if (!r.catalogue.services.some(x => x.key === s.key)) errors.push(`Le service « ${s.key} » ne peut pas être supprimé : archivez-le (il reste consultable et restaurable).`);
  for (const f of before.formules) if (!r.catalogue.formules.some(x => x.key === f.key)) errors.push(`La formule « ${f.key} » ne peut pas être supprimée : archivez-la (elle reste consultable et restaurable).`);
  // chaque service non archivé doit utiliser une catégorie de ticket ACTIVE (voir tickets/ticketCategoryRegistry.ts)
  const { activeTicketCategoryKeys } = await import("../tickets/ticketConstants.js");
  const okKeys = new Set(await activeTicketCategoryKeys());
  for (const s of r.catalogue.services) if (!s.archived && !okKeys.has(s.ticketCategory)) errors.push(`Service « ${s.key} » : la catégorie de ticket « ${s.ticketCategory} » n'existe pas ou est archivée.`);
  if (errors.length) return { ok: false, errors };
  const data = JSON.stringify(r.catalogue);
  await db.studioSetting.upsert({ where: { id: KEY }, create: { id: KEY, data }, update: { data } });
  invalidateCatalogue();
  return r;
}

/** Texte de présentation des services et formules disponibles (panels et commandes Discord) — toujours issu du catalogue. */
export async function catalogueIntro(): Promise<string> {
  const c = await getCatalogue();
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const services = activeServices(c).map(s => `• **${s.nom.fr}**${s.description.fr ? ` — ${clip(s.description.fr, 110)}` : ""}`).join("\n");
  const formules = availableFormules(c).map(f => f.nom.fr).join(" · ");
  return [services, formules && `**Formules :** ${formules}`].filter(Boolean).join("\n\n").slice(0, 1800);
}

/** clé du service → nom français (étiquettes de forum, libellés Discord). */
export async function serviceLabelMap(): Promise<Record<string, string>> {
  return Object.fromEntries((await getCatalogue()).services.map(s => [s.key, s.nom.fr]));
}

/** Catalogue + catégories de l'ancien système + rattachement calculé (lecture base à chaque appel, jamais d'erreur bloquante). */
export async function categoryContext(): Promise<{ catalogue: Catalogue; cats: { id: string; nom: string }[]; assignment: CategoryAssignment }> {
  const catalogue = await getCatalogue();
  let cats: { id: string; nom: string }[] = [];
  try { cats = await db.serviceCategorie.findMany({ select: { id: true, nom: true }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] }); }
  catch (e) { console.error("[CATALOGUE] catégories illisibles :", e instanceof Error ? e.message : e); }
  return { catalogue, cats, assignment: assignCategories(catalogue, cats) };
}

/** Identifiants des catégories à NE PAS proposer : leur service est désactivé. */
export async function hiddenCategoryIds(): Promise<Set<string>> {
  const { catalogue, cats, assignment } = await categoryContext();
  return new Set(cats.filter(c => !categoryAvailable(catalogue, assignment, c.id)).map(c => c.id));
}
/** Catégories rattachées à un service (« other » = non rattachées). */
export async function categoryIdsOfService(key: string): Promise<string[]> {
  const { assignment } = await categoryContext();
  return key === "other" ? assignment.orphans : assignment.byService[key] ?? [];
}

/** Entrées des menus « services » et « prestations » des panels Discord : services ACTIFS du catalogue + anciennes catégories non rattachées (compatibilité). */
export async function panelScopes(): Promise<{ id: string; nom: string; description: string | null }[]> {
  const { catalogue, assignment } = await categoryContext();
  const services = activeServices(catalogue).map(s => ({ id: `s_${s.key}`, nom: s.nom.fr, description: s.description.fr || null }));
  let orphans: { id: string; nom: string; description: string | null }[] = [];
  if (assignment.orphans.length) {
    orphans = await db.serviceCategorie.findMany({
      where: { id: { in: assignment.orphans }, actif: true, archived: false, visibleDiscord: true }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }],
      select: { id: true, nom: true, description: true },
    }).catch(() => []);
  }
  return [...services, ...orphans].slice(0, 25);
}
// ═════ fin de la fusion ═════

import { EmbedBuilder } from "discord.js";
import type { Prestation, ServiceCategorie } from "@prisma/client";




import type { Client } from "discord.js";





export type PrestationWithCat = Prestation & { categorie: ServiceCategorie | null };
export const PRIX_MODES = ["aucun", "fixe", "a_partir", "fourchette", "devis"] as const;
export type PrixMode = typeof PRIX_MODES[number];

/** Option d'une prestation. « info » = information présentée au client (rien à choisir) ; « select » = le client peut la choisir (enregistrée avec sa demande). */
export type OptionMode = "info" | "select";
export interface PrestationOption {
  id: string; nom: string; nomEn?: string; description?: string; descriptionEn?: string;
  /** supplément tarifaire éventuel, en TEXTE LIBRE (« +20 € ») : aucun total n'est calculé ni promis */
  prix?: string; mode: OptionMode; actif: boolean; ordre: number; conditions?: string; conditionsEn?: string;
}
const optStr = (x: unknown, max: number): string | undefined => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : undefined);

/** Lit les options enregistrées. Les anciennes options (sans id ni mode) restent valides : informatives, actives, identifiant stable « l<position> ». */
export function parseOptions(json: string): PrestationOption[] {
  try {
    const a = JSON.parse(json);
    if (!Array.isArray(a)) return [];
    const out: PrestationOption[] = [];
    (a as Record<string, unknown>[]).slice(0, 20).forEach((o, i) => {
      if (!o || typeof o["nom"] !== "string" || !o["nom"].trim()) return;
      const id = typeof o["id"] === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(o["id"]) ? o["id"] : `l${i}`;
      out.push({
        id, nom: o["nom"].trim().slice(0, 100), mode: o["mode"] === "select" ? "select" : "info", actif: o["actif"] !== false, ordre: Number.isFinite(Number(o["ordre"])) && o["ordre"] != null ? Math.trunc(Number(o["ordre"])) : i,
        ...(optStr(o["nomEn"], 100) ? { nomEn: optStr(o["nomEn"], 100)! } : {}), ...(optStr(o["description"], 300) ? { description: optStr(o["description"], 300)! } : {}),
        ...(optStr(o["descriptionEn"], 300) ? { descriptionEn: optStr(o["descriptionEn"], 300)! } : {}), ...(optStr(o["prix"], 50) ? { prix: optStr(o["prix"], 50)! } : {}),
        ...(optStr(o["conditions"], 300) ? { conditions: optStr(o["conditions"], 300)! } : {}), ...(optStr(o["conditionsEn"], 300) ? { conditionsEn: optStr(o["conditionsEn"], 300)! } : {}),
      });
    });
    return out;
  } catch { return []; }
}
/** Options proposées aux clients : actives, triées. Une option désactivée (archivée) reste en base mais n'est plus proposée. */
export const activeOptions = (p: { options: string }): PrestationOption[] => parseOptions(p.options).filter(o => o.actif).sort((x, y) => x.ordre - y.ordre);
export const selectableOptions = (p: { options: string }): PrestationOption[] => activeOptions(p).filter(o => o.mode === "select");

/** Valide les options choisies par le client : identifiants d'options ACTIVES et SÉLECTIONNABLES de cette prestation, sans doublon. */
export function resolveChosenOptions(p: { options: string }, ids: unknown): { ok: true; chosen: PrestationOption[] } | { ok: false } {
  if (ids === undefined || ids === null) return { ok: true, chosen: [] };
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every(x => typeof x === "string") || new Set(ids).size !== ids.length) return { ok: false };
  const avail = selectableOptions(p); const chosen: PrestationOption[] = [];
  for (const id of ids as string[]) { const o = avail.find(x => x.id === id); if (!o) return { ok: false }; chosen.push(o); }
  return { ok: true, chosen };
}

export type Lang = "fr" | "en";
export interface LText { fr: string; en?: string }
const lt = (fr: string | null | undefined, en?: string | null): LText | null => (fr ? { fr, ...(en ? { en } : {}) } : null);

const CUR: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };
const fmtMoney = (n: number, devise: string, lang: Lang = "fr") => {
  const num = Number.isInteger(n) ? String(n) : lang === "fr" ? n.toFixed(2).replace(".", ",") : n.toFixed(2);
  const sym = CUR[devise] ?? devise;
  return lang === "fr" || !CUR[devise] ? `${num} ${sym}` : `${sym}${num}`;
};

/** Libellé de prix, ou null si aucun prix ne doit être affiché. Un mode « chiffré » sans montant retombe sur « Sur devis ». */
export function prixLabel(p: Pick<Prestation, "prixMode" | "prixMin" | "prixMax" | "devise">, lang: Lang = "fr"): string | null {
  const quote = lang === "fr" ? "Sur devis" : "On quote";
  switch (p.prixMode) {
    case "aucun":      return null;
    case "fixe":       return p.prixMin != null ? fmtMoney(p.prixMin, p.devise, lang) : quote;
    case "a_partir":   return p.prixMin != null ? `${lang === "fr" ? "À partir de" : "From"} ${fmtMoney(p.prixMin, p.devise, lang)}` : quote;
    case "fourchette": return p.prixMin != null && p.prixMax != null ? `${fmtMoney(p.prixMin, p.devise, lang)} ${lang === "fr" ? "à" : "to"} ${fmtMoney(p.prixMax, p.devise, lang)}` : quote;
    default:           return quote;
  }
}
/** Tarif dans les deux langues (le tarif se calcule, il ne se « traduit » pas à la main). */
export const prixLabels = (p: Pick<Prestation, "prixMode" | "prixMin" | "prixMax" | "devise">): LText | null => { const fr = prixLabel(p, "fr"); return fr ? { fr, en: prixLabel(p, "en")! } : null; };

/** Forme PUBLIQUE d'une prestation (site) : textes dans les deux langues séparément — jamais de traduction automatique, l'anglais manquant retombe sur le français côté site. */
export function publicPrestation(p: Prestation) {
  return {
    id: p.id, nom: { fr: p.nom, ...(p.nomEn ? { en: p.nomEn } : {}) } as LText, description: { fr: p.description.slice(0, 300), ...(p.descriptionEn ? { en: p.descriptionEn.slice(0, 300) } : {}) } as LText,
    tarif: prixLabels(p), formatDuree: lt(p.formatDuree, p.formatDureeEn), delai: lt(p.delai, p.delaiEn), conditions: lt(p.conditions?.slice(0, 600), p.conditionsEn?.slice(0, 600)),
    options: activeOptions(p).map(o => ({ id: o.id, mode: o.mode, nom: lt(o.nom, o.nomEn)!, ...(o.description ? { description: lt(o.description, o.descriptionEn)! } : {}), ...(o.prix ? { prix: o.prix } : {}), ...(o.conditions ? { conditions: lt(o.conditions, o.conditionsEn)! } : {}) })),
  };
}
/** Instantané enregistré avec la demande : nom, tarif et options retenues au moment de la demande (ne change jamais ensuite). */
export function prestationSnapshot(p: Prestation, chosen: PrestationOption[]) {
  return { id: p.id, nom: p.nom.slice(0, 140), ...(p.nomEn ? { nomEn: p.nomEn.slice(0, 140) } : {}), tarif: prixLabels(p), delai: p.delai ?? null, options: chosen.map(o => ({ id: o.id, nom: o.nom, ...(o.nomEn ? { nomEn: o.nomEn } : {}), ...(o.prix ? { prix: o.prix } : {}) })) };
}

const catVisibleDiscord = { actif: true, archived: false, visibleDiscord: true } as const;

export async function activeCategories(): Promise<ServiceCategorie[]> {
  return db.serviceCategorie.findMany({ where: catVisibleDiscord, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }], take: 25 });
}

/**
 * Prestations visibles sur Discord : actives, non archivées, catégorie active et visible, ET service du catalogue actif.
 * `scope` : identifiant d'une catégorie, « s_<clé> » pour un service du catalogue (toutes ses catégories), « s_other » pour les non rattachées.
 */
export async function activePrestations(scope?: string | null): Promise<PrestationWithCat[]> {
  let categorieIn: string[] | null = null;
  if (scope && scope.startsWith("s_")) categorieIn = await categoryIdsOfService(scope.slice(2));
  const hidden = await hiddenCategoryIds();
  const rows = await db.prestation.findMany({
    where: {
      actif: true, archived: false, visibleDiscord: true,
      ...(scope && !scope.startsWith("s_") ? { categorieId: scope } : {}),
      OR: [{ categorieId: null }, { categorie: { is: { actif: true, archived: false, visibleDiscord: true } } }],
    },
    include: { categorie: true },
    orderBy: [{ ordre: "asc" }, { createdAt: "asc" }],
    take: 200,
  });
  return rows.filter(p => !(p.categorieId && hidden.has(p.categorieId)) && (!categorieIn || (p.categorieId ? categorieIn.includes(p.categorieId) : scope === "s_other")));
}

export async function getActivePrestation(id: string): Promise<PrestationWithCat | null> {
  const p = await db.prestation.findUnique({ where: { id }, include: { categorie: true } });
  if (!p || !p.actif || p.archived || !p.visibleDiscord) return null;
  if (p.categorie && (!p.categorie.actif || p.categorie.archived || !p.categorie.visibleDiscord)) return null;
  if (p.categorieId && (await hiddenCategoryIds()).has(p.categorieId)) return null;     // service désactivé
  return p;
}

/** Prestation proposée sur le SITE (active, non archivée, visible, catégorie visible, service actif). */
export async function getSitePrestation(id: string): Promise<PrestationWithCat | null> {
  const p = await db.prestation.findUnique({ where: { id }, include: { categorie: true } });
  if (!p || !p.actif || p.archived || !p.visibleSite) return null;
  if (p.categorie && (!p.categorie.actif || p.categorie.archived || !p.categorie.visibleSite)) return null;
  if (p.categorieId && (await hiddenCategoryIds()).has(p.categorieId)) return null;
  return p;
}

export function prestationEmbed(p: PrestationWithCat): EmbedBuilder {
  const e = new EmbedBuilder().setColor(COLORS.green)
    .setAuthor({ name: p.categorie?.nom ?? "AdVision Studio", iconURL: BOT_LOGO })
    .setTitle(p.nom).setDescription(p.description.slice(0, 3500))
    .setFooter({ text: "Le tarif et les délais définitifs sont confirmés après étude de votre projet." });
  const prix = prixLabel(p);
  if (prix) e.addFields({ name: "Tarif", value: prix, inline: true });
  if (p.formatDuree) e.addFields({ name: "Format / durée", value: p.formatDuree.slice(0, 300), inline: true });
  if (p.delai) e.addFields({ name: "Délai indicatif", value: p.delai.slice(0, 200), inline: true });
  const opts = activeOptions(p);
  if (opts.length) e.addFields({ name: "Options", value: opts.slice(0, 10).map(o => `${o.mode === "select" ? "☐ " : "• "}${o.nom}${o.prix ? ` (${o.prix})` : ""}${o.description ? ` — ${o.description}` : ""}${o.mode === "select" ? " *(au choix)*" : ""}`).join("\n").slice(0, 1000) });
  if (p.conditions) e.addFields({ name: "Conditions particulières", value: p.conditions.slice(0, 1000) });
  if (p.imageUrl && /^https:\/\//i.test(p.imageUrl)) e.setImage(p.imageUrl);
  return e;
}

/** Catégories de base — créées UNE seule fois, ensuite entièrement gérées par l'administration. Aucune catégorie IA, publicité ou logo. */
const DEFAULT_CATEGORIES: { nom: string; description: string }[] = [
  { nom: "Montage vidéo",                description: "Montage, transitions et effets, étalonnage, sound design et adaptation aux formats des réseaux sociaux." },
  { nom: "Création de serveurs Discord", description: "Un serveur Discord prêt à accueillir votre communauté : salons, rôles, permissions, bots, tickets et modération." },
];
export async function ensureDefaultCategories(): Promise<void> {
  try {
    const st = await getSettings();
    if (st.catalogSeeded) { await ensureNewServiceCategories(); return; }
    if ((await db.serviceCategorie.count()) === 0) {
      await db.serviceCategorie.createMany({ data: DEFAULT_CATEGORIES.map((c, i) => ({ ...c, ordre: i })) });
      console.log("[CATALOGUE] 2 catégories de base créées (modifiables depuis le dashboard).");
    }
    await saveSettings({ ...st, catalogSeeded: true });
    await ensureNewServiceCategories();
  } catch (e) { console.error("[CATALOGUE] initialisation impossible :", e instanceof Error ? e.message : e); }
}

// Les anciens catalogues (publicités IA, logos) ne sont JAMAIS recréés : ensureNewServiceCategories ne fait plus rien.
// Les catégories existantes en base restent intactes (historique) ; leur archivage se fait par scripts/archive-legacy-services.ts (simulation par défaut).
async function ensureNewServiceCategories(): Promise<void> {
  const st = await getSettings();
  if (st.servicesCatalogV2 && st.servicesCatalogV3) return;
  await saveSettings({ ...st, servicesCatalogV2: true, servicesCatalogV3: true });
}

// ───────── (ex src/studio/catalogSync.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// studio/catalogSync.ts — Synchronisation du catalogue (services, prestations, rattachement) avec les panels Discord déjà publiés.
// Les panels « services » et « prestations » listent les services actifs et leurs prestations : après chaque modification faite depuis
// l'administration du site, on actualise le message Discord existant (aucun panel n'est créé, aucun message n'est supprimé).
// Ne lève JAMAIS d'erreur : l'enregistrement du catalogue a déjà réussi, la synchronisation est un complément signalé à l'administrateur.

export type SyncStatus = "synced" | "none" | "partial" | "failed";
export interface SyncResult { status: SyncStatus; updated: number; failed: number }

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error("délai dépassé")), ms); p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); }); });

/** Résultat lisible : « none » = aucun panel publié (rien à synchroniser, ce n'est pas une erreur). */
export function syncStatusOf(updated: number, failed: number, published: number): SyncStatus {
  if (published === 0) return "none";
  if (failed === 0 && updated > 0) return "synced";
  return updated > 0 ? "partial" : "failed";
}

export async function syncDiscordCatalog(client: Client, by: string, timeoutMs = 10_000): Promise<SyncResult> {
  try {
    const published = await db.studioPanel.findMany({ where: { key: { in: ["services", "prestations"] } } });
    if (!published.length) return { status: "none", updated: 0, failed: 0 };
    const r = await withTimeout(refreshCatalogPanels(client, by), timeoutMs);
    return { status: syncStatusOf(r.updated, r.failed, published.length), updated: r.updated, failed: r.failed };
  } catch (e) {
    console.error("[CATALOGUE] synchronisation Discord impossible :", e instanceof Error ? e.message : e);
    return { status: "failed", updated: 0, failed: 1 };
  }
}

// ───────── (ex src/studio/legacyArchive.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// Archivage des anciennes prestations (publicité vidéo, logo) : JAMAIS de suppression (archived = true, actif = false), SIMULATION par défaut
// (sans apply: true rien n'est écrit), idempotent, jamais appelé au démarrage — lancé à la main par scripts/archive-legacy-services.ts.
const norm = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const LEGACY_CATEGORY_NAMES = new Set([...LEGACY_PUB_CATEGORY_NAMES, "Création de logo", "Création d'identité visuelle", "Identité visuelle"].map(norm));

export interface ArchiveReport {
  applied: boolean;
  categories: string[];          // noms des catégories archivées (ou à archiver)
  prestations: string[];         // noms des prestations archivées (ou à archiver)
  ticketCategories: string[];    // clés
  catalogueServices: string[];   // clés de services du catalogue JSON
  catalogueFormules: string[];   // clés de formules du catalogue JSON
  catalogueRowFound: boolean;
}

export async function archiveLegacyServices(opts: { apply: boolean }): Promise<ArchiveReport> {
  const report: ArchiveReport = { applied: opts.apply, categories: [], prestations: [], ticketCategories: [], catalogueServices: [], catalogueFormules: [], catalogueRowFound: false };

  // 1. Catégories de l'ancien catalogue (table ServiceCategorie) et leurs prestations
  const cats = await db.serviceCategorie.findMany({});
  const legacyCats = cats.filter((c: { nom: string; archived: boolean; actif: boolean }) => LEGACY_CATEGORY_NAMES.has(norm(c.nom)) && (!c.archived || c.actif));
  report.categories = legacyCats.map((c: { nom: string }) => c.nom);
  const allLegacyIds = cats.filter((c: { nom: string }) => LEGACY_CATEGORY_NAMES.has(norm(c.nom))).map((c: { id: string }) => c.id);
  const prests = allLegacyIds.length ? await db.prestation.findMany({ where: { categorieId: { in: allLegacyIds } } }) : [];
  const legacyPrests = prests.filter((p: { archived: boolean; actif: boolean }) => !p.archived || p.actif);
  report.prestations = legacyPrests.map((p: { nom: string }) => p.nom);

  // 2. Catégories de ticket « pub » et « logo »
  const tcats = await db.ticketCategorie.findMany({ where: { key: { in: [...LEGACY_SERVICE_TICKET_KEYS] } } });
  const legacyTcats = tcats.filter((t: { archived: boolean; actif: boolean }) => !t.archived || t.actif);
  report.ticketCategories = legacyTcats.map((t: { key: string }) => t.key);

  // 3. Catalogue central (JSON dans StudioSetting « catalogue »)
  const row = await db.studioSetting.findUnique({ where: { id: "catalogue" } });
  report.catalogueRowFound = !!row;
  let newCatalogueJson: string | null = null;
  if (row) {
    const parsed = sanitizeCatalogue(JSON.parse(row.data));
    if (!parsed.ok) throw new Error("Catalogue enregistré invalide : archivage annulé, rien n'a été modifié. " + parsed.errors.slice(0, 3).join(" | "));
    const r = archiveLegacyEntries(parsed.catalogue);
    report.catalogueServices = r.archivedServices; report.catalogueFormules = r.archivedFormules;
    if (r.archivedServices.length || r.archivedFormules.length) newCatalogueJson = JSON.stringify(r.catalogue);
  }

  if (!opts.apply) return report;

  // Application : uniquement des mises à jour (archived / actif), aucune suppression.
  for (const c of legacyCats) await db.serviceCategorie.update({ where: { id: c.id }, data: { archived: true, actif: false } });
  for (const p of legacyPrests) await db.prestation.update({ where: { id: p.id }, data: { archived: true, actif: false } });
  for (const t of legacyTcats) await db.ticketCategorie.update({ where: { key: t.key }, data: { archived: true, actif: false } });
  if (newCatalogueJson) { await db.studioSetting.update({ where: { id: "catalogue" }, data: { data: newCatalogueJson } }); invalidateCatalogue(); }
  return report;
}

export function formatReport(r: ArchiveReport): string {
  const l = (t: string, a: string[]) => `  ${t} : ${a.length ? a.join(", ") : "aucun"}`;
  return [r.applied ? "ARCHIVAGE APPLIQUÉ" : "SIMULATION — rien n'a été modifié", l("Catégories de services", r.categories), l("Prestations", r.prestations), l("Catégories de ticket", r.ticketCategories),
    l("Services du catalogue central", r.catalogueServices), l("Formules du catalogue central", r.catalogueFormules), r.catalogueRowFound ? "" : "  (aucun catalogue enregistré en base : les valeurs par défaut s'appliquent déjà)"].filter(Boolean).join("\n");
}
