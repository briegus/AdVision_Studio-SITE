// ═══════════════════════════════════════════════════════════════════════════════
// studioRoutes.ts — API AdVision Studio : vue d'ensemble, demandes, projets, journal,
// réglages, modération des avis. TOUTES ces routes sont montées après requireAuth (contrôle côté serveur).
// Le formulaire de contact public vit dans siteRoutes.ts (vérification e-mail obligatoire ou compte connecté).
// ═══════════════════════════════════════════════════════════════════════════════
import type { Router, Request, Response } from "express";
import { ChannelType } from "discord.js";
import type { BotClient } from "../client/BotClient.js";
import { db } from "../services/database.js";
import { getSettings, saveSettings, NOTIFY_EVENTS } from "../studio/settings.js";
import { syncAbsencePost } from "../studio/absences.js";
import { logAudit } from "../studio/notify.js";
import { notifyStudio } from "../studio/notify.js";
import { createDemande, createProjet } from "../studio/demandes.js";
import { sanitizeDetails, projectFieldSections, diffProjet, appendHistory, parseJson, type ProjectDetails } from "../studio/demandes.js";
import { notifyClientStatus } from "../studio/notify.js";
import { moderateAvis, type AvisAction } from "../tickets/avis.js";
import { CHANNEL_ROLES, destinationRoles, resolveRole, planChannelUpdate, type ChannelLite } from "../studio/channelRegistry.js";
import { TICKET_CATEGORIES } from "../tickets/ticketConstants.js";
import { listTicketCategories, refreshTicketCategoryCache, activeTicketCategoryKeys, TICKET_CAT_KEY } from "../tickets/ticketConstants.js";
import { invalidateConfigCache } from "../services/database.js";
import { DEFAULT_CATALOGUE, ICONS, TICKET_CATS, persistAutoAssignments, setCategoryService, archiveLegacyEntries } from "../studio/catalogue.js";
import { DEFAULT_PROJECT_FIELDS } from "../studio/catalogue.js";
import { getCatalogue, getCatalogueWithSource, saveCatalogue, categoryContext } from "../studio/catalog.js";
import { syncDiscordCatalog } from "../studio/catalog.js";
import { buildExport, anonymizePerson, emailTag, retentionMonths } from "./authRoutes.js";
import { EMAIL_RE } from "../services/verificationFlow.js";

import { isTextLikeType, isForumLikeType } from "../utils/channelName.js";
const DEMANDE_STATUTS = ["nouvelle", "en_cours", "traitee", "refusee"] as const;
const AVIS_ACTIONS: AvisAction[] = ["approve", "reject", "unpublish", "hide", "show", "feature", "unfeature"];
export const DEVIS_STATUTS = ["nouvelle", "a_etudier", "infos_necessaires", "en_preparation", "envoye", "accepte", "refuse"];
const IMPORTANT_STATUS = new Set(["attente_validation", "en_production", "en_revision", "termine", "annule"]);
const ACTOR = "admin-site";

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const param = (req: Request, k: string) => String(req.params[k] ?? "");
const fail = (res: Response, e: unknown, code = 500) => {
  console.error("[STUDIO API]", e);
  res.status(code).json({ error: e instanceof Error && code !== 500 ? e.message : "Opération impossible : rien n'a été enregistré. Consultez les logs du bot." });
};

/** Routes d'administration : À MONTER APRÈS le middleware d'authentification (requireAuth). */
export function registerStudioRoutes(router: Router, client: BotClient, clearCache: () => void): void {
  // ───────────────────────── VUE D'ENSEMBLE ─────────────────────────
  router.get("/overview", async (_req, res) => {
    try {
      const [dTotal, dNouv, dEnCours, pAll, ticketsOpen, avisApproved, avisPending, realisations, audit, lastDemandes] = await Promise.all([
        db.demande.count({ where: { archived: false } }),
        db.demande.count({ where: { archived: false, statut: "nouvelle" } }),
        db.demande.count({ where: { archived: false, statut: "en_cours" } }),
        db.projet.groupBy({ by: ["statut"], where: { archived: false }, _count: { _all: true } }),
        db.ticket.count({ where: { status: { in: ["open", "claimed", "in_progress"] } } }),
        db.avis.count({ where: { status: "approved" } }),
        db.avis.count({ where: { status: "pending" } }),
        db.realisation.count(),
        db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
        db.demande.findMany({ where: { archived: false }, orderBy: { createdAt: "desc" }, take: 5,
          select: { id: true, ref: true, demandeur: true, marque: true, typePub: true, statut: true, source: true, createdAt: true } }),
      ]);
      const by = Object.fromEntries(pAll.map(p => [p.statut, p._count._all])) as Record<string, number>;
      const sum = (keys: string[]) => keys.reduce((n, k) => n + (by[k] ?? 0), 0);
      res.json({
        demandes: { total: dTotal, nouvelles: dNouv, enCours: dEnCours },
        projets:  { total: Object.values(by).reduce((a, b) => a + b, 0), enAttente: sum(["nouvelle_demande", "a_etudier", "devis_a_preparer", "attente_validation"]),
                    enCours: sum(["en_production", "en_revision"]), termines: sum(["termine"]), annules: sum(["annule"]), parStatut: by },
        tickets:  { ouverts: ticketsOpen },
        avis:     { approuves: avisApproved, enAttente: avisPending },
        realisations,
        activite: audit, dernieresDemandes: lastDemandes,
      });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── DEMANDES ─────────────────────────
  router.get("/demandes", async (req, res) => {
    try {
      const q = str(req.query["q"], 80), statut = str(req.query["statut"], 20), archived = req.query["archived"] === "1";
      const type = str(req.query["type"], 10), devisStatut = str(req.query["devisStatut"], 30);
      const rows = await db.demande.findMany({
        where: { archived, ...(statut ? { statut } : {}), ...(type ? { type } : {}), ...(devisStatut ? { devisStatut } : {}),
          ...(q ? { OR: [{ ref: { contains: q, mode: "insensitive" } }, { demandeur: { contains: q, mode: "insensitive" } }, { marque: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] } : {}) },
        orderBy: { createdAt: "desc" }, take: 200,
      });
      res.json({ demandes: rows });
    } catch (e) { fail(res, e); }
  });
  router.get("/demandes/:id", async (req, res) => {
    try {
      const d = await db.demande.findUnique({ where: { id: param(req, "id") } });
      if (!d) { res.status(404).json({ error: "Demande introuvable." }); return; }
      const historique = await db.auditLog.findMany({ where: { objetType: "demande", objetId: d.id }, orderBy: { createdAt: "desc" }, take: 50 });
      res.json({ demande: d, historique });
    } catch (e) { fail(res, e); }
  });
  router.post("/demandes", async (req, res) => {
    const b = req.body ?? {};
    if (!str(b.demandeur, 120) || !str(b.description, 3000)) { res.status(400).json({ error: "Demandeur et description requis." }); return; }
    try {
      const d = await createDemande({ source: "manuel", demandeur: b.demandeur, marque: b.marque, typePub: b.typePub, description: b.description,
        format: b.format, duree: b.duree, budget: b.budget, contact: b.contact, references: b.references, discordId: str(b.discordId, 30) }, ACTOR);
      res.status(201).json({ demande: d });
    } catch (e) { fail(res, e); }
  });
  router.patch("/demandes/:id", async (req, res) => {
    const b = req.body ?? {}; const id = param(req, "id");
    const data: Record<string, unknown> = {};
    if ("statut" in b) { if (!DEMANDE_STATUTS.includes(b.statut)) { res.status(400).json({ error: "Statut invalide." }); return; } data["statut"] = b.statut; }
    if ("archived" in b) data["archived"] = !!b.archived;
    if ("devisStatut" in b) {
      if (!DEVIS_STATUTS.includes(b.devisStatut)) { res.status(400).json({ error: "Statut de devis invalide." }); return; }
      const cur = await db.demande.findUnique({ where: { id }, select: { type: true, devisStatut: true } });
      if (!cur) { res.status(404).json({ error: "Demande introuvable." }); return; }
      if (cur.type !== "devis") { res.status(400).json({ error: "Cette demande n'est pas une demande de devis." }); return; }
      // « Accepté » n'est JAMAIS automatique : confirmation explicite d'un membre autorisé requise.
      if (b.devisStatut === "accepte") {
        if (b.confirmerAcceptation !== true) { res.status(400).json({ error: "L'acceptation du devis doit être confirmée explicitement." }); return; }
        data["devisConfirmePar"] = ACTOR; data["devisConfirmeAt"] = new Date();
      } else if (cur.devisStatut === "accepte") { data["devisConfirmePar"] = null; data["devisConfirmeAt"] = null; }
      data["devisStatut"] = b.devisStatut;
    }
    if (!Object.keys(data).length) { res.status(400).json({ error: "Rien à modifier." }); return; }
    try {
      const before = "statut" in data ? await db.demande.findUnique({ where: { id }, select: { statut: true } }) : null;
      const d = await db.demande.update({ where: { id }, data });
      await logAudit({ action: "demande.modifiee", objetType: "demande", objetId: id, auteur: ACTOR, details: JSON.stringify(data) });
      if (before && before.statut !== d.statut) void notifyClientStatus(id, before.statut);   // e-mail au client, jamais bloquant
      res.json({ demande: d });
    } catch (e) { fail(res, e); }
  });
  router.post("/demandes/:id/convertir", async (req, res) => {
    try {
      const d = await db.demande.findUnique({ where: { id: param(req, "id") } });
      if (!d) { res.status(404).json({ error: "Demande introuvable." }); return; }
      if (d.projetId) { res.status(409).json({ error: "Cette demande est déjà liée à un projet." }); return; }
      // PHASE 5 : le projet reprend le service, la prestation et la formule de la demande (instantané), et les réponses utiles aux champs de suivi de CE service
      const snap = parseJson<Record<string, unknown>>(d.donnees);
      const services = Array.isArray(snap["services"]) ? (snap["services"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
      const formuleKey = typeof snap["formule"] === "string" ? snap["formule"] : null;
      const cat = await getCatalogue();
      const serviceKey = services[0] && cat.services.some(sv => sv.key === services[0]) ? services[0] : null;
      const answers = (snap["details"] && typeof snap["details"] === "object" ? snap["details"] : {}) as Record<string, string>;
      const details: ProjectDetails = {};
      for (const sec of projectFieldSections(cat, serviceKey, formuleKey)) {
        const f: Record<string, string> = {};
        for (const fld of sec.fields) { const v = answers[fld.name]; if (typeof v === "string" && v.trim()) f[fld.name] = v.trim().slice(0, 1000); }
        if (sec.service === serviceKey) for (const [k, v] of [["duree", d.duree], ["format", d.format]] as const) if (v && !f[k] && sec.fields.some(x => x.name === k)) f[k] = v;   // seulement si CE service a ce champ de suivi
        if (Object.keys(f).length) details[sec.service] = f;
      }
      const label = d.typePub ?? "Projet";
      const p = await createProjet({ titre: d.marque ? `${d.marque} — ${label}` : `${label} — ${d.demandeur ?? d.ref}`,
        clientNom: d.demandeur, clientDiscordId: d.discordId, marque: d.marque, typePub: d.typePub, description: d.description, format: d.format, duree: d.duree, demandeId: d.id,
        serviceKey, prestationId: d.prestationId, formuleKey, details }, ACTOR);
      await db.demande.update({ where: { id: d.id }, data: { projetId: p.id, statut: "en_cours" } });
      await logAudit({ action: "demande.convertie", objetType: "demande", objetId: d.id, auteur: ACTOR, details: `→ ${p.ref}` });
      res.status(201).json({ projet: p });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── PROJETS ─────────────────────────
  const projetData = async (b: Record<string, unknown>, partial: boolean) => {
    const st = await getSettings(); const d: Record<string, unknown> = {}; const err: string[] = []; const cat = await getCatalogue();
    if ("titre" in b || !partial) { const t = str(b["titre"], 140); if (!t) err.push("Titre requis."); else d["titre"] = t; }
    if ("statut" in b) { if (typeof b["statut"] === "string" && st.statuts.some(s => s.key === b["statut"])) d["statut"] = b["statut"]; else err.push("Statut inconnu."); }
    for (const [k, max] of [["clientNom", 120], ["clientDiscordId", 30], ["marque", 120], ["typePub", 80], ["description", 3000], ["format", 80], ["duree", 80]] as const)
      if (k in b) d[k] = str(b[k], max);
    for (const k of ["datePrevue", "dateDebut", "dateLivraisonReelle"] as const) if (k in b) {
      if (!b[k]) d[k] = null;
      else { const dt = new Date(String(b[k])); if (isNaN(dt.getTime())) err.push(`Date invalide (${k}).`); else d[k] = dt; }
    }
    if ("serviceKey" in b) { const v = str(b["serviceKey"], 30); if (v && !cat.services.some(sv => sv.key === v)) err.push("Service inconnu."); else d["serviceKey"] = v; }
    if ("formuleKey" in b) { const v = str(b["formuleKey"], 30); if (v && !cat.formules.some(f => f.key === v)) err.push("Formule inconnue."); else d["formuleKey"] = v; }
    if ("prestationId" in b) { const v = str(b["prestationId"], 40); if (v && !(await db.prestation.findUnique({ where: { id: v }, select: { id: true } }))) err.push("Prestation inconnue."); else d["prestationId"] = v; }
    if ("details" in b) { const r = sanitizeDetails(b["details"], cat); if (!r.ok) err.push(r.error); else d["details"] = JSON.stringify(r.details); }
    if ("archived" in b) d["archived"] = !!b["archived"];
    return { d, err };
  };
  router.get("/projets", async (req, res) => {
    try {
      const q = str(req.query["q"], 80), statut = str(req.query["statut"], 40), service = str(req.query["service"], 30), archived = req.query["archived"] === "1";
      const rows = await db.projet.findMany({
        where: { archived, ...(statut ? { statut } : {}), ...(service ? { serviceKey: service } : {}),
          ...(q ? { OR: [{ ref: { contains: q, mode: "insensitive" } }, { titre: { contains: q, mode: "insensitive" } }, { marque: { contains: q, mode: "insensitive" } }, { clientNom: { contains: q, mode: "insensitive" } }] } : {}) },
        orderBy: { updatedAt: "desc" }, take: 200,
      });
      res.json({ projets: rows, statuts: (await getSettings()).statuts });
    } catch (e) { fail(res, e); }
  });
  router.get("/projets/:id", async (req, res) => {
    try {
      const p = await db.projet.findUnique({ where: { id: param(req, "id") } });
      if (!p) { res.status(404).json({ error: "Projet introuvable." }); return; }
      const historique = await db.auditLog.findMany({ where: { objetType: "projet", objetId: p.id }, orderBy: { createdAt: "desc" }, take: 50 });
      res.json({ projet: p, historique, notes: parseJson<unknown[]>(p.notes || "[]"), changes: parseJson<unknown[]>(p.historique === "{}" ? "[]" : p.historique), sections: projectFieldSections(await getCatalogue(), p.serviceKey, p.formuleKey), statuts: (await getSettings()).statuts });
    } catch (e) { fail(res, e); }
  });
  router.post("/projets", async (req, res) => {
    try {
      const { d, err } = await projetData(req.body ?? {}, false);
      if (err.length) { res.status(400).json({ error: err.join(" ") }); return; }
      const p = await createProjet({ titre: d["titre"] as string, statut: d["statut"] as string | undefined, clientNom: d["clientNom"] as string | null | undefined,
        clientDiscordId: d["clientDiscordId"] as string | null | undefined, marque: d["marque"] as string | null | undefined, typePub: d["typePub"] as string | null | undefined,
        description: d["description"] as string | null | undefined, format: d["format"] as string | null | undefined, duree: d["duree"] as string | null | undefined,
        datePrevue: d["datePrevue"] as Date | null | undefined, serviceKey: d["serviceKey"] as string | null | undefined, prestationId: d["prestationId"] as string | null | undefined,
        formuleKey: d["formuleKey"] as string | null | undefined, dateDebut: d["dateDebut"] as Date | null | undefined, dateLivraisonReelle: d["dateLivraisonReelle"] as Date | null | undefined,
        details: d["details"] ? (JSON.parse(d["details"] as string) as ProjectDetails) : {} }, ACTOR);
      res.status(201).json({ projet: p });
    } catch (e) { fail(res, e); }
  });
  router.patch("/projets/:id", async (req, res) => {
    try {
      const id = param(req, "id");
      const before = await db.projet.findUnique({ where: { id } });
      if (!before) { res.status(404).json({ error: "Projet introuvable." }); return; }
      const { d, err } = await projetData(req.body ?? {}, true);
      if (err.length) { res.status(400).json({ error: err.join(" ") }); return; }
      if (!Object.keys(d).length) { res.status(400).json({ error: "Rien à modifier." }); return; }
      const changes = diffProjet(before as unknown as Record<string, unknown>, d, ACTOR);
      const p = await db.projet.update({ where: { id }, data: { ...d, ...(changes.length ? { historique: appendHistory(before.historique, changes) } : {}) } });
      const st = await getSettings();
      const label = (k: string) => st.statuts.find(s => s.key === k)?.label ?? k;
      if (d["statut"] && d["statut"] !== before.statut) {
        await logAudit({ action: "projet.statut", objetType: "projet", objetId: id, auteur: ACTOR, details: `${label(before.statut)} → ${label(String(d["statut"]))}` });
        if (IMPORTANT_STATUS.has(String(d["statut"])))
          await notifyStudio(client, "statut_projet", { title: "Statut de projet modifié", description: `**${p.ref}** — ${p.titre}\n${label(before.statut)} → **${label(String(d["statut"]))}**`, dedupeKey: `${id}:${d["statut"]}` });
      } else {
        await logAudit({ action: d["archived"] !== undefined ? (d["archived"] ? "projet.archive" : "projet.desarchive") : "projet.modifie", objetType: "projet", objetId: id, auteur: ACTOR });
      }
      res.json({ projet: p });
    } catch (e) { fail(res, e); }
  });
  router.post("/projets/:id/notes", async (req, res) => {
    const text = str(req.body?.text, 1500);
    if (!text) { res.status(400).json({ error: "Note vide." }); return; }
    try {
      const id = param(req, "id");
      const p = await db.projet.findUnique({ where: { id } });
      if (!p) { res.status(404).json({ error: "Projet introuvable." }); return; }
      let notes: { at: string; by: string; text: string }[] = []; try { notes = JSON.parse(p.notes); } catch { /* repart de zéro */ }
      notes.unshift({ at: new Date().toISOString(), by: ACTOR, text });
      const up = await db.projet.update({ where: { id }, data: { notes: JSON.stringify(notes.slice(0, 200)) } });
      await logAudit({ action: "projet.note", objetType: "projet", objetId: id, auteur: ACTOR });
      res.status(201).json({ projet: up });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── JOURNAL ─────────────────────────
  router.get("/audit", async (req, res) => {
    try {
      const type = str(req.query["type"], 30), limit = Math.min(200, Math.max(1, Number(req.query["limit"]) || 60));
      res.json({ logs: await db.auditLog.findMany({ where: type ? { objetType: type } : {}, orderBy: { createdAt: "desc" }, take: limit }) });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── RÉGLAGES STUDIO ─────────────────────────
  router.get("/studio/settings", async (_req, res) => {
    try { res.json({ settings: await getSettings(), events: NOTIFY_EVENTS }); } catch (e) { fail(res, e); }
  });
  router.put("/studio/settings", async (req, res) => {
    try {
      const saved = await saveSettings(req.body);
      await logAudit({ action: "config.studio", objetType: "config", auteur: ACTOR, details: "réglages studio mis à jour" });
      clearCache();
      res.json({ settings: saved });
    } catch (e) { fail(res, e); }
  });
  router.get("/studio/channels", async (_req, res) => {
    const g = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    res.json({
      channels: g ? g.channels.cache.filter(c => isTextLikeType(c.type)).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)) : [],
      forums:   g ? g.channels.cache.filter(c => isForumLikeType(c.type)).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)) : [],
      categories: g ? g.channels.cache.filter(c => c.type === ChannelType.GuildCategory).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)) : [],
      roles:    g ? g.roles.cache.filter(r => r.id !== g.id && !r.managed).map(r => ({ id: r.id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name)) : [],
      ai: { configured: !!process.env["AI_API_KEY"] },        // booléen uniquement : jamais la clé
    });
  });

  // ───────────────────────── CATALOGUE CENTRAL : services et formules (voir studio/catalogue.ts) ─────────────────────────
  router.get("/studio/catalogue", async (_req, res) => {
    try {
      const { catalogue, source } = await getCatalogueWithSource();
      res.json({ catalogue, source, defaults: DEFAULT_CATALOGUE, icons: ICONS, ticketCategories: await activeTicketCategoryKeys(), ticketCategoryList: await listTicketCategories(), defaultProjectFields: DEFAULT_PROJECT_FIELDS });
    } catch (e) { fail(res, e); }
  });
  router.put("/studio/catalogue", async (req, res) => {
    try {
      const r = await saveCatalogue(req.body?.catalogue);
      if (!r.ok) { res.status(400).json({ error: "Catalogue invalide : rien n'a été enregistré.", errors: r.errors }); return; }
      await logAudit({ action: "catalogue.update", objetType: "catalogue", auteur: ACTOR, details: `${r.catalogue.services.length} service(s), ${r.catalogue.formules.length} formule(s)` });
      res.json({ ok: true, catalogue: r.catalogue, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  // ── Catégories de tickets dynamiques (PHASE 5) : création, libellés FR/EN, activation, archivage — jamais de suppression ──
  const tcBody = (b: Record<string, unknown>) => {
    const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    return { labelFr: s(b["labelFr"], 60), labelEn: s(b["labelEn"], 60), emoji: s(b["emoji"], 8), descriptionFr: s(b["descriptionFr"], 200), descriptionEn: s(b["descriptionEn"], 200) };
  };
  router.get("/studio/ticket-category-list", async (_req, res) => { try { res.json({ categories: await listTicketCategories() }); } catch (e) { fail(res, e); } });
  router.post("/studio/ticket-category-list", async (req, res) => {
    const key = String(req.body?.key ?? "").trim(); const t = tcBody(req.body ?? {});
    if (!TICKET_CAT_KEY.test(key)) { res.status(400).json({ error: "Identifiant invalide (minuscules, chiffres, - et _ ; 2 à 30 caractères ; commence par une lettre)." }); return; }
    if (!t.labelFr) { res.status(400).json({ error: "Nom français requis." }); return; }
    try {
      if (await db.ticketCategorie.findUnique({ where: { key } })) { res.status(409).json({ error: "Cet identifiant existe déjà." }); return; }
      const maxOrdre = (await db.ticketCategorie.findMany({ select: { ordre: true } })).reduce((m: number, r: { ordre: number }) => Math.max(m, r.ordre), 0);
      const c = await db.ticketCategorie.create({ data: { key, labelFr: t.labelFr, labelEn: t.labelEn, emoji: t.emoji ?? "🎫", descriptionFr: t.descriptionFr ?? "", descriptionEn: t.descriptionEn, ordre: Math.min(maxOrdre + 1, 89) } });
      await refreshTicketCategoryCache();
      await logAudit({ action: "ticket.categorie.creee", objetType: "config", objetId: key, auteur: ACTOR, details: t.labelFr });
      res.status(201).json({ categorie: c });
    } catch (e) { fail(res, e); }
  });
  router.put("/studio/ticket-category-list/:key", async (req, res) => {
    const key = String(req.params["key"] ?? ""); const b = req.body ?? {}; const t = tcBody(b); const data: Record<string, unknown> = {};
    try {
      const cur = await db.ticketCategorie.findUnique({ where: { key } });
      if (!cur) { res.status(404).json({ error: "Catégorie introuvable." }); return; }
      if ("labelFr" in b) { if (!t.labelFr) { res.status(400).json({ error: "Nom français requis." }); return; } data["labelFr"] = t.labelFr; }
      for (const k of ["labelEn", "emoji", "descriptionFr", "descriptionEn"] as const) if (k in b) data[k] = k === "emoji" ? (t.emoji ?? "🎫") : k === "descriptionFr" ? (t.descriptionFr ?? "") : t[k];
      for (const k of ["actif", "archived"] as const) if (k in b) data[k] = !!b[k];
      const disabling = (data["archived"] === true && !cur.archived) || (data["actif"] === false && cur.actif);
      if (disabling) {
        if (key === "devis") { res.status(409).json({ error: "« devis » est la catégorie de repli : elle ne peut pas être archivée ou désactivée." }); return; }
        const used = (await getCatalogue()).services.filter(s => !s.archived && s.ticketCategory === key).map(s => s.nom.fr);
        if (used.length) { res.status(409).json({ error: `Catégorie utilisée par : ${used.join(", ")}. Changez d'abord la catégorie de ticket de ce(s) service(s).` }); return; }
      }
      const c = await db.ticketCategorie.update({ where: { key }, data });
      await refreshTicketCategoryCache();
      await logAudit({ action: "ticket.categorie.modifiee", objetType: "config", objetId: key, auteur: ACTOR, details: Object.keys(data).join(",") });
      res.json({ categorie: c });
    } catch (e) { fail(res, e); }
  });
  router.delete("/studio/ticket-category-list/:key", (_req, res) => { res.status(405).json({ error: "Les catégories de tickets ne se suppriment pas : archivez-la (les anciens tickets gardent leur catégorie)." }); });

  // ── RGPD : export et anonymisation d'une personne (par e-mail) ───────────────────────────────
  router.get("/studio/rgpd/export", async (req, res) => {
    const email = String(req.query["email"] ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 200) { res.status(400).json({ error: "Adresse e-mail invalide." }); return; }
    try {
      const data = await buildExport({ email });
      await logAudit({ action: "rgpd.export", objetType: "config", auteur: ACTOR, details: `personne#${emailTag(email)}` });
      res.setHeader("Content-Disposition", 'attachment; filename="export-donnees.json"');
      res.json(data);
    } catch (e) { fail(res, e); }
  });
  router.post("/studio/rgpd/anonymize", async (req, res) => {
    const email = String(req.body?.email ?? "").trim().toLowerCase(), scope = req.body?.scope === "complet" ? "complet" : "identite";
    if (!EMAIL_RE.test(email) || email.length > 200) { res.status(400).json({ error: "Adresse e-mail invalide." }); return; }
    if (String(req.body?.confirm ?? "").trim().toLowerCase() !== email) { res.status(400).json({ error: "Confirmation requise : retapez l'adresse e-mail." }); return; }
    try {
      const r = await anonymizePerson({ email }, scope);
      await logAudit({ action: "rgpd.anonymisation", objetType: "config", auteur: ACTOR, details: `personne#${emailTag(email)} ${scope} : ${r.demandes} demande(s), ${r.avis} avis, compte ${r.accountDeleted ? "supprimé" : "absent"}` });
      res.json({ ok: true, ...r, limits: ["Les messages déjà échangés dans les salons de tickets Discord ne sont pas modifiés : à traiter dans Discord si la personne le demande."] });
    } catch (e) { fail(res, e); }
  });
  router.get("/studio/rgpd/policy", (_req, res) => {
    res.json({ retentionMonths: retentionMonths(process.env), verificationCodes: "supprimés à l'expiration (10 minutes) puis purgés", sessionsClients: "supprimées à l'expiration", sessionsAdmin: "12 h glissantes, purgées 7 jours après expiration" });
  });
  // ── Rattachement de l'ancien catalogue (catégories de prestations) aux services : AUCUNE donnée supprimée ni déplacée en base
  router.get("/studio/catalogue/rattachement", async (_req, res) => {
    try {
      const { catalogue, cats, assignment } = await categoryContext();
      const nom = (id: string) => cats.find(c => c.id === id)?.nom ?? id;
      // Nombre de prestations (non archivées) par catégorie : lecture seule, pour que l'administrateur voie ce qu'il rattache
      const counts = new Map<string, number>();
      for (const row of await db.prestation.groupBy({ by: ["categorieId"], where: { archived: false }, _count: { _all: true } }).catch(() => [])) if (row.categorieId) counts.set(row.categorieId, row._count._all);
      const libres = new Set(catalogue.categoriesLibres ?? []);
      res.json({
        services: catalogue.services.map(s => ({ key: s.key, nom: s.nom.fr, actif: s.actif, categories: (assignment.byService[s.key] ?? []).map(id => ({ id, nom: nom(id), auto: id in assignment.auto, prestations: counts.get(id) ?? 0 })) })),
        orphans: assignment.orphans.map(id => ({ id, nom: nom(id), libre: libres.has(id), prestations: counts.get(id) ?? 0 })),
        // Rattachements que « Rattachement automatique » enregistrerait (déduits du nom, pas encore enregistrés)
        pendingAuto: Object.entries(assignment.auto).map(([catId, key]) => ({ categorieId: catId, categorie: nom(catId), service: key, serviceNom: catalogue.services.find(s => s.key === key)?.nom.fr ?? key })),
        categories: (await db.serviceCategorie.findMany({ orderBy: [{ ordre: "asc" }, { createdAt: "asc" }] })).map(c => ({ id: c.id, nom: c.nom, nomEn: c.nomEn, description: c.description, descriptionEn: c.descriptionEn, ordre: c.ordre, actif: c.actif, archived: c.archived, visibleDiscord: c.visibleDiscord, visibleSite: c.visibleSite, prestations: counts.get(c.id) ?? 0 })),
      });
    } catch (e) { fail(res, e); }
  });
  router.put("/studio/catalogue/rattachement", async (req, res) => {
    try {
      const { catalogue, cats } = await categoryContext();
      const assign = (req.body?.assign && typeof req.body.assign === "object" ? req.body.assign : {}) as Record<string, unknown>;
      let next = catalogue; let n = 0;
      for (const [catId, key] of Object.entries(assign)) {
        if (!cats.some(c => c.id === catId)) { res.status(400).json({ error: `Catégorie inconnue : ${catId}` }); return; }
        if (key !== null && (typeof key !== "string" || !catalogue.services.some(s => s.key === key))) { res.status(400).json({ error: `Service inconnu : ${String(key)}` }); return; }
        next = setCategoryService(next, catId, key as string | null); n++;
      }
      if (!n) { res.status(400).json({ error: "Aucun rattachement reçu." }); return; }
      const r = await saveCatalogue(next);
      if (!r.ok) { res.status(400).json({ error: "Rattachement refusé.", errors: r.errors }); return; }
      await logAudit({ action: "catalogue.rattachement", objetType: "catalogue", auteur: ACTOR, details: `${n} catégorie(s)` });
      res.json({ ok: true, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  router.post("/studio/catalogue/rattachement/auto", async (_req, res) => {
    try {
      const { catalogue, assignment } = await categoryContext();
      const next = persistAutoAssignments(catalogue, assignment.auto);
      const r = await saveCatalogue(next);
      if (!r.ok) { res.status(400).json({ error: "Rattachement refusé.", errors: r.errors }); return; }
      await logAudit({ action: "catalogue.rattachement.auto", objetType: "catalogue", auteur: ACTOR, details: `${Object.keys(assignment.auto).length} catégorie(s)` });
      res.json({ ok: true, rattachees: Object.keys(assignment.auto).length, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });
  /** Catégorie du service (créée si le service n'en a pas encore) : permet d'ajouter une première prestation à un service neuf. */
  router.post("/studio/catalogue/service-category", async (req, res) => {
    try {
      const key = typeof req.body?.serviceKey === "string" ? req.body.serviceKey : "";
      const { catalogue, assignment } = await categoryContext();
      const svc = catalogue.services.find(s => s.key === key);
      if (!svc) { res.status(404).json({ error: "Service inconnu." }); return; }
      const existing = assignment.byService[key]?.[0];
      if (existing) { res.json({ categorieId: existing, created: false }); return; }
      const ordre = await db.serviceCategorie.count();
      const cat = await db.serviceCategorie.create({ data: { nom: svc.nom.fr.slice(0, 100), description: svc.description.fr.slice(0, 400) || null, ordre } });
      const r = await saveCatalogue(setCategoryService(catalogue, cat.id, key));
      if (!r.ok) { res.status(400).json({ error: "Rattachement refusé.", errors: r.errors }); return; }
      await logAudit({ action: "catalogue.categorie.creee", objetType: "catalogue", objetId: cat.id, auteur: ACTOR, details: `catégorie du service ${key}` });
      res.status(201).json({ categorieId: cat.id, created: true, discord: await syncDiscordCatalog(client, ACTOR) });
    } catch (e) { fail(res, e); }
  });

  router.post("/studio/catalogue/reset", async (_req, res) => {
    try {
      // « valeurs d'origine » remet les 2 services et 2 formules par défaut (montage vidéo, serveurs Discord) à leur état initial, mais CONSERVE les services et formules que vous avez
      // ajoutés (jamais supprimés) ainsi que le rattachement des catégories (réglage, pas contenu).
      const cur = await getCatalogue(); const dflt = structuredClone(DEFAULT_CATALOGUE);
      const defKeysS = new Set(dflt.services.map(s => s.key)), defKeysF = new Set(dflt.formules.map(f => f.key));
      for (const s of dflt.services) { const old = cur.services.find(x => x.key === s.key); if (old?.categorieIds?.length) s.categorieIds = old.categorieIds; }
      const merged = { services: [...dflt.services, ...cur.services.filter(s => !defKeysS.has(s.key))], formules: [...dflt.formules, ...cur.formules.filter(f => !defKeysF.has(f.key))], ...(cur.categoriesLibres?.length ? { categoriesLibres: cur.categoriesLibres } : {}) };
      // Les anciens services (publicité IA, logo) ne reviennent jamais actifs : conservés mais ARCHIVÉS (historique).
      const r = await saveCatalogue(archiveLegacyEntries(merged).catalogue);
      if (!r.ok) { res.status(500).json({ error: "Valeurs par défaut invalides.", errors: r.errors }); return; }
      await logAudit({ action: "catalogue.reset", objetType: "catalogue", auteur: ACTOR, details: "retour aux valeurs d'origine (éléments ajoutés conservés)" });
      res.json({ ok: true, catalogue: r.catalogue });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── SALONS (registre central, voir studio/channelRegistry.ts) ─────────────────────────
  const guildContext = async () => {
    const g = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    const channels: ChannelLite[] = g ? [...g.channels.cache.values()].map(c => ({
      id: c.id, name: c.name,
      type: isTextLikeType(c.type) ? "text" : isForumLikeType(c.type) ? "forum" : c.type === ChannelType.GuildCategory ? "category" : "other",
    })) : [];
    const roles = g ? [...g.roles.cache.values()].filter(r => r.id !== g.id && !r.managed).map(r => ({ id: r.id, name: r.name })) : [];
    const categories = [...TICKET_CATEGORIES.filter(c => !c.hidden).map(c => ({ id: c.id as string, label: c.label })), ...(await listTicketCategories()).filter(c => !c.systeme && c.actif && !c.archived).map(c => ({ id: c.key, label: c.labelFr }))];
    return { guild: g ?? null, channels, roles, categories };
  };
  const parseIdList = (v: unknown): string[] => { try { const a = JSON.parse(String(v ?? "[]")); return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };

  router.get("/studio/channel-roles", async (_req, res) => {
    try {
      const { guild, channels, roles, categories } = await guildContext();
      const [cfg, st] = await Promise.all([db.config.findFirst(), getSettings()]);
      const defs = [...CHANNEL_ROLES, ...destinationRoles(categories)];
      const items = defs.map(def => {
        const manualId = (def.store === "config" ? (cfg as Record<string, unknown> | null)?.[def.field] : def.store === "settings" ? (st as unknown as Record<string, unknown>)[def.field] : st.ticketDestinations[def.field]) as string | null | undefined;
        const r = resolveRole(def, manualId ?? null, channels);
        return { key: def.key, label: def.label, group: def.group, kind: def.kind, usage: def.usage, manualId: manualId ?? null, status: r.status, manual: r.manual, detected: r.detected.slice(0, 5), effective: r.effective, canDetect: def.keywords.length > 0 };
      });
      res.json({
        connected: !!guild, items,
        staffRoles: { notifyRoleId: st.notifyRoleId, absenceManagerRoleIds: st.absenceManagerRoleIds, ticketSupportRoles: parseIdList((cfg as Record<string, unknown> | null)?.["ticketSupportRoles"]) },
        choices: {
          channels: channels.filter(c => c.type === "text").sort((a, b) => a.name.localeCompare(b.name)),
          forums: channels.filter(c => c.type === "forum").sort((a, b) => a.name.localeCompare(b.name)),
          categories: channels.filter(c => c.type === "category").sort((a, b) => a.name.localeCompare(b.name)),
          roles: roles.sort((a, b) => a.name.localeCompare(b.name)),
        },
      });
    } catch (e) { fail(res, e); }
  });

  router.put("/studio/channel-roles", async (req, res) => {
    try {
      const { guild, channels, roles, categories } = await guildContext();
      if (!guild) { res.status(503).json({ error: "Le bot n'est pas connecté à Discord : rien n'a été enregistré." }); return; }
      const plan = planChannelUpdate(req.body, { channels, roleIds: new Set(roles.map(r => r.id)), categories });
      if (!plan.saved.length) { res.status(400).json({ error: "Aucun réglage valide reçu.", ignored: plan.ignored }); return; }
      const cfg = await db.config.findFirst();
      if (Object.keys(plan.config).length) {
        if (!cfg) { res.status(500).json({ error: "Configuration du bot introuvable : rien n'a été enregistré." }); return; }
        await db.config.update({ where: { id: cfg.id }, data: plan.config });
      }
      if (Object.keys(plan.settings).length || Object.keys(plan.destinations).length) {
        const st = await getSettings();
        const dest = { ...st.ticketDestinations };
        for (const [k, v] of Object.entries(plan.destinations)) { if (v) dest[k] = v; else delete dest[k]; }
        await saveSettings({ ...st, ...plan.settings, ticketDestinations: dest });
      }
      invalidateConfigCache(); clearCache();
      await logAudit({ action: "config.salons", objetType: "config", auteur: ACTOR, details: plan.saved.join(", ") });
      res.json({ ok: true, saved: plan.saved, ignored: plan.ignored });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── MODÉRATION DES AVIS ─────────────────────────
  router.post("/avis/:id/moderate", async (req, res) => {
    const action = req.body?.action as AvisAction;
    if (!AVIS_ACTIONS.includes(action)) { res.status(400).json({ error: "Action invalide." }); return; }
    try { const r = await moderateAvis(client, param(req, "id"), action, ACTOR); clearCache(); res.json(r); }
    catch (e) { fail(res, e, e instanceof Error && e.message.includes("introuvable") ? 404 : e instanceof Error && e.message.startsWith("Seul") ? 400 : 500); }
  });
  // PHASE 5 : pas de suppression définitive d'un avis : on le masque / le dépublie (POST /avis/:id/moderate). Pour effacer l'identité de l'auteur : anonymisation RGPD.
  router.delete("/avis/:id", (_req, res) => { res.status(405).json({ error: "La suppression définitive n'existe plus : masquez ou dépubliez l'avis (modération), ou anonymisez son auteur (RGPD)." }); });

  // ───────────────────────── NOTES INTERNES DE TICKET ─────────────────────────
  router.post("/tickets/:id/notes", async (req, res) => {
    const text = str(req.body?.text, 1500);
    if (!text) { res.status(400).json({ error: "Note vide." }); return; }
    try {
      const id = param(req, "id");
      const t = await db.ticket.findUnique({ where: { id }, select: { notes: true } });
      if (!t) { res.status(404).json({ error: "Ticket introuvable." }); return; }
      let notes: unknown[] = []; try { notes = JSON.parse(t.notes); } catch { /* repart de zéro */ }
      notes.unshift({ at: new Date().toISOString(), by: ACTOR, text });
      await db.ticket.update({ where: { id }, data: { notes: JSON.stringify(notes.slice(0, 200)) } });
      await logAudit({ action: "ticket.note", objetType: "ticket", objetId: id, auteur: ACTOR });
      res.status(201).json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  // ───────────────────────── ABSENCES DU STAFF ─────────────────────────
  const ABS_STATUTS = ["en_attente", "acceptee", "refusee", "prise_en_compte"];
  router.get("/absences", async (req, res) => {
    try {
      const statut = str(req.query["statut"], 20), userId = str(req.query["userId"], 30);
      const from = req.query["from"] ? new Date(String(req.query["from"])) : null, to = req.query["to"] ? new Date(String(req.query["to"])) : null;
      const rows = await db.absence.findMany({
        where: { ...(statut ? { statut } : {}), ...(userId ? { userId } : {}),
          ...(from && !isNaN(from.getTime()) ? { dateRetourPrevue: { gte: from } } : {}), ...(to && !isNaN(to.getTime()) ? { dateDebut: { lte: to } } : {}) },
        orderBy: { dateDebut: "desc" }, take: 300,
      });
      const g = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
      res.json({ absences: rows.map(a => ({ ...a, membre: g?.members.cache.get(a.userId)?.displayName ?? null })) });
    } catch (e) { fail(res, e); }
  });
  router.patch("/absences/:id", async (req, res) => {
    const b = req.body ?? {}; const id = param(req, "id"); const data: Record<string, unknown> = {};
    if ("statut" in b) { if (!ABS_STATUTS.includes(b.statut)) { res.status(400).json({ error: "Statut invalide." }); return; } data["statut"] = b.statut; data["traitePar"] = ACTOR; data["traiteAt"] = new Date(); }
    if ("noteAdmin" in b) { data["noteAdmin"] = str(b.noteAdmin, 500); data["traitePar"] = ACTOR; data["traiteAt"] = new Date(); }
    if ("terminee" in b) { data["terminee"] = !!b.terminee; if (b.terminee) data["dateRetourReel"] = new Date(); }
    if (!Object.keys(data).length) { res.status(400).json({ error: "Rien à modifier." }); return; }
    try {
      const a = await db.absence.update({ where: { id }, data });
      await syncAbsencePost(client, id);   // étiquettes du post (statut / terminée)
      await logAudit({ action: "absence.modifiee", objetType: "config", objetId: id, auteur: ACTOR, details: Object.keys(data).join(",") });
      if (data["statut"]) {
        const u = await client.users.fetch(a.userId).catch(() => null);
        await u?.send({ content: `Votre déclaration d'absence a été marquée : ${String(data["statut"]).replace("_", " ")}.` }).catch(() => {});   // sans motif, best-effort
      }
      res.json({ absence: a });
    } catch (e) { fail(res, e, 404); }
  });
}
