// ═══════════════════════════════════════════════════════════════════════════════
// api/siteRoutes.ts — Routes PUBLIQUES utilisées par le site web AdVision Studio
//
//  POST /api/public/contact/request-code  { name, email, lang, formule, marque?, details{}, message?, budget?, website? }   (formule : pub | logo | pub_logo | montage | discord | discord_logo)
//        → envoie un code à 6 chiffres par e-mail, renvoie { ok, id }  (le code n'est JAMAIS renvoyé au navigateur)
//  POST /api/public/contact/verify        { id, code }
//        → si le code est bon : crée la Demande (D-0001…), prévient le staff sur Discord, renvoie { ok, ref }
//  POST /api/public/avis                  { nom, entreprise?, note, commentaire, website? }
//        → crée un avis « pending » (modération dans Discord ou sur le site) ; jamais publié automatiquement
//
// Sécurité : logique de code dans services/verificationFlow.ts (testée) — HMAC, 10 min, 5 essais atomiques, usage unique, 30 s entre deux envois,
// limites par IP et par e-mail,
// champ pot-de-miel `website`, aucune donnée sensible renvoyée.
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";
import type { Router, Request, Response } from "express";
import type { BotClient } from "../client/BotClient.js";
import { db } from "../services/database.js";
import { mailerConfigured } from "../services/mailer.js";
import { sendDemandeMails } from "../studio/mailRetry.js";
import { createRequestDemande } from "../studio/demandes.js";
import { getSitePrestation, publicPrestation, prestationSnapshot, resolveChosenOptions } from "../studio/catalog.js";
import { normalizeSiteRequest, describeRequest, activeServices, availableFormules, questionsFor, formuleRequiresBrand, type SiteRequest } from "../studio/catalogue.js";
import { getCatalogueWithSource, categoryContext } from "../studio/catalog.js";
import { createDemande } from "../studio/demandes.js";
import { notifyStudio } from "../studio/notify.js";
import { logAudit } from "../studio/notify.js";
import { avisModerationRow } from "../tickets/avis.js";
import { EMAIL_RE, createLimiter } from "../services/verificationFlow.js";
import { issueCode, checkCode } from "../services/verificationFlow.js";
import { verificationDeps, sendFlowError } from "../services/verificationFlow.js";
import { userFromRequest } from "../services/siteAuth.js";
import { demandeTicketRow } from "../studio/panels/router.js";


const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

const limited = createLimiter();


const fail = (res: Response, e: unknown) => {
  console.error("[SITE API]", e instanceof Error ? e.message : e);
  res.status(500).json({ error: "Opération impossible pour le moment. Réessayez dans quelques minutes." });
};

export function registerSiteRoutes(router: Router, client: BotClient): void {
  // ───────────── Statut public (pour la page de diagnostic du site) ─────────────
  // Uniquement des booléens : aucun secret, aucune valeur de configuration. Jamais mis en cache.
  router.get("/public/status", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const h = await client.healthCheck().catch(() => null);
    const origins = (process.env["ALLOWED_ORIGINS"] ?? "").split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
    res.json({
      ok: true,
      db: !!h?.dbOk,
      discord: client.isReady(),
      mail: mailerConfigured(),
      originAllowed: origins.length === 0 || origins.includes(String(req.headers.origin ?? "")),
      time: Date.now(),
    });
  });

  // ───────────── 0) Catalogue public : services et formules DISPONIBLES, avec leurs questions (page Services, formulaire) ─────────────
  router.get("/public/catalogue", async (_req: Request, res: Response) => {
    try {
      const { catalogue: c, source } = await getCatalogueWithSource();
      const formules = availableFormules(c);
      // Prestations détaillées de l'ancien catalogue (base), rattachées à chaque service ; tarif affiché UNIQUEMENT s'il a été saisi par l'équipe
      const { assignment } = await categoryContext();
      const pres = await db.prestation.findMany({
        where: { actif: true, archived: false, visibleSite: true, categorie: { is: { actif: true, archived: false, visibleSite: true } } },
        orderBy: [{ ordre: "asc" }, { createdAt: "asc" }], take: 200,
      }).catch(() => []);
      const prestationsOf = (key: string) => pres.filter(p => p.categorieId && (assignment.byService[key] ?? []).includes(p.categorieId))
        .map(p => publicPrestation(p));
      res.setHeader("Cache-Control", "public, max-age=60");
      res.json({
        source,
        services: activeServices(c).map(s => ({ key: s.key, nom: s.nom, description: s.description, points: s.points, icon: s.icon, requiresBrand: s.requiresBrand, aiNotice: s.aiNotice, questions: s.questions, prestations: prestationsOf(s.key) })),
        formules: formules.map(f => ({ key: f.key, nom: f.nom, description: f.description, services: f.services, requiresBrand: formuleRequiresBrand(c, f), questions: questionsFor(c, f) })),
      });
    } catch (e) { fail(res, e); }
  });

  // ───────────── 1) Demande de code ─────────────
  router.post("/public/contact/request-code", async (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (str(b.website, 50)) { res.json({ ok: true, id: "x" }); return; }   // pot de miel

    const name = str(b.name, 120), email = str(b.email, 200)?.toLowerCase();
    if (!name || !email || !EMAIL_RE.test(email)) {
      res.status(400).json({ code: "invalid_input", error: "Nom et e-mail valide requis." }); return;
    }
    const parsed = normalizeSiteRequest(b, (await getCatalogueWithSource()).catalogue);
    if (!parsed.ok) {
      res.status(400).json({ code: parsed.code, fields: parsed.missing, error: "Merci de compléter les champs obligatoires du formulaire." }); return;
    }
    const reqWithPrestation = await withPrestation(parsed.req, b.prestationId, b.options);
    if (typeof reqWithPrestation === "string") { res.status(400).json({ code: reqWithPrestation, error: PRESTATION_ERRORS[reqWithPrestation] }); return; }
    if (limited(`code-ip:${req.ip}`, 10, 3_600_000) || limited(`code-mail:${email}`, 3, 3_600_000)) {
      res.status(429).json({ code: "rate_limited", error: "Trop de demandes de code. Réessayez dans une heure." }); return;
    }
    if (!mailerConfigured()) {
      console.error("[SITE API] Envoi d'e-mail non configuré (RESEND_API_KEY/BREVO_API_KEY + MAIL_FROM_EMAIL).");
      res.status(503).json({ code: "mail_unavailable", error: "L'envoi d'e-mails n'est pas disponible pour le moment. Contactez-nous sur Discord." }); return;
    }
    try {
      const lang = b.lang === "en" ? "en" : "fr";
      const payload = JSON.stringify({ name, email, lang, req: reqWithPrestation });
      const r = await issueCode(verificationDeps(), { email, purpose: "contact", payload, name, lang });
      if (!r.ok) { sendFlowError(res, r); return; }
      res.json({ ok: true, id: r.id, expiresInSec: r.expiresInSec, cooldownSec: r.cooldownSec });   // le code n'est JAMAIS renvoyé
    } catch (e) { fail(res, e); }
  });

  // ───────────── 1 bis) Envoi direct : compte connecté dont l'e-mail est déjà vérifié par Google/Discord/code ─────────────
  router.post("/public/contact/submit", async (req: Request, res: Response) => {
    const user = await userFromRequest(req);
    if (!user || !user.email || !user.emailVerified) { res.status(401).json({ error: "Connectez-vous avec un compte dont l'e-mail est vérifié." }); return; }
    const b = req.body ?? {};
    const parsed = normalizeSiteRequest(b, (await getCatalogueWithSource()).catalogue);
    if (!parsed.ok) { res.status(400).json({ code: parsed.code, fields: parsed.missing, error: "Merci de compléter les champs obligatoires du formulaire." }); return; }
    const reqWithPrestation = await withPrestation(parsed.req, b.prestationId, b.options);
    if (typeof reqWithPrestation === "string") { res.status(400).json({ code: reqWithPrestation, error: PRESTATION_ERRORS[reqWithPrestation] }); return; }
    if (limited(`submit-user:${user.id}`, 5, 3_600_000) || limited(`submit-ip:${req.ip}`, 15, 3_600_000)) { res.status(429).json({ error: "Trop de demandes. Réessayez dans une heure." }); return; }
    try {
      const ref = await saveSiteDemande(client, reqWithPrestation, { name: str(b.name, 120) ?? user.name, email: user.email, lang: b.lang === "en" ? "en" : "fr", verified: "account", userId: user.id });
      res.status(201).json({ ok: true, ref });
    } catch (e) { fail(res, e); }
  });

  // ───────────── 2) Vérification du code → création de la demande ─────────────
  router.post("/public/contact/verify", async (req: Request, res: Response) => {
    if (limited(`verify-ip:${req.ip}`, 30, 3_600_000)) { res.status(429).json({ code: "rate_limited", error: "Trop de tentatives. Réessayez plus tard." }); return; }

    const r = await checkCode(verificationDeps(), { id: req.body?.id, code: req.body?.code, purpose: "contact" }).catch((e) => { console.error("[SITE API]", e instanceof Error ? e.message : e); return null; });
    if (!r) { res.status(500).json({ code: "server_error", error: "Vérification impossible pour le moment. Réessayez." }); return; }
    if (!r.ok) { sendFlowError(res, r); return; }

    try {
      const p = JSON.parse(r.payload) as Record<string, unknown>;
      const cat0 = (await getCatalogueWithSource()).catalogue;
      // Codes émis avant la mise à jour (ancien format de données) : on les normalise comme une demande « ancien formulaire ».
      const sr: SiteRequest | null = (p["req"] && typeof p["req"] === "object") ? (p["req"] as SiteRequest) : (() => { const x = normalizeSiteRequest(p, cat0); return x.ok ? x.req : null; })();
      if (!sr) throw new Error("demande illisible dans le code de vérification");
      const lang = p["lang"] === "en" ? "en" : "fr";
      const ref = await saveSiteDemande(client, sr, { name: (p["name"] as string) ?? null, email: String(p["email"] ?? ""), lang, verified: "code" });
      res.status(201).json({ ok: true, ref });
    } catch (e) {
      console.error("[SITE API]", e instanceof Error ? e.message : e);
      // Le code, valide, est consommé : on le dit clairement pour que le client recommence au lieu de croire que c'est envoyé
      res.status(500).json({ code: "save_failed", error: "Votre code était valide mais l'enregistrement a échoué. Aucune demande n'a été créée : redemandez un code et réessayez." });
    }
  });

  // ───────────── 3) Dépôt d'un avis depuis le site ─────────────
  router.post("/public/avis", async (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (str(b.website, 50)) { res.json({ ok: true }); return; }
    const user = await userFromRequest(req);                                   // compte connecté (facultatif)
    const nom = str(b.nom, 80) ?? user?.name ?? null, entreprise = str(b.entreprise, 80), commentaire = str(b.commentaire, 1000);
    const note = Number(b.note);
    if (!nom || !commentaire || commentaire.length < 10 || !Number.isInteger(note) || note < 1 || note > 5) {
      res.status(400).json({ error: "Nom, note (1 à 5) et commentaire (10 caractères min.) requis." }); return;
    }
    if (limited(`avis-ip:${req.ip}`, 3, 3_600_000)) { res.status(429).json({ error: "Trop d'avis envoyés. Réessayez plus tard." }); return; }

    try {
      const a = await db.avis.create({ data: {
        ticketId: `site-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`, userId: user ? `site:${user.id}` : "site", source: "site",
        auteurNom: entreprise ? `${nom} · ${entreprise}` : nom, note, commentaire, status: "pending",
      } });
      await logAudit({ action: "avis.soumis", objetType: "avis", objetId: a.id, auteur: "site", details: `${note}/5 via le site` });
      await notifyStudio(client, "avis", {
        title: `Nouvel avis du site à modérer — ${note}/5`, description: `Par **${a.auteurNom}**`,
        fields: [{ name: "Commentaire", value: commentaire.slice(0, 900), inline: false }], dedupeKey: a.id,
        components: [avisModerationRow(a.id)],
      });
      res.status(201).json({ ok: true });
    } catch (e) { fail(res, e); }
  });
}

/** Notifie le staff d'une demande du site et mémorise le résultat (relançable). Ne lève jamais d'erreur. */
export async function notifyDemandeSite(client: BotClient, demandeId: string): Promise<boolean> {
  try {
    const d = await db.demande.findUnique({ where: { id: demandeId } });
    if (!d || d.notifiedAt) return true;
    const ok = await notifyStudio(client, "demande", {
      title: "Nouvelle demande depuis le site (e-mail vérifié ✅)", description: `**${d.ref}** — ${d.demandeur ?? "—"}`,
      fields: [
        { name: "Formule", value: d.typePub ?? "—" }, { name: "Contact", value: d.contact ?? "—" }, { name: "Marque / projet", value: d.marque ?? "—" },
        ...((d.duree || d.format) ? [{ name: "Préférences vidéo (à confirmer)", value: [d.duree, d.format].filter(Boolean).join(" · "), inline: false }] : []),
        { name: "Détails de la demande", value: (d.description ?? "—").slice(0, 1000), inline: false },
      ], dedupeKey: d.id, components: [demandeTicketRow(d.id)],
    });
    if (ok) await db.demande.update({ where: { id: d.id }, data: { notifiedAt: new Date() } });
    else    await db.demande.update({ where: { id: d.id }, data: { notifyAttempts: { increment: 1 } } });
    return ok;
  } catch (e) {
    console.error("[SITE API] notification Discord impossible :", e instanceof Error ? e.message : e);
    return false;
  }
}



/**
 * Prestation détaillée choisie sur le site : doit exister, être proposée sur le site (service actif compris) et appartenir à un service de la formule ;
 * les options choisies doivent être des options ACTIVES et SÉLECTIONNABLES de cette prestation. Instantané (nom, tarif, options) enregistré avec la demande.
 * Renvoie la demande complétée, ou le code d'erreur à renvoyer au site.
 */
async function withPrestation(req: SiteRequest, prestationId: unknown, optionIds?: unknown): Promise<SiteRequest | "invalid_prestation" | "invalid_option"> {
  if (typeof prestationId !== "string" || !prestationId.trim()) return optionIds === undefined || (Array.isArray(optionIds) && optionIds.length === 0) ? req : "invalid_option";
  const p = await getSitePrestation(prestationId.trim().slice(0, 40)).catch(() => null);
  if (!p) return "invalid_prestation";
  if (p.categorieId) {
    const { assignment } = await categoryContext();
    const svc = assignment.serviceOf[p.categorieId];
    if (svc && !req.services.includes(svc)) return "invalid_prestation";     // prestation d'un autre service que la formule choisie
  }
  const chosen = resolveChosenOptions(p, optionIds);
  if (!chosen.ok) return "invalid_option";
  return { ...req, prestation: prestationSnapshot(p, chosen.chosen) };
}
const PRESTATION_ERRORS = {
  invalid_prestation: "Cette prestation n'est plus disponible.",
  invalid_option: "Une des options choisies n'est plus disponible.",
} as const;

/**
 * Enregistre UNE demande du site (quelle que soit la formule), puis notifie Discord et envoie les e-mails.
 * • enregistrement d'abord : si Discord ou l'e-mail échouent, la demande existe et les jobs de relance reprennent ;
 * • double soumission (même e-mail, même contenu, moins de 2 min) : on renvoie la référence existante, sans doublon.
 */
async function saveSiteDemande(
  client: BotClient, r: SiteRequest,
  who: { name: string | null; email: string; lang: "fr" | "en"; verified: "code" | "account"; userId?: string },
): Promise<string> {
  const contact = `${who.email} (${who.verified === "account" ? "compte vérifié" : "e-mail vérifié"})`;
  const { demande, duplicate } = await createRequestDemande(r, { source: "site", name: who.name, contact, lang: who.lang, email: who.email, siteUserId: who.userId ?? null });
  if (duplicate) return demande.ref;
  await notifyDemandeSite(client, demande.id);        // ne lève jamais d'erreur ; relance automatique (ready.ts) si Discord est indisponible
  await sendDemandeMails(demande.id);                 // ne lève jamais d'erreur ; relance automatique (ready.ts) si l'e-mail échoue
  return demande.ref;
}
