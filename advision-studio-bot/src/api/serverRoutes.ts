// ═══════════════════════════════════════════════════════════════════════════════
// api/serverRoutes.ts — Suivi des serveurs Discord créés pour les clients (admin uniquement, monté après requireAuth).
// Réf. S-0001, liens demande/projet, avancement, statuts de création et de livraison, historique des modifications.
// Aucune suppression définitive : archivage réversible. Les actions réelles du bot (vérifier une invitation) passent par cette API.
// ═══════════════════════════════════════════════════════════════════════════════
import type { Router, Request, Response } from "express";
import type { BotClient } from "../client/BotClient.js";
import { db } from "../services/database.js";
import { logAudit } from "../studio/notify.js";
import { validateServerInput, diffServer, appendHistory, nextServerRef, parseJsonArray, INVITE_RE } from "../studio/serverCore.js";

const BY = "admin-site";
const param = (req: Request, k: string) => String(req.params[k] ?? "");
const fail = (res: Response, e: unknown) => { console.error("[SERVEURS API]", e); res.status(500).json({ error: "Opération impossible : rien n'a été enregistré. Consultez les logs du bot." }); };

export function registerServerRoutes(router: Router, client: BotClient): void {
  router.get("/serveurs", async (req, res) => {
    try {
      const q = String(req.query["q"] ?? "").trim().slice(0, 80), view = String(req.query["vue"] ?? "en_cours");   // en_cours | livres | archives | tous
      const where = { archived: view === "archives", ...(view === "en_cours" ? { deliveryStatus: { not: "livre" } } : view === "livres" ? { deliveryStatus: "livre" } : {}),
        ...(q ? { OR: [{ nom: { contains: q, mode: "insensitive" as const } }, { ref: { contains: q, mode: "insensitive" as const } }, { clientNom: { contains: q, mode: "insensitive" as const } }] } : {}) };
      res.json({ serveurs: await db.discordServer.findMany({ where: view === "tous" ? { ...(q ? { OR: where.OR } : {}) } : where, orderBy: { updatedAt: "desc" }, take: 200 }) });
    } catch (e) { fail(res, e); }
  });
  router.get("/serveurs/:id", async (req, res) => {
    try {
      const s = await db.discordServer.findUnique({ where: { id: param(req, "id") } });
      if (!s) { res.status(404).json({ error: "Serveur introuvable." }); return; }
      const [demande, projet] = await Promise.all([s.demandeId ? db.demande.findUnique({ where: { id: s.demandeId }, select: { id: true, ref: true, demandeur: true, statut: true } }) : null,
        s.projetId ? db.projet.findUnique({ where: { id: s.projetId }, select: { id: true, ref: true, titre: true, statut: true } }) : null]);
      res.json({ serveur: s, demande, projet });
    } catch (e) { fail(res, e); }
  });
  router.post("/serveurs", async (req, res) => {
    const v = validateServerInput(req.body ?? {}, false);
    if (!v.ok) { res.status(400).json({ error: v.errors[0], errors: v.errors }); return; }
    try {
      const d = v.data;
      const miss = await missingLink(d.demandeId, d.projetId); if (miss) { res.status(400).json({ error: miss }); return; }
      for (let i = 0; i < 4; i++) {                               // course possible sur la référence : on retente sur conflit d'unicité
        const last = await db.discordServer.findFirst({ orderBy: { ref: "desc" }, select: { ref: true } });
        try {
          const s = await db.discordServer.create({ data: { ref: nextServerRef(last?.ref), nom: d.nom!, description: d.description ?? null, logoUrl: d.logoUrl ?? null, inviteUrl: d.inviteUrl ?? null,
            channelLinks: JSON.stringify(d.channelLinks ?? []), clientNom: d.clientNom ?? null, clientDiscordId: d.clientDiscordId ?? null, demandeId: d.demandeId ?? null, projetId: d.projetId ?? null,
            buildStatus: d.buildStatus ?? "a_creer", deliveryStatus: d.deliveryStatus ?? "non_livre", progress: d.progress ?? 0, prestations: JSON.stringify(d.prestations ?? []),
            historique: JSON.stringify(appendHistory([], BY, [{ champ: "création", avant: null, apres: d.nom! }])), ...(d.deliveryStatus === "livre" ? { deliveredAt: new Date() } : {}) } });
          await logAudit({ action: "serveur.cree", objetType: "serveur", objetId: s.id, auteur: BY, details: s.ref });
          res.status(201).json({ serveur: s }); return;
        } catch (e) { if ((e as { code?: string })?.code !== "P2002") throw e; }
      }
      res.status(409).json({ error: "Référence déjà prise, réessayez." });
    } catch (e) { fail(res, e); }
  });
  router.patch("/serveurs/:id", async (req, res) => {
    const v = validateServerInput(req.body ?? {}, true);
    if (!v.ok) { res.status(400).json({ error: v.errors[0], errors: v.errors }); return; }
    try {
      const id = param(req, "id"); const cur = await db.discordServer.findUnique({ where: { id } });
      if (!cur) { res.status(404).json({ error: "Serveur introuvable." }); return; }
      const d = v.data; const body = req.body ?? {};
      const miss = await missingLink(d.demandeId, d.projetId); if (miss) { res.status(400).json({ error: miss }); return; }
      const data: Record<string, unknown> = {};
      for (const k of ["nom", "description", "logoUrl", "inviteUrl", "clientNom", "clientDiscordId", "demandeId", "projetId", "buildStatus", "deliveryStatus", "progress"] as const) if (k in d) data[k] = (d as Record<string, unknown>)[k];
      if (d.channelLinks) data["channelLinks"] = JSON.stringify(d.channelLinks);
      if (d.prestations) data["prestations"] = JSON.stringify(d.prestations);
      if ("archived" in body) data["archived"] = !!body.archived;
      if (d.deliveryStatus === "livre" && cur.deliveryStatus !== "livre") data["deliveredAt"] = new Date();
      if (d.deliveryStatus && d.deliveryStatus !== "livre") data["deliveredAt"] = null;
      const changes = diffServer(cur, data);
      if (!changes.length) { res.json({ serveur: cur }); return; }
      const s = await db.discordServer.update({ where: { id }, data: { ...data, historique: JSON.stringify(appendHistory(parseJsonArray(cur.historique), BY, changes)) } });
      await logAudit({ action: "serveur.modifie", objetType: "serveur", objetId: id, auteur: BY, details: changes.map(c => c.champ).join(",") });
      res.json({ serveur: s });
    } catch (e) { fail(res, e); }
  });
  router.post("/serveurs/:id/notes", async (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 1000) : "";
    if (!text) { res.status(400).json({ error: "Note vide." }); return; }
    try {
      const id = param(req, "id"); const cur = await db.discordServer.findUnique({ where: { id }, select: { notes: true } });
      if (!cur) { res.status(404).json({ error: "Serveur introuvable." }); return; }
      const notes = [...parseJsonArray(cur.notes), { at: new Date().toISOString(), by: BY, text }].slice(-100);
      res.json({ serveur: await db.discordServer.update({ where: { id }, data: { notes: JSON.stringify(notes) } }) });
    } catch (e) { fail(res, e); }
  });
  // Action RÉELLE du bot : vérifier que l'invitation enregistrée est toujours valide (lecture seule côté Discord).
  router.post("/serveurs/:id/verifier-invitation", async (req, res) => {
    try {
      const s = await db.discordServer.findUnique({ where: { id: param(req, "id") }, select: { inviteUrl: true } });
      if (!s) { res.status(404).json({ error: "Serveur introuvable." }); return; }
      const m = s.inviteUrl ? INVITE_RE.exec(s.inviteUrl) : null;
      if (!m) { res.status(400).json({ error: "Aucun lien d'invitation Discord valide enregistré." }); return; }
      const inv = await client.fetchInvite(m[1]!).catch(() => null);
      if (!inv) { res.json({ valide: false }); return; }
      res.json({ valide: true, nom: inv.guild?.name ?? null, membres: inv.memberCount ?? null, expire: inv.expiresAt ? inv.expiresAt.toISOString() : null });
    } catch (e) { fail(res, e); }
  });
}

async function missingLink(demandeId?: string | null, projetId?: string | null): Promise<string | null> {
  if (demandeId && !await db.demande.findUnique({ where: { id: demandeId }, select: { id: true } })) return "Demande liée introuvable.";
  if (projetId && !await db.projet.findUnique({ where: { id: projetId }, select: { id: true } })) return "Projet lié introuvable.";
  return null;
}
