// ═══════════════════════════════════════════════════════════════════════════════
// apiRouter.ts — API REST JSON du bot AdVision Studio
//
// Destinée à un site externe (dashboard) hébergé séparément (Netlify/Vercel/
// autre) qui n'a pas accès au process du bot ni à sa base de données. Toutes
// les routes renvoient du JSON. CORS ouvert (le token porte la sécurité, pas
// l'origine — pratique pour un dashboard hébergé sur un domaine différent).
//
// Auth : POST /api/auth/login { password } → { token }
//        Toutes les autres routes exigent l'en-tête Authorization: Bearer <token>
// ═══════════════════════════════════════════════════════════════════════════════
import express, { type Request, type Response, type NextFunction } from "express";
import crypto from "node:crypto";
import { db, getCachedConfig, invalidateConfigCache } from "../services/database.js";
import type { BotClient } from "../client/BotClient.js";
import type { TextChannel } from "discord.js";
import { registerStudioRoutes } from "./studioRoutes.js";
import { registerCatalogRoutes, registerPublicCatalogRoutes } from "./catalogRoutes.js";
import { registerSiteRoutes } from "./siteRoutes.js";
import { normalizeExtras, parseVideoUrl, publicButton } from "../studio/serverCore.js";
import { fetchVimeoThumbnail } from "../studio/serverCore.js";
import { registerServerRoutes } from "./serverRoutes.js";
import { registerAuthRoutes } from "./authRoutes.js";
import { mailerConfigured, sendMail } from "../services/mailer.js";
import { EMAIL_RE } from "../services/verificationFlow.js";
import { resolveNotifyChannel } from "../studio/notify.js";
import { resolveRealisationsTarget } from "../studio/realisations.js";
import { logAudit } from "../studio/notify.js";
import { syncAbsencePost } from "../studio/absences.js";
import { sanitizeConfigUpdate } from "../services/staff.js";
import { protectionStatus } from "../services/protectionRuntime.js";
import { publicCache, PUBLIC_CACHE_TTL_MS } from "../services/siteAuth.js";
import { createRealisation, updateRealisation, deleteRealisation } from "../studio/realisations.js";
import { parseRealisationType } from "../services/forumPosts.js";
import { getCatalogue } from "../studio/catalog.js";
import { parseAdminAccounts, verifyAdminLogin } from "../services/adminSecurity.js";
import { registerAdminAuthRoutes } from "./adminAuthRoutes.js";
import { registerCspCollector, registerCspAdmin } from "./adminAuthRoutes.js";
import { clock } from "../studio/mailRetry.js";
import { registerSiteNewsRoutes } from "./siteNewsRoutes.js";
import { createOrionForApi, registerOrionRoutes, registerOrionAdminRoutes, registerWidgetRoutes } from "../orion/service.js";

export default function createApiRouter(client: BotClient) {
const router = express.Router();

// AdVision Studio AI (Orion) : sa route de chat a son propre parseur JSON (limite plus large) → montée AVANT le parseur global de 64 ko.
const orion = createOrionForApi();
registerOrionRoutes(router, orion);

router.use(express.json({ limit: "64kb" }));

// ── CORS ──────────────────────────────────────────────────────────────────────
// ALLOWED_ORIGINS="https://ton-site.com,https://www.ton-site.com" → seuls ces sites peuvent appeler l'API depuis un
// navigateur. Vide = ouvert à tous (déconseillé en production, un avertissement est affiché au démarrage).
const ALLOWED_ORIGINS = (process.env["ALLOWED_ORIGINS"] ?? "").split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean);
if (ALLOWED_ORIGINS.length === 0) console.warn("[API] ⚠️ ALLOWED_ORIGINS non défini — CORS ouvert à tous les sites. Renseigne l'URL de ton site en production.");

router.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", req.method === "GET" && req.path.startsWith("/public/") ? "public, max-age=15" : "no-store");
  const origin = String(req.headers.origin ?? "");
  // Production sans ALLOWED_ORIGINS : aucun site tiers autorisé (avant : « * »). En développement, l'ouverture reste possible.
  if (ALLOWED_ORIGINS.length === 0) { if (process.env["NODE_ENV"] !== "production") res.setHeader("Access-Control-Allow-Origin", "*"); }
  else if (ALLOWED_ORIGINS.includes(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Widget-Token");
  if (req.method === "OPTIONS") { res.sendStatus(204); return; }
  next();
});

// Widget Orion du site classique (budget dédié) : après le CORS, car le navigateur appelle le bot depuis le domaine du site.
registerWidgetRoutes(router, orion);

// Avertissements de sécurité au démarrage (mots de passe courts, entrées ADMIN_USERS invalides, CORS ouvert)
{
  const { accounts, warnings } = parseAdminAccounts(process.env);
  for (const w of warnings) console.warn(`[SÉCURITÉ] ${w}`);
  if (!accounts.length) console.warn("[SÉCURITÉ] Aucun compte administrateur : définissez ADMIN_PASSWORD ou ADMIN_USERS.");
  else if (accounts.length === 1 && accounts[0]!.name === "admin") console.warn("[SÉCURITÉ] Mot de passe administrateur partagé : pensez à ADMIN_USERS (un compte par personne) pour savoir qui fait quoi.");
}

// ── Connexion administrateur (PHASE 5) : sessions persistantes en base, anti-force-brute persistant, 2FA (voir adminAuthRoutes.ts) ──
const requireAuth = registerAdminAuthRoutes(router, ALLOWED_ORIGINS);
// Collecte des rapports CSP (publique, limitée, sans cookie) — AVANT l'authentification ; la synthèse admin est montée après.
registerCspCollector(router);

// ═══════════════════════════════════════════════════════════════════════════════
// ROUTES PUBLIQUES (sans authentification) — destinées au site officiel d'AdVision Studio
// (Next.js/Vercel, séparé de ce repo). Ne renvoient QUE des données déjà
// publiques par nature (avis, statistiques agrégées) : jamais d'ID Discord brut,
// jamais de contenu de ticket. Objectif : permettre au site public d'afficher
// de VRAIES statistiques/avis (jamais inventés), sans exposer le token admin.
//
// Petit cache mémoire (60s) pour éviter qu'un site à fort trafic ne tape la DB
// à chaque visiteur — ces chiffres n'ont de toute façon pas besoin d'être
// à la seconde près.
// ═══════════════════════════════════════════════════════════════════════════════

async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const hit = publicCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.data as T;
  const data = await compute();
  publicCache.set(key, { data, expiresAt: Date.now() + PUBLIC_CACHE_TTL_MS });
  return data;
}

router.get("/public/stats", async (_req, res) => {
  const stats = await cached("stats", async () => {
    const [delivered, avisAll, realisations, annonces] = await Promise.all([
      db.ticket.count({ where: { status: { in: ["delivered", "closed"] } } }),
      db.avis.findMany({ where: { hidden: false, status: "approved" }, select: { note: true } }),
      db.realisation.count({ where: { published: true } }),
      db.annonce.count({ where: { origine: "classique", statut: "publie" } }),
    ]);
    const noteMoyenne = avisAll.length ? avisAll.reduce((s, a) => s + a.note, 0) / avisAll.length : null;
    const distribution: Record<string, number> = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 };
    for (const a of avisAll) distribution[String(a.note)] = (distribution[String(a.note)] ?? 0) + 1;
    return {
      projetsRealises:    delivered,
      realisationsCount:  realisations,
      annoncesCount:      annonces,
      avisCount:          avisAll.length,
      noteMoyenne:        noteMoyenne !== null ? Math.round(noteMoyenne * 10) / 10 : null,
      distribution,
    };
  });
  res.json(stats);
});

// Avis publics : ?limit=1..30 · ?min=1..5 (note minimale) · ?featured=1 (mis en avant uniquement)
// Les avis masqués par le staff (/avis masquer) ne sortent jamais ici.
router.get("/public/avis", async (req, res) => {
  const limit    = Math.min(30, Math.max(1, Number(req.query["limit"]) || 6));
  const min      = Math.min(5, Math.max(1, Number(req.query["min"]) || 1));
  const featured = req.query["featured"] === "1";
  const list = await cached(`avis:${limit}:${min}:${featured}`, async () => {
    const rows = await db.avis.findMany({
      where:   { hidden: false, status: "approved", note: { gte: min }, ...(featured ? { featured: true } : {}), commentaire: { not: null } },
      orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
      take:    limit,
      select:  { id: true, note: true, commentaire: true, createdAt: true, userId: true, featured: true, source: true, auteurNom: true },
    });

    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    return Promise.all(rows.map(async r => {
      // Best-effort : prénom d'affichage public seulement (jamais l'ID brut).
      const member = guild && r.source === "discord" ? await guild.members.fetch(r.userId).catch(() => null) : null;
      return {
        id:          r.id,
        auteur:      r.auteurNom ?? member?.displayName ?? "Client AdVision Studio",
        note:        r.note,
        commentaire: r.commentaire,
        date:        r.createdAt,
        featured:    r.featured,
      };
    }));
  });
  res.json({ avis: list });
});

// Réalisations publiques : ?limit · ?type=produit|marque|promo|concept|social|autre · ?featured=1
const jsonArr = (v: string | null | undefined): string[] => { try { const a = JSON.parse(v ?? "[]"); return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
function publicRealisation(r: { type: string; videoUrl: string | null; gallery: string; features: string; [k: string]: unknown }) {
  const gallery = jsonArr(r.gallery), features = jsonArr(r.features);
  if (r.type === "svc:discord") { const { videoUrl, previewUrl, categorie, ...rest } = r; void videoUrl; void previewUrl; void categorie; return { ...rest, gallery, features, kind: "discord", cta: publicButton(r.type) }; }
  if (r.type === "svc:montage") { const { inviteUrl, extra, ...rest } = r; void inviteUrl; void extra; const v = parseVideoUrl(r.videoUrl); return { ...rest, gallery, features: [], kind: "montage", cta: publicButton(r.type), provider: v?.provider ?? null, embedUrl: v?.embedUrl ?? null }; }
  return { ...r, gallery, features, kind: "legacy", cta: null };
}
router.get("/public/realisations", async (req, res) => {
  const limit    = Math.min(60, Math.max(1, Number(req.query["limit"]) || 12));
  const type     = typeof req.query["type"] === "string" ? req.query["type"] : null;
  const featured = req.query["featured"] === "1";
  const list = await cached(`real:${limit}:${type}:${featured}`, () => db.realisation.findMany({
    where:   { published: true, ...(type ? { type } : {}), ...(featured ? { featured: true } : {}) },
    orderBy: [{ featured: "desc" }, { ordre: "asc" }, { createdAt: "desc" }],
    take:    limit,
    select:  { id: true, titre: true, description: true, marque: true, type: true, format: true, duree: true, videoUrl: true, imageUrl: true, featured: true, origine: true, createdAt: true,
               categorie: true, clientNom: true, previewUrl: true, gallery: true, realiseAt: true, inviteUrl: true, features: true, extra: true },
  }));
  // Chaque réalisation n'expose que les champs de son type ; la lecture intégrée (embedUrl) est calculée côté serveur.
  res.json({ realisations: (list as Parameters<typeof publicRealisation>[0][]).map(publicRealisation) });
});

// Annonces publiques (épinglées d'abord)
router.get("/public/annonces", async (req, res) => {
  const limit = Math.min(30, Math.max(1, Number(req.query["limit"]) || 6));
  const list = await cached(`ann:${limit}`, () => db.annonce.findMany({
    where:   { origine: "classique", statut: "publie" },     // jamais une actualité d'un autre site, ni brouillon / dépubliée / archivée
    orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
    take:    limit,
    select:  { id: true, idExterne: true, titre: true, contenu: true, categorie: true, imageUrl: true, lien: true, pinned: true, createdAt: true },
  }));
  res.json({ annonces: list });
});

registerPublicCatalogRoutes(router);
registerAuthRoutes(router);                 // connexion clients : Google / Discord / e-mail
registerSiteRoutes(router, client);   // site web : vérification e-mail, formulaire de contact, dépôt d'avis
registerSiteNewsRoutes(router, client, () => publicCache.clear());   // API serveur-à-serveur des actualités (clé d'API par site ; AVANT requireAuth, authentification propre)

router.use(requireAuth);
registerCspAdmin(router);
registerOrionAdminRoutes(router, orion);   // /admin/ai/* : session administrateur uniquement

// Toutes les routes ci-dessous exigent un token valide (vérifié côté serveur).
registerStudioRoutes(router, client, () => publicCache.clear());
registerServerRoutes(router, client);
registerCatalogRoutes(router, client);

// ═══════════════════════════════════════════════════════════════════════════════
// DASHBOARD — vue d'ensemble
// ═══════════════════════════════════════════════════════════════════════════════
// État des services (authentifié) — alimente l'onglet « État » du panel admin du site
router.get("/system", async (req, res) => {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const [h, notify, real, protection] = await Promise.all([client.healthCheck().catch(() => null), resolveNotifyChannel(client).catch(() => null), resolveRealisationsTarget(client).catch(() => null), guild ? protectionStatus(client, guild).catch(() => null) : null]);
  res.json({
    bot:    { ok: client.isReady(), ws: client.ws.ping, uptimeMin: Math.floor((h?.uptime ?? 0) / 60_000) },
    db:     { ok: h?.dbOk ?? false, ms: h?.db ?? null },
    email:  { ok: mailerConfigured() },
    cors:   { restreint: ALLOWED_ORIGINS.length > 0, origines: ALLOWED_ORIGINS },
    notify: { ok: !!notify?.channel, via: notify?.via ?? "?", channel: notify?.channel ? `#${notify.channel.name}` : null },
    realisations: { ok: !!real, kind: real?.kind ?? null, via: real?.via ?? "AUCUN forum/salon trouvé", channel: real ? `#${real.channel.name}` : null },
    protection,
    proxy:  { ip: req.ip ?? null, forwardedFor: String(req.headers["x-forwarded-for"] ?? "") || null, hops: Number.parseInt(process.env["TRUST_PROXY_HOPS"] ?? "1", 10) || 1 },
    oauth:  { google: !!(process.env["GOOGLE_CLIENT_ID"] && process.env["GOOGLE_CLIENT_SECRET"]), discord: !!(process.env["DISCORD_CLIENT_ID"] && process.env["DISCORD_CLIENT_SECRET"]) },
  });
});

// Boutons de test : vérifient pour de vrai l'envoi Discord et l'envoi d'e-mail (admin seulement)
router.post("/system/test-notify", async (_req, res) => {
  try {
    const { channel, via } = await resolveNotifyChannel(client);
    if (!channel) { res.status(400).json({ error: "Aucun salon de notifications. Choisissez-en un dans Réglages." }); return; }
    await channel.send({ content: "✅ Test AdVision Studio : les notifications du site arrivent bien dans ce salon.", allowedMentions: { parse: [] } });
    res.json({ ok: true, channel: `#${channel.name}`, via });
  } catch (e) { res.status(502).json({ error: `Discord a refusé l'envoi : ${e instanceof Error ? e.message : "erreur inconnue"}` }); }
});
router.post("/system/test-email", async (req, res) => {
  const to = typeof req.body?.to === "string" ? req.body.to.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(to)) { res.status(400).json({ error: "Adresse e-mail invalide." }); return; }
  if (!mailerConfigured()) { res.status(400).json({ error: "Aucun fournisseur d'e-mail configuré (BREVO_API_KEY ou RESEND_API_KEY + MAIL_FROM_EMAIL)." }); return; }
  try {
    await sendMail({ to, subject: "Test AdVision Studio", text: "Si vous lisez ce message, l'envoi d'e-mails du site fonctionne." });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: e instanceof Error ? e.message : "Envoi impossible." }); }   // détail visible : admin authentifié uniquement
});

router.get("/dashboard", async (_req, res) => {
  const [ticketsOuverts, ticketsClaimed, ticketsTotal, avisCount, promotionsCount, health] = await Promise.all([
    db.ticket.count({ where: { status: "open" } }),
    db.ticket.count({ where: { status: { in: ["claimed", "in_progress"] } } }),
    db.ticket.count(),
    db.avis.count(),
    db.promotion.count(),
    client.healthCheck().catch(() => ({ ws: 0, db: 0, uptime: 0 })),
  ]);

  res.json({
    bot: {
      username: client.user?.username ?? null,
      guild:    (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first())?.name ?? null,
      members:  (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first())?.memberCount ?? 0,
      ws:       health.ws,
      dbLatency: health.db,
      uptime:   health.uptime,
    },
    tickets: { open: ticketsOuverts, claimed: ticketsClaimed, total: ticketsTotal },
    avis:    { count: avisCount },
    promotions: { count: promotionsCount },
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TICKETS
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/tickets", async (req, res) => {
  const filter = String(req.query["statut"] ?? "actifs");
  const where  = filter === "tous" ? {} : filter === "fermes" ? { status: "closed" } : { status: { notIn: ["closed", "archived"] } };

  const tickets = await db.ticket.findMany({
    where,
    orderBy: { openedAt: "desc" },
    take: 200,
    include: { panel: { select: { name: true } } },
  });

  res.json({
    tickets: tickets.map(t => ({
      id: t.id, number: t.number, status: t.status,
      creatorId: t.creatorId, claimerId: t.claimerId,
      channelId: t.channelId, panelName: t.panel?.name ?? null,
      openedAt: t.openedAt, closedAt: t.closedAt, closedReason: t.closedReason,
      category: (() => { try { return JSON.parse(t.formResponses ?? "{}")["_category"] ?? null; } catch { return null; } })(),
    })),
  });
});

router.get("/tickets/:id", async (req, res) => {
  const t = await db.ticket.findUnique({
    where: { id: req.params["id"] },
    include: { panel: { select: { name: true } }, messages: { orderBy: { createdAt: "asc" }, take: 300 } },
  });
  if (!t) { res.status(404).json({ error: "Ticket introuvable." }); return; }

  let formData: Record<string, string> = {};
  try { formData = JSON.parse(t.formResponses ?? "{}"); } catch { /* ignore */ }

  res.json({
    id: t.id, number: t.number, status: t.status,
    creatorId: t.creatorId, claimerId: t.claimerId, channelId: t.channelId,
    panelName: t.panel?.name ?? null,
    openedAt: t.openedAt, closedAt: t.closedAt, closedReason: t.closedReason,
    formData, notes: (() => { try { return JSON.parse(t.notes); } catch { return []; } })(), demandeId: t.demandeId,
    messages: t.messages.map(m => ({ authorId: m.authorId, authorTag: m.authorTag, content: m.content, createdAt: m.createdAt })),
  });
});

router.post("/tickets/:id/close", async (req, res) => {
  const t = await db.ticket.findUnique({ where: { id: req.params["id"] } });
  if (!t) { res.status(404).json({ error: "Ticket introuvable." }); return; }
  if (t.status === "closed") { res.status(409).json({ error: "Déjà fermé." }); return; }

  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 300) : "Fermé depuis le panel admin";
  await db.ticket.update({ where: { id: t.id }, data: { status: "closed", closedAt: new Date(), closedReason: reason } });

  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const ch = guild?.channels.cache.get(t.channelId) as TextChannel | undefined;
  if (ch) {
    await ch.send({ content: `🔒 Ticket fermé depuis le panel admin.\n**Raison :** ${reason}` }).catch(() => {});
    setTimeout(() => ch.delete().catch(() => {}), 8_000);
  }

  res.json({ ok: true });
});

router.post("/tickets/refresh-panels", async (_req, res) => {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  if (!guild) { res.json({ refreshed: 0 }); return; }

  const { buildGenericPanelEmbed, buildGenericPanelRows, detectCategory } = await import("../tickets/genericStatusPanel.js");
  const tickets = await db.ticket.findMany({ where: { status: { notIn: ["closed", "archived"] } } });
  let refreshed = 0;

  for (const t of tickets) {
    const category = detectCategory(t.formResponses);
    if (!category) continue;
    const ch = guild.channels.cache.get(t.channelId) as TextChannel | undefined;
    if (!ch) continue;
    const numStr = String(t.number).padStart(4, "0");
    const msg = await ch.send({ embeds: [buildGenericPanelEmbed(category, numStr)], components: buildGenericPanelRows(category, t.id) }).catch(() => null);
    if (msg) { await db.ticket.update({ where: { id: t.id }, data: { statutPanelMessageId: msg.id } }).catch(() => {}); refreshed++; }
  }

  res.json({ refreshed });
});

// ═══════════════════════════════════════════════════════════════════════════════
// STATISTIQUES D'ACTIVITÉ
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/stats", async (_req, res) => {
  const tickets = await db.ticket.findMany();

  const countByStatus: Record<string, number> = {};
  for (const t of tickets) countByStatus[t.status] = (countByStatus[t.status] ?? 0) + 1;

  const avisAll = await db.avis.findMany();
  const noteMoy = avisAll.length ? avisAll.reduce((s, a) => s + a.note, 0) / avisAll.length : 0;

  const catCount = new Map<string, number>();
  for (const t of tickets) {
    try {
      const data = JSON.parse(t.formResponses ?? "{}") as Record<string, string>;
      const cat  = data["_category"] ?? "autre";
      catCount.set(cat, (catCount.get(cat) ?? 0) + 1);
    } catch { /* ignore */ }
  }

  const now = Date.now();
  const weeks: { label: string; total: number }[] = [];
  for (let w = 7; w >= 0; w--) {
    const start = now - (w + 1) * 7 * 86_400_000;
    const end   = now - w * 7 * 86_400_000;
    const total = tickets.filter(t => t.openedAt.getTime() >= start && t.openedAt.getTime() < end).length;
    const d = new Date(end - 86_400_000);
    weeks.push({ label: `${d.getDate()}/${d.getMonth() + 1}`, total });
  }

  res.json({
    ticketsTotal:    tickets.length,
    ticketsDelivered: (countByStatus["delivered"] ?? 0) + (countByStatus["closed"] ?? 0),
    ticketsRefused:  countByStatus["refused"] ?? 0,
    avisCount:       avisAll.length,
    noteMoyenne:     Math.round(noteMoy * 10) / 10,
    categories:      [...catCount.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    weeklyTickets:   weeks,
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/config", async (_req, res) => {
  const cfg = await getCachedConfig();
  // L'URL d'un webhook contient son jeton secret : on n'indique que s'il est défini
  res.json({ config: cfg ? { ...cfg, alertWebhookUrl: cfg.alertWebhookUrl ? "(défini)" : null } : cfg });
});

router.put("/config", async (req, res) => {
  const cfg = await db.config.findFirst();
  if (!cfg) { res.status(500).json({ error: "Config introuvable." }); return; }
  // Validation STRICTE (types, bornes, identifiants Discord) : voir services/securityConfig.ts (testé)
  const { data, ignored } = sanitizeConfigUpdate(req.body);
  if (Object.keys(data).length === 0) { res.status(400).json({ error: "Aucun réglage valide reçu.", ignored }); return; }
  await db.config.update({ where: { id: cfg.id }, data });
  invalidateConfigCache();
  void logAudit({ action: "config.securite", objetType: "config", auteur: "admin-site", details: Object.keys(data).join(", ") });
  res.json({ ok: true, saved: Object.keys(data), ignored });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PROMOTIONS
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/promotions", async (_req, res) => {
  const promotions = await db.promotion.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  res.json({ promotions: promotions.map(p => ({ ...p, byUserId: p.grantedBy })) });
});

// ═══════════════════════════════════════════════════════════════════════════════
// AVIS
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/avis", async (_req, res) => {
  const rows = await db.avis.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  // Nom lisible pour les avis venant de Discord (pseudo du serveur) — avis du site : nom saisi par le visiteur
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const avis = await Promise.all(rows.map(async (a) => {
    const member = guild && a.source === "discord" ? await guild.members.fetch(a.userId).catch(() => null) : null;
    return { ...a, auteur: a.auteurNom ?? member?.displayName ?? "Client Discord" };
  }));
  res.json({ avis });
});

// ═══════════════════════════════════════════════════════════════════════════════
// MODÉRATION
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/infractions", async (req, res) => {
  const activeOnly = req.query["actives"] === "true";
  const infractions = await db.infraction.findMany({
    where: activeOnly ? { active: true } : {},
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  res.json({ infractions });
});

// ═══════════════════════════════════════════════════════════════════════════════
// AUTRES MODULES (lecture seule pour l'instant)
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/giveaways", async (_req, res) => {
  const giveaways = await db.giveaway.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  res.json({ giveaways });
});

router.get("/sondages", async (_req, res) => {
  const sondages = await db.sondage.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  res.json({ sondages });
});

router.post("/sondages", async (req, res) => {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  if (!guild) { res.status(500).json({ error: "Aucun serveur connecté." }); return; }

  const { channelId, question, options, anonymous, durationMinutes } = req.body ?? {};
  const opts = Array.isArray(options) ? options.map((o: unknown) => String(o).trim()).filter(Boolean).slice(0, 10) : [];
  if (!channelId || !question || opts.length < 2) { res.status(400).json({ error: "channelId, question et au moins 2 options sont requis." }); return; }

  const ch = guild.channels.cache.get(String(channelId)) as TextChannel | undefined;
  if (!ch) { res.status(404).json({ error: "Salon introuvable sur le serveur." }); return; }

  const { buildSondageEmbed, buildVoteButtons } = await import("../commands/utility/sondage.js");

  const endsAt = durationMinutes ? new Date(Date.now() + Number(durationMinutes) * 60_000) : null;
  const votes: Record<string, string[]> = {};
  opts.forEach((_: string, idx: number) => { votes[String(idx)] = []; });

  const embed   = buildSondageEmbed(String(question).slice(0, 256), opts, votes, "Dashboard", endsAt, false, !!anonymous);
  const sondage = await db.sondage.create({
    data: { channelId: ch.id, authorId: "admin-site", question: String(question).slice(0, 256), options: JSON.stringify(opts), votes: JSON.stringify(votes), endsAt, anonymous: !!anonymous },
  });

  const buttons = buildVoteButtons(sondage.id, opts, false);
  const msg = await ch.send({ embeds: [embed], components: buttons }).catch(() => null);
  if (!msg) { await db.sondage.delete({ where: { id: sondage.id } }); res.status(500).json({ error: "Impossible de poster le sondage (permissions ?)." }); return; }

  await db.sondage.update({ where: { id: sondage.id }, data: { messageId: msg.id } });
  res.json({ ok: true, sondage });
});

router.post("/sondages/:id/end", async (req, res) => {
  const s = await db.sondage.findUnique({ where: { id: req.params["id"] } });
  if (!s) { res.status(404).json({ error: "Sondage introuvable." }); return; }
  if (s.ended) { res.status(409).json({ error: "Déjà terminé." }); return; }

  await db.sondage.update({ where: { id: s.id }, data: { ended: true } });

  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  const ch = guild?.channels.cache.get(s.channelId) as TextChannel | undefined;
  if (ch && s.messageId) {
    const { buildSondageEmbed, buildVoteButtons } = await import("../commands/utility/sondage.js");
    const options = JSON.parse(s.options) as string[];
    const votes   = JSON.parse(s.votes) as Record<string, string[]>;
    const embed   = buildSondageEmbed(s.question, options, votes, "Dashboard", s.endsAt, true, s.anonymous);
    const buttons = buildVoteButtons(s.id, options, true);
    await ch.messages.fetch(s.messageId).then(m => m.edit({ embeds: [embed], components: buttons })).catch(() => {});
  }

  res.json({ ok: true });
});

router.get("/suggestions", async (_req, res) => {
  const suggestions = await db.suggestion.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  res.json({ suggestions });
});

// ═══════════════════════════════════════════════════════════════════════════════
// STAFF — prise de service & absences
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/prise-de-service", async (req, res) => {
  const actifsOnly = req.query["actifs"] === "true";
  const sessions = await db.priseDeService.findMany({
    where:   actifsOnly ? { endedAt: null } : {},
    orderBy: { startedAt: "desc" },
    take:    200,
  });
  res.json({ sessions });
});

router.get("/absences", async (req, res) => {
  const activesOnly = req.query["actives"] === "true";
  const absences = await db.absence.findMany({
    where:   activesOnly ? { terminee: false } : {},
    orderBy: { dateRetourPrevue: "asc" },
    take:    200,
  });
  res.json({ absences });
});

router.post("/absences/:id/terminer", async (req, res) => {
  const a = await db.absence.findUnique({ where: { id: req.params["id"] } });
  if (!a) { res.status(404).json({ error: "Absence introuvable." }); return; }
  await db.absence.update({ where: { id: a.id }, data: { terminee: true, dateRetourReel: new Date() } });
  await syncAbsencePost(client, a.id);
  res.json({ ok: true });
});

router.patch("/suggestions/:id", async (req, res) => {
  const s = await db.suggestion.findUnique({ where: { id: req.params["id"] } });
  if (!s) { res.status(404).json({ error: "Suggestion introuvable." }); return; }

  const status = req.body?.status;
  if (!["approved", "rejected", "pending"].includes(status)) { res.status(400).json({ error: "Statut invalide." }); return; }
  const reviewNote = typeof req.body?.reviewNote === "string" ? req.body.reviewNote.slice(0, 500) : null;

  await db.suggestion.update({ where: { id: s.id }, data: { status, reviewNote } });
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// GIVEAWAYS — création/clôture (les jobs périodiques du bot gèrent déjà la fin auto)
// ═══════════════════════════════════════════════════════════════════════════════
router.post("/giveaways", async (req, res) => {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  if (!guild) { res.status(500).json({ error: "Aucun serveur connecté." }); return; }

  const { channelId, prize, description, winnersCount, durationMinutes } = req.body ?? {};
  if (!channelId || !prize || !durationMinutes) { res.status(400).json({ error: "channelId, prize et durationMinutes sont requis." }); return; }

  const ch = guild.channels.cache.get(String(channelId)) as TextChannel | undefined;
  if (!ch) { res.status(404).json({ error: "Salon introuvable sur le serveur." }); return; }

  const endsAt = new Date(Date.now() + Number(durationMinutes) * 60_000);
  const msg = await ch.send({
    content: `🎉 **GIVEAWAY** 🎉\n**${prize}**\n${description ? description + "\n" : ""}\nRéagis avec 🎉 pour participer — se termine <t:${Math.floor(endsAt.getTime() / 1000)}:R> !`,
  }).catch(() => null);
  if (!msg) { res.status(500).json({ error: "Impossible de poster le giveaway (permissions ?)." }); return; }
  await msg.react("🎉").catch(() => {});

  const g = await db.giveaway.create({
    data: {
      channelId: ch.id, messageId: msg.id, hostId: "admin-site",
      prize: String(prize).slice(0, 200), description: description ? String(description).slice(0, 500) : null,
      winnersCount: Math.max(1, Number(winnersCount) || 1), endsAt,
    },
  });

  clock.giveaways.note(endsAt);
  res.json({ ok: true, giveaway: g });
});

router.post("/giveaways/:id/end", async (req, res) => {
  const g = await db.giveaway.findUnique({ where: { id: req.params["id"] } });
  if (!g) { res.status(404).json({ error: "Giveaway introuvable." }); return; }
  if (!g.isActive) { res.status(409).json({ error: "Déjà terminé." }); return; }

  await db.giveaway.update({ where: { id: g.id }, data: { endsAt: new Date() } });
  res.json({ ok: true, note: "Le giveaway se terminera au prochain passage du job automatique (≤ 15s)." });
});

// ═══════════════════════════════════════════════════════════════════════════════
// COMMANDES PERSONNALISÉES — CRUD complet
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/commandes-custom", async (_req, res) => {
  const commands = await db.customCommand.findMany({ orderBy: { name: "asc" } });
  res.json({ commands });
});

router.post("/commandes-custom", async (req, res) => {
  const b = req.body ?? {};
  if (!b.name || !b.response) { res.status(400).json({ error: "name et response sont requis." }); return; }

  const name = String(b.name).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
  if (!name) { res.status(400).json({ error: "Nom invalide (lettres/chiffres/tirets uniquement)." }); return; }

  const existing = await db.customCommand.findUnique({ where: { name } });
  if (existing) { res.status(409).json({ error: "Cette commande existe déjà." }); return; }

  const cmd = await db.customCommand.create({
    data: {
      name, response: String(b.response).slice(0, 2000),
      embedEnabled: !!b.embedEnabled, embedTitle: b.embedTitle ? String(b.embedTitle).slice(0, 256) : null,
      embedColor: b.embedColor || null, cooldown: Math.max(0, Number(b.cooldown) || 0),
      deleteInvoke: !!b.deleteInvoke, isActive: b.isActive !== false,
    },
  });
  res.json({ ok: true, command: cmd });
});

router.put("/commandes-custom/:id", async (req, res) => {
  const existing = await db.customCommand.findUnique({ where: { id: req.params["id"] } });
  if (!existing) { res.status(404).json({ error: "Commande introuvable." }); return; }

  const b = req.body ?? {};
  const data: Record<string, unknown> = {};
  if ("response" in b) data["response"] = String(b.response).slice(0, 2000);
  if ("embedEnabled" in b) data["embedEnabled"] = !!b.embedEnabled;
  if ("embedTitle" in b) data["embedTitle"] = b.embedTitle ? String(b.embedTitle).slice(0, 256) : null;
  if ("embedColor" in b) data["embedColor"] = b.embedColor || null;
  if ("cooldown" in b) data["cooldown"] = Math.max(0, Number(b.cooldown) || 0);
  if ("deleteInvoke" in b) data["deleteInvoke"] = !!b.deleteInvoke;
  if ("isActive" in b) data["isActive"] = !!b.isActive;

  await db.customCommand.update({ where: { id: existing.id }, data });
  res.json({ ok: true });
});

router.delete("/commandes-custom/:id", async (req, res) => {
  const existing = await db.customCommand.findUnique({ where: { id: req.params["id"] } });
  if (!existing) { res.status(404).json({ error: "Commande introuvable." }); return; }
  await db.customCommand.delete({ where: { id: existing.id } });
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// MESSAGES COLLANTS (STICKY) — CRUD complet
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/sticky", async (_req, res) => {
  const stickies = await db.stickyMessage.findMany();
  res.json({ stickies });
});

router.post("/sticky", async (req, res) => {
  const b = req.body ?? {};
  if (!b.channelId || !b.content) { res.status(400).json({ error: "channelId et content sont requis." }); return; }

  const existing = await db.stickyMessage.findUnique({ where: { channelId: String(b.channelId) } });
  if (existing) { res.status(409).json({ error: "Un sticky existe déjà sur ce salon. Modifie-le ou supprime-le d'abord." }); return; }

  const sticky = await db.stickyMessage.create({
    data: { channelId: String(b.channelId), content: String(b.content).slice(0, 2000), isActive: b.isActive !== false },
  });
  res.json({ ok: true, sticky });
});

router.put("/sticky/:id", async (req, res) => {
  const existing = await db.stickyMessage.findUnique({ where: { id: req.params["id"] } });
  if (!existing) { res.status(404).json({ error: "Sticky introuvable." }); return; }

  const b = req.body ?? {};
  const data: Record<string, unknown> = {};
  if ("content" in b) data["content"] = String(b.content).slice(0, 2000);
  if ("isActive" in b) data["isActive"] = !!b.isActive;

  await db.stickyMessage.update({ where: { id: existing.id }, data });
  res.json({ ok: true });
});

router.delete("/sticky/:id", async (req, res) => {
  const existing = await db.stickyMessage.findUnique({ where: { id: req.params["id"] } });
  if (!existing) { res.status(404).json({ error: "Sticky introuvable." }); return; }
  await db.stickyMessage.delete({ where: { id: existing.id } });
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// RÉALISATIONS / ANNONCES / AVIS — gestion (authentifiée)
// ═══════════════════════════════════════════════════════════════════════════════
const httpsOrNull = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/\S+$/i.test(v) ? v : null);
const strOrNull   = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const REAL_TYPES  = ["produit", "marque", "promo", "concept", "social", "autre"];
/** Type de réalisation : historique ou service du catalogue (« svc:<clé> »). */
const realType = async (v: unknown): Promise<string | null> => parseRealisationType(v, (await getCatalogue()).services.map(s => s.key));
const ANN_CATS    = ["annonce", "nouveaute", "offre", "info"];

router.get("/realisations", async (_req, res) => {
  res.json(await db.realisation.findMany({ orderBy: [{ featured: "desc" }, { ordre: "asc" }, { createdAt: "desc" }] }));
});
// Toute l'administration passe désormais par le panel admin du site.
const fromSite = (_req: Request): boolean => true;

router.post("/realisations", async (req, res) => {
  const b = req.body ?? {};
  const titre = strOrNull(b.titre, 120);
  if (!titre) { res.status(400).json({ error: "titre requis" }); return; }
  const type = (await realType(b.type)) ?? "autre";
  const ex = normalizeExtras(type, b, { requireMedia: b.published !== false && type === "svc:montage" });
  if (!ex.ok) { res.status(400).json({ error: ex.errors[0], errors: ex.errors }); return; }
  const { gallery, features, ...exRest } = ex.data;
  let imageUrl = httpsOrNull(b.imageUrl);                                   // couverture manuelle prioritaire ; sinon miniature automatique quand elle existe
  if (!imageUrl && type === "svc:montage") { const v = parseVideoUrl(ex.data.videoUrl ?? null); imageUrl = v?.thumbnailUrl ?? (v?.provider === "vimeo" ? await fetchVimeoThumbnail(ex.data.videoUrl!) : null); }
  const out = await createRealisation(client, {
    titre, description: strOrNull(b.description, 600), marque: strOrNull(b.marque, 120),
    type, format: strOrNull(b.format, 20), duree: strOrNull(b.duree, 20),
    ...exRest, ...(gallery ? { gallery: JSON.stringify(gallery) } : {}), ...(features ? { features: JSON.stringify(features) } : {}),
    videoUrl: ex.data.videoUrl ?? httpsOrNull(b.videoUrl), imageUrl,
    featured: !!b.featured, published: b.published !== false, origine: b.origine === "client" ? "client" : "demo", ordre: Number(b.ordre) || 0,
  }, { source: fromSite(req) ? "site" : "dashboard", by: fromSite(req) ? "site-admin" : "dashboard", postToDiscord: b.postDiscord !== false });
  publicCache.clear();
  res.status(201).json({ ...out.realisation, discord: out.discord });   // discord : posted | failed | none…
});
router.put("/realisations/:id", async (req, res) => {
  const b = req.body ?? {};
  const data: Record<string, unknown> = {};
  if ("titre" in b && strOrNull(b.titre, 120)) data["titre"] = strOrNull(b.titre, 120);
  if ("description" in b) data["description"] = strOrNull(b.description, 600);
  if ("marque" in b) data["marque"] = strOrNull(b.marque, 120);
  if ("type" in b) { const t = await realType(b.type); if (t) data["type"] = t; }
  if ("format" in b) data["format"] = strOrNull(b.format, 20);
  if ("duree" in b) data["duree"] = strOrNull(b.duree, 20);
  if ("videoUrl" in b) data["videoUrl"] = httpsOrNull(b.videoUrl);
  if ("imageUrl" in b) data["imageUrl"] = httpsOrNull(b.imageUrl);
  if ("featured" in b) data["featured"] = !!b.featured;
  if ("published" in b) data["published"] = !!b.published;
  if ("origine" in b) data["origine"] = b.origine === "client" ? "client" : "demo";
  if ("ordre" in b) data["ordre"] = Number(b.ordre) || 0;
  try {
    const cur = await db.realisation.findUnique({ where: { id: String(req.params["id"]) }, select: { type: true } });
    if (!cur) { res.status(404).json({ error: "Réalisation introuvable." }); return; }
    const effType = typeof data["type"] === "string" ? data["type"] : cur.type;
    const ex = normalizeExtras(effType, b, { requireMedia: false });
    if (!ex.ok) { res.status(400).json({ error: ex.errors[0], errors: ex.errors }); return; }
    const { gallery, features, ...exRest } = ex.data;
    Object.assign(data, exRest); if (gallery) data["gallery"] = JSON.stringify(gallery); if (features) data["features"] = JSON.stringify(features);
    if (!("imageUrl" in b) && "videoUrl" in b && effType === "svc:montage") { const v = parseVideoUrl(ex.data.videoUrl ?? null); const t = v?.thumbnailUrl ?? (v?.provider === "vimeo" ? await fetchVimeoThumbnail(ex.data.videoUrl!) : null); if (t) data["imageUrl"] = t; }
    const out = await updateRealisation(client, String(req.params["id"]), data, { by: fromSite(req) ? "site-admin" : "dashboard", repost: b.published === true });
    publicCache.clear();
    res.json({ ...out.realisation, discord: out.discord });
  } catch { res.status(404).json({ error: "Réalisation introuvable." }); }
});
// PHASE 5 : pas de suppression définitive d'une réalisation : on la DÉPUBLIE (PATCH { published: false }), elle reste consultable et republiable.
router.delete("/realisations/:id", (_req, res) => { res.status(405).json({ error: "La suppression définitive n'existe plus : dépubliez la réalisation (elle reste consultable et republiable)." }); });

router.get("/annonces", async (_req, res) => {
  res.json(await db.annonce.findMany({ where: { origine: "classique" }, orderBy: [{ pinned: "desc" }, { createdAt: "desc" }] }));
});
router.post("/annonces", async (req, res) => {
  const b = req.body ?? {};
  const titre = strOrNull(b.titre, 120), contenu = strOrNull(b.contenu, 1500);
  if (!titre || !contenu) { res.status(400).json({ error: "titre et contenu requis" }); return; }
  const a = await db.annonce.create({ data: {
    titre, contenu, categorie: ANN_CATS.includes(b.categorie) ? b.categorie : "annonce",
    imageUrl: httpsOrNull(b.imageUrl), lien: httpsOrNull(b.lien), pinned: !!b.pinned,
  } });
  publicCache.clear();
  res.status(201).json(a);
});
router.put("/annonces/:id", async (req, res) => {
  const b = req.body ?? {};
  const data: Record<string, unknown> = {};
  if ("titre" in b && strOrNull(b.titre, 120)) data["titre"] = strOrNull(b.titre, 120);
  if ("contenu" in b && strOrNull(b.contenu, 1500)) data["contenu"] = strOrNull(b.contenu, 1500);
  if ("categorie" in b && ANN_CATS.includes(b.categorie)) data["categorie"] = b.categorie;
  if ("imageUrl" in b) data["imageUrl"] = httpsOrNull(b.imageUrl);
  if ("lien" in b) data["lien"] = httpsOrNull(b.lien);
  if ("pinned" in b) data["pinned"] = !!b.pinned;
  try {
    const cur = await db.annonce.findFirst({ where: { id: String(req.params["id"]), origine: "classique" } });
    if (!cur) { res.status(404).json({ error: "Annonce introuvable." }); return; }
    if (cur.idExterne) { res.status(409).json({ error: "Cette actualité est synchronisée avec Discord par l'API des actualités : modifiez-la par PUT /api/site/v1/news/{externalId}." }); return; }
    const a = await db.annonce.update({ where: { id: cur.id }, data }); publicCache.clear(); res.json(a);
  }
  catch { res.status(404).json({ error: "Annonce introuvable." }); }
});
router.delete("/annonces/:id", async (req, res) => {
  try {
    const cur = await db.annonce.findFirst({ where: { id: String(req.params["id"]), origine: "classique" } });
    if (!cur) { res.status(404).json({ error: "Annonce introuvable." }); return; }
    if (cur.idExterne) { res.status(409).json({ error: "Cette actualité est synchronisée avec Discord : archivez-la par POST /api/site/v1/news/{externalId}/archive (aucune suppression physique)." }); return; }
    await db.annonce.delete({ where: { id: cur.id } }); publicCache.clear(); res.json({ ok: true });
  }
  catch { res.status(404).json({ error: "Annonce introuvable." }); }
});

// Mise en avant / masquage d'un avis (jamais de création ni de modification du texte)
router.patch("/avis/:id", async (req, res) => {
  const b = req.body ?? {};
  const data: Record<string, boolean> = {};
  if ("featured" in b) data["featured"] = !!b.featured;
  if ("hidden" in b)   data["hidden"]   = !!b.hidden;
  try {
    const a = await db.avis.update({ where: { id: String(req.params["id"]) }, data });
    publicCache.clear();
    import("../tickets/avis.js").then((m) => m.refreshAvisPanel(client)).catch(() => {});   // le panel Discord (note moyenne, derniers avis) suit aussitôt
    res.json(a);
  } catch { res.status(404).json({ error: "Avis introuvable." }); }
});

// ═══════════════════════════════════════════════════════════════════════════════
// REACTION ROLES — lecture seule (la création nécessite de manipuler un vrai
// message Discord existant ; utilise /setup ou la commande dédiée pour en créer)
// ═══════════════════════════════════════════════════════════════════════════════
router.get("/reaction-roles", async (_req, res) => {
  const roles = await db.reactionRole.findMany();
  res.json({ reactionRoles: roles });
});

router.delete("/reaction-roles/:id", async (req, res) => {
  const existing = await db.reactionRole.findUnique({ where: { id: req.params["id"] } });
  if (!existing) { res.status(404).json({ error: "Reaction role introuvable." }); return; }
  await db.reactionRole.delete({ where: { id: existing.id } });
  res.json({ ok: true, note: "Supprimé de la base — pense à retirer la réaction sur Discord si besoin." });
});

return router;
}
