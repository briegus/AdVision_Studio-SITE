// ═══════════════════════════════════════════════════════════════════════════════
// catalogRoutes.ts — Catalogue (catégories + prestations), aperçu Discord, panels.
// Publiques : /public/services, /public/prestations (uniquement actif + visible sur le site).
// Privées (après requireAuth) : CRUD complet, aperçu, publication/actualisation des panels.
// ═══════════════════════════════════════════════════════════════════════════════
import type { Router, Request, Response } from "express";
import type { BotClient } from "../client/BotClient.js";
import { db } from "../services/database.js";
import { logAudit } from "../studio/notify.js";
import { PRIX_MODES, parseOptions, prestationEmbed, prixLabel, publicPrestation, type PrestationWithCat, type PrestationOption } from "../studio/catalog.js";
import crypto from "node:crypto";
import { TICKET_CATEGORIES, stepsOf } from "../tickets/ticketConstants.js";
import { PANEL_KEYS, PANEL_LABELS, publishPanel, type PanelKey } from "../studio/panels/build.js";
import { syncDiscordCatalog } from "../studio/catalog.js";

const ACTOR = "dashboard";
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v) * 100) / 100 : NaN);
const httpsOrNull = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/\S{3,500}$/i.test(v.trim()) ? v.trim() : null);
const param = (req: Request, k: string) => String(req.params[k] ?? "");
const fail = (res: Response, e: unknown, code = 500) => { console.error("[CATALOGUE API]", e); res.status(code).json({ error: e instanceof Error && code !== 500 ? e.message : "Opération impossible : rien n'a été enregistré. Consultez les logs du bot." }); };

/** Valide et normalise une prestation (création complète ou mise à jour partielle). */
export function prestationData(b: Record<string, unknown>, partial: boolean): { d: Record<string, unknown>; err: string[] } {
  const d: Record<string, unknown> = {}; const err: string[] = [];
  if ("nom" in b || !partial) { const v = str(b["nom"], 140); if (!v) err.push("Nom requis."); else d["nom"] = v; }
  if ("description" in b || !partial) { const v = str(b["description"], 3500); if (!v) err.push("Description requise."); else d["description"] = v; }
  if ("categorieId" in b) d["categorieId"] = str(b["categorieId"], 40);
  if ("imageUrl" in b) { const raw = str(b["imageUrl"], 500); if (raw && !httpsOrNull(raw)) err.push("L'image doit être un lien https://"); else d["imageUrl"] = raw; }
  if ("prixMode" in b) { if (!PRIX_MODES.includes(b["prixMode"] as never)) err.push("Mode de tarif invalide."); else d["prixMode"] = b["prixMode"]; }
  for (const k of ["prixMin", "prixMax"] as const) if (k in b) { const n = num(b[k]); if (Number.isNaN(n)) err.push(`${k} invalide.`); else d[k] = n; }
  if ("devise" in b) d["devise"] = (str(b["devise"], 5) ?? "EUR").toUpperCase();
  for (const [k, max] of [["formatDuree", 300], ["conditions", 1500], ["delai", 200]] as const) if (k in b) d[k] = str(b[k], max);
  // Traductions anglaises : enregistrées séparément (jamais générées automatiquement) ; vide = absent, le site retombe sur le français
  for (const [k, max] of [["nomEn", 140], ["descriptionEn", 3500], ["conditionsEn", 1500], ["delaiEn", 200], ["formatDureeEn", 300]] as const) if (k in b) d[k] = str(b[k], max);
  if ("options" in b) {
    if (!Array.isArray(b["options"])) err.push("Options invalides.");
    else {
      const seen = new Set<string>(); const out: PrestationOption[] = [];
      (b["options"] as Record<string, unknown>[]).slice(0, 20).forEach((o, i) => {
        const nom = str(o?.["nom"], 100); if (!nom) return;                                       // une ligne sans nom est ignorée
        let id = typeof o?.["id"] === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(o["id"] as string) ? (o["id"] as string) : "";
        if (!id || seen.has(id)) id = `o${crypto.randomBytes(4).toString("hex")}`;                // identifiant stable : les choix des clients s'y réfèrent
        seen.add(id);
        const opt: PrestationOption = { id, nom, mode: o?.["mode"] === "select" ? "select" : "info", actif: o?.["actif"] !== false, ordre: Number.isFinite(Number(o?.["ordre"])) && o?.["ordre"] != null ? Math.trunc(Number(o["ordre"])) : i };
        for (const [k, max] of [["nomEn", 100], ["description", 300], ["descriptionEn", 300], ["prix", 50], ["conditions", 300], ["conditionsEn", 300]] as const) { const v = str(o?.[k], max); if (v) (opt as unknown as Record<string, string>)[k] = v; }
        out.push(opt);
      });
      d["options"] = JSON.stringify(out);
    }
  }
  for (const k of ["actif", "archived", "visibleDiscord", "visibleSite"] as const) if (k in b) d[k] = !!b[k];
  if ("ordre" in b) d["ordre"] = Math.trunc(Number(b["ordre"]) || 0);
  // Cohérence tarifaire : jamais de montant « inventé » — un mode chiffré exige les montants correspondants
  // (le dashboard envoie toujours mode + montants ensemble).
  const mode = (d["prixMode"] ?? (partial ? undefined : "devis")) as string | undefined;
  if (mode && ("prixMode" in b || !partial)) {
    const min = (d["prixMin"] ?? null) as number | null, max = (d["prixMax"] ?? null) as number | null;
    if ((mode === "fixe" || mode === "a_partir") && min == null) err.push("Ce mode de tarif exige un montant.");
    if (mode === "fourchette" && (min == null || max == null)) err.push("La fourchette exige un minimum et un maximum.");
    if (min != null && max != null && min > max) err.push("Le minimum dépasse le maximum.");
  }
  return { d, err };
}

export function registerPublicCatalogRoutes(router: Router): void {
  const publicShape = (p: PrestationWithCat) => ({ ...publicPrestation(p), categorieId: p.categorieId, imageUrl: p.imageUrl });
  const siteWhere = { actif: true, archived: false, visibleSite: true, OR: [{ categorieId: null }, { categorie: { is: { actif: true, archived: false, visibleSite: true } } }] };
  router.get("/public/services", async (_req, res) => {
    try {
      const cats = await db.serviceCategorie.findMany({ where: { actif: true, archived: false, visibleSite: true }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] });
      const pres = await db.prestation.findMany({ where: siteWhere, include: { categorie: true }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] });
      res.json({ categories: cats.map(c => ({ id: c.id, nom: c.nom, description: c.description, prestations: pres.filter(p => p.categorieId === c.id).map(publicShape) })), sansCategorie: pres.filter(p => !p.categorieId).map(publicShape) });
    } catch (e) { fail(res, e); }
  });
  router.get("/public/prestations", async (req, res) => {
    try {
      const cat = str(req.query["categorie"], 40);
      const pres = await db.prestation.findMany({ where: { ...siteWhere, ...(cat ? { categorieId: cat } : {}) }, include: { categorie: true }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }], take: 200 });
      res.json({ prestations: pres.map(publicShape) });
    } catch (e) { fail(res, e); }
  });
}

export function registerCatalogRoutes(router: Router, client: BotClient): void {
  router.get("/catalogue", async (req, res) => {
    try {
      const withArchived = req.query["archived"] === "1";
      const [categories, prestations] = await Promise.all([
        db.serviceCategorie.findMany({ orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] }),
        db.prestation.findMany({ where: withArchived ? {} : { archived: false }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] }),
      ]);
      res.json({ categories, prestations: prestations.map(p => ({ ...p, options: parseOptions(p.options), tarifAffiche: prixLabel(p) })) });
    } catch (e) { fail(res, e); }
  });

  // ── Catégories
  router.post("/catalogue/categories", async (req, res) => {
    const b = req.body ?? {}; const nom = str(b.nom, 100);
    if (!nom) { res.status(400).json({ error: "Nom requis." }); return; }
    try {
      const c = await db.serviceCategorie.create({ data: { nom, description: str(b.description, 400), nomEn: str(b.nomEn, 100), descriptionEn: str(b.descriptionEn, 400), ordre: Math.trunc(Number(b.ordre) || 0), actif: b.actif !== false, visibleDiscord: b.visibleDiscord !== false, visibleSite: b.visibleSite !== false } });
      await logAudit({ action: "catalogue.categorie.creee", objetType: "config", objetId: c.id, auteur: ACTOR, details: nom });
      res.status(201).json({ categorie: c, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  router.put("/catalogue/categories/:id", async (req, res) => {
    const b = req.body ?? {}; const data: Record<string, unknown> = {};
    if ("nom" in b) { const n = str(b.nom, 100); if (!n) { res.status(400).json({ error: "Nom requis." }); return; } data["nom"] = n; }
    if ("description" in b) data["description"] = str(b.description, 400);
    if ("nomEn" in b) data["nomEn"] = str(b.nomEn, 100);
    if ("descriptionEn" in b) data["descriptionEn"] = str(b.descriptionEn, 400);
    if ("ordre" in b) data["ordre"] = Math.trunc(Number(b.ordre) || 0);
    for (const k of ["actif", "visibleDiscord", "visibleSite", "archived"]) if (k in b) data[k] = !!b[k];
    try {
      const c = await db.serviceCategorie.update({ where: { id: param(req, "id") }, data });
      await logAudit({ action: "catalogue.categorie.modifiee", objetType: "config", objetId: c.id, auteur: ACTOR, details: Object.keys(data).join(",") });
      res.json({ categorie: c, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e, 404); }
  });
  // Aucune suppression de catégorie : on l'archive (PUT { archived: true }), elle reste consultable et restaurable (PHASE 5).
  router.delete("/catalogue/categories/:id", (_req, res) => { res.status(405).json({ error: "Les catégories ne se suppriment pas : archivez-la (elle reste consultable et restaurable)." }); });

  // ── Prestations
  router.post("/catalogue/prestations", async (req, res) => {
    const { d, err } = prestationData({ prixMode: "devis", ...(req.body ?? {}) }, false);
    if (err.length) { res.status(400).json({ error: err.join(" ") }); return; }
    try {
      if (d["categorieId"] && !(await db.serviceCategorie.findUnique({ where: { id: String(d["categorieId"]) } }))) { res.status(400).json({ error: "Catégorie inconnue." }); return; }
      const p = await db.prestation.create({ data: d as never });
      await logAudit({ action: "catalogue.prestation.creee", objetType: "config", objetId: p.id, auteur: ACTOR, details: p.nom });
      res.status(201).json({ prestation: p, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  router.put("/catalogue/prestations/:id", async (req, res) => {
    const { d, err } = prestationData(req.body ?? {}, true);
    if (err.length) { res.status(400).json({ error: err.join(" ") }); return; }
    if (!Object.keys(d).length) { res.status(400).json({ error: "Rien à modifier." }); return; }
    try {
      if (d["categorieId"] && !(await db.serviceCategorie.findUnique({ where: { id: String(d["categorieId"]) } }))) { res.status(400).json({ error: "Catégorie inconnue." }); return; }
      if (!(await db.prestation.findUnique({ where: { id: param(req, "id") } }))) { res.status(404).json({ error: "Prestation introuvable." }); return; }
      const p = await db.prestation.update({ where: { id: param(req, "id") }, data: d as never });
      await logAudit({ action: "catalogue.prestation.modifiee", objetType: "config", objetId: p.id, auteur: ACTOR, details: Object.keys(d).join(",") });
      res.json({ prestation: p, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  /** Suppression : archive par défaut (réversible) ; ?hard=1 supprime définitivement. */
  // PHASE 5 : AUCUNE suppression définitive. DELETE = archivage réversible (PUT { archived: false, actif: true } pour restaurer).
  router.delete("/catalogue/prestations/:id", async (req, res) => {
    try {
      const id = param(req, "id");
      if (req.query["hard"] === "1") { res.status(405).json({ error: "La suppression définitive n'existe plus : archivez la prestation (elle reste consultable et restaurable)." }); return; }
      const p = await db.prestation.findUnique({ where: { id } });
      if (!p) { res.status(404).json({ error: "Prestation introuvable." }); return; }
      await db.prestation.update({ where: { id }, data: { archived: true, actif: false } });
      await logAudit({ action: "catalogue.prestation.archivee", objetType: "config", objetId: id, auteur: ACTOR, details: p.nom });
      res.json({ ok: true, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  /** Ordre d'affichage : la liste d'identifiants reçue devient l'ordre (0, 1, 2…), sans autre modification. */
  router.post("/catalogue/prestations/reorder", async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 300 || !ids.every((x: unknown) => typeof x === "string" && x.length > 0 && x.length <= 40) || new Set(ids).size !== ids.length) {
      res.status(400).json({ error: "Liste d'identifiants invalide." }); return;
    }
    try {
      const known = await db.prestation.findMany({ where: { id: { in: ids as string[] } }, select: { id: true } });
      if (known.length !== ids.length) { res.status(400).json({ error: "Prestation inconnue dans la liste." }); return; }
      for (let i = 0; i < ids.length; i++) await db.prestation.update({ where: { id: ids[i] as string }, data: { ordre: i } });
      await logAudit({ action: "catalogue.prestation.ordre", objetType: "config", auteur: ACTOR, details: `${ids.length} prestation(s)` });
      res.json({ ok: true, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  /** Aperçu de la fiche Discord (sans enregistrer). */
  router.post("/catalogue/preview", async (req, res) => {
    const { d, err } = prestationData({ prixMode: "devis", ...(req.body ?? {}) }, false);
    if (err.length) { res.status(400).json({ error: err.join(" ") }); return; }
    const cat = d["categorieId"] ? await db.serviceCategorie.findUnique({ where: { id: String(d["categorieId"]) } }) : null;
    const fake = { id: "preview", categorieId: cat?.id ?? null, prixMin: null, prixMax: null, devise: "EUR", prixMode: "devis", imageUrl: null, formatDuree: null, options: "[]", conditions: null, delai: null, actif: true, archived: false, ordre: 0, visibleDiscord: true, visibleSite: true, createdAt: new Date(), updatedAt: new Date(), ...d, categorie: cat } as PrestationWithCat;
    res.json({ embed: prestationEmbed(fake).toJSON() });
  });

  // ── Catégories de tickets + questions par défaut (éditeur de formulaires du dashboard)
  router.get("/studio/ticket-categories", (_req, res) => {
    res.json({ categories: TICKET_CATEGORIES.filter(c => !c.hidden).map(c => ({
      id: c.id, label: c.label,
      defaultFields: (c.steps[0] ?? []).map(f => ({ name: f.name, label: f.label, placeholder: f.placeholder, required: f.required, long: f.style === 2 })),
      steps: stepsOf(c).length,
    })) });
  });

  // ── Panels Discord
  router.get("/studio/panels", async (_req, res) => {
    try {
      const rows = await db.studioPanel.findMany();
      res.json({ panels: PANEL_KEYS.map(k => ({ key: k, label: PANEL_LABELS[k], ...(rows.find(r => r.key === k) ? { channelId: rows.find(r => r.key === k)!.channelId, updatedAt: rows.find(r => r.key === k)!.updatedAt, published: true } : { published: false }) })) });
    } catch (e) { fail(res, e); }
  });
  router.post("/studio/panels/:key/publish", async (req, res) => {
    const key = param(req, "key") as PanelKey;
    if (!PANEL_KEYS.includes(key)) { res.status(404).json({ error: "Panel inconnu." }); return; }
    const channelId = typeof req.body?.channelId === "string" && /^\d{15,25}$/.test(req.body.channelId) ? req.body.channelId : null;
    try { res.json(await publishPanel(client, key, channelId, ACTOR)); }
    catch (e) { fail(res, new Error(e instanceof Error ? e.message : "Publication impossible."), 400); }
  });
  router.post("/studio/panels/refresh-catalog", async (_req, res) => {
    try { const discord = await syncDiscordCatalog(client, ACTOR); res.json({ ok: discord.status !== "failed", discord }); } catch (e) { fail(res, e); }
  });
}
