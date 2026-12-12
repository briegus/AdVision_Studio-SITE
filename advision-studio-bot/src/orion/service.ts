// ═══════════════════════════════════════════════════════════════════════════════
// orion/service.ts — Assemblage d'AdVision Orion dans le backend commun (le bot).
// Sans Express : reçoit la base, l'environnement et l'authentification → entièrement testable.
//   authentification = celle des comptes communs (SiteUser / SiteSession) ; quotas = Neon ; clés = variables d'environnement Render.
// ═══════════════════════════════════════════════════════════════════════════════
import { loadAiConfig, redacted, createGovernor, WIDGET_POOL_ID, createChatHandler, createProvider, buildCapabilities, createSearchFromEnv } from "./handler.mjs";
import { createNeonStore, createNeonSearchQuota, type UsageDb } from "./neonStore.js";
import { formatStudioContext } from "./studio.mjs";
import { db } from "../services/database.js";
import { userFromRequest, guestKey, guestIdFrom, issueGuestCookie, widgetKey, widgetIdFrom, issueWidgetToken } from "../services/siteAuth.js";
import { createLimiter } from "../services/verificationFlow.js";
import { logAudit } from "../studio/notify.js";

// ═════ fusionné depuis src/api/orionRoutes.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// api/orionRoutes.ts — AdVision Studio AI (Orion) branché sur le backend commun
//
//  Utilisateur (compte commun : jeton Bearer OU cookie de session du site AI — voir services/siteAuth.ts)
//    POST /api/ai/chat           chat en flux (SSE), quotas par minute / jour / global, Groq
//    GET  /api/ai/capabilities   modèles, niveaux d'intelligence, outils RÉELLEMENT disponibles
//    GET  /api/ai/me/usage       consommation de l'utilisateur connecté (uniquement la sienne)
//  Administration (session ADMIN + 2FA : requireAuth ; un compte client n'y accède JAMAIS)
//    GET  /api/admin/ai/status   configuration sans secret, état du garde-fou, usage global
//    POST /api/admin/ai/test     requête de 1 token pour vérifier la clé Groq
// ═══════════════════════════════════════════════════════════════════════════════
import express, { type Request, type Response, type Router } from "express";





const guestIssueLimited = createLimiter();
const widgetIssueLimited = createLimiter();
const jsonError = (res: Response, status: number, code: string): void => {
  if (!res.headersSent) res.status(status).set("Cache-Control", "no-store").json({ error: { code } });
  else res.end();
};
/** Express 4 n'attrape pas les rejets asynchrones : on répond proprement au lieu de laisser la requête pendre. */
const safe = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response): void => {
  Promise.resolve().then(() => fn(req, res)).catch(e => { console.error("[ORION]", e instanceof Error ? e.message : e); jsonError(res, 503, "ai_unavailable"); });
};

export function createOrionForApi(): Orion {
  return createOrion({
    db: db as never, env: process.env,
    // Compte connecté, sinon INVITÉ (cookie signé ; sans cookie : compteur par adresse IP). Les restrictions invité sont appliquées dans le gestionnaire de chat.
    authenticate: async req => { const u = await userFromRequest(req); return u ? { id: u.id } : { id: guestKey(req), guest: true }; },
    // Widget du site classique : identité dans un espace de quotas SÉPARÉ (jamais les quotas du site AI).
    authenticateWidget: async req => ({ id: await widgetKey(req), guest: true }),
  });
}

/** Routes utilisateur. À monter AVANT le parseur JSON global (64 ko) : une conversation dépasse vite cette taille. */
export function registerOrionRoutes(router: Router, orion: Orion): void {
  router.post("/ai/chat", express.json({ limit: orion.config.maxBodyBytes }), safe((req, res) => orion.handler(req, res)));

  // Compte connecté : capacités complètes. Visiteur : capacités du MODE INVITÉ (réduites, déclarées par le serveur) ; c'est ici qu'on lui pose son cookie d'identité invité.
  router.get("/ai/capabilities", safe(async (req, res) => {
    const u = await userFromRequest(req);
    if (u) return void res.set("Cache-Control", "no-store").json(orion.capabilities());
    if (!orion.config.guest.enabled) return jsonError(res, 401, "unauthenticated");
    if (!guestIdFrom(req) && !guestIssueLimited(`guest-issue:${req.ip}`, 20, 3_600_000)) issueGuestCookie(res);   // au plus 20 nouveaux invités par heure et par IP
    res.set("Cache-Control", "no-store").json(orion.capabilities({ guest: true }));
  }));

  router.get("/ai/me/usage", safe(async (req, res) => {
    const u = await userFromRequest(req);
    if (u) return void res.set("Cache-Control", "no-store").json(await orion.usageFor(u.id));
    if (!orion.config.guest.enabled) return jsonError(res, 401, "unauthenticated");
    res.set("Cache-Control", "no-store").json(await orion.guestUsage(guestKey(req)));
  }));
  // ── Historique (Neon) et mémoire : toujours limités au compte connecté ──
  const need = async (req: Request, res: Response) => { const u = await userFromRequest(req); if (!u) jsonError(res, 401, "unauthenticated"); return u; };
  const ud = orion.userData; const nostore = (res: Response) => res.set("Cache-Control", "no-store");
  router.get("/ai/conversations", safe(async (req, res) => { const u = await need(req, res); if (u) nostore(res).json({ conversations: await ud.listConvs(u.id) }); }));
  router.put("/ai/conversations/:id", express.json({ limit: 700_000 }), safe(async (req, res) => {
    const u = await need(req, res); if (!u) return;
    const r = await ud.putConv(u.id, String(req.params["id"]), req.body);
    if (!r.ok) return jsonError(res, r.code === "payload_too_large" ? 413 : r.code === "too_many_conversations" ? 409 : 400, r.code);
    nostore(res).json(r);
  }));
  router.delete("/ai/conversations/:id", safe(async (req, res) => { const u = await need(req, res); if (u) { await ud.delConv(u.id, String(req.params["id"])); nostore(res).json({ ok: true }); } }));
  router.delete("/ai/conversations", safe(async (req, res) => { const u = await need(req, res); if (u) { await ud.delAllConvs(u.id); nostore(res).json({ ok: true }); } }));
  router.get("/ai/memory", safe(async (req, res) => { const u = await need(req, res); if (u) nostore(res).json({ enabled: (await ud.prefs(u.id)).memoryEnabled, items: await ud.listMemory(u.id), max: LIMITS.memoryItems }); }));
  router.post("/ai/memory", express.json({ limit: 8_000 }), safe(async (req, res) => {
    const u = await need(req, res); if (!u) return;
    const r = await ud.addMemory(u.id, req.body?.text); if (!r.ok) return jsonError(res, r.code === "memory_full" ? 409 : 400, r.code);
    nostore(res).json(r);
  }));
  router.patch("/ai/memory", express.json({ limit: 1_000 }), safe(async (req, res) => {
    const u = await need(req, res); if (!u) return;
    const p = await ud.setPrefs(u.id, req.body ?? {}); if (!p) return jsonError(res, 400, "bad_request"); nostore(res).json(p);
  }));
  router.delete("/ai/memory/:id", safe(async (req, res) => { const u = await need(req, res); if (u) { await ud.delMemory(u.id, String(req.params["id"])); nostore(res).json({ ok: true }); } }));
  router.delete("/ai/memory", safe(async (req, res) => { const u = await need(req, res); if (u) { await ud.clearMemory(u.id); nostore(res).json({ ok: true }); } }));
}

/**
 * Routes du WIDGET du site classique. À monter APRÈS le middleware CORS de l'API (le navigateur appelle le bot depuis un autre domaine).
 *   GET  /api/widget/session  appelé UNIQUEMENT à l'ouverture du chat : renvoie les limites, l'usage du visiteur et, au besoin, son jeton signé
 *   POST /api/widget/chat     chat en flux (SSE) ; corps petit (64 ko, parseur global) ; origine EXIGÉE (ALLOWED_ORIGINS)
 */
export function registerWidgetRoutes(router: Router, orion: Orion): void {
  router.get("/widget/session", safe(async (req, res) => {
    const w = orion.config.widget;
    if (!orion.config.enabled || !w.enabled) return void res.set("Cache-Control", "no-store").json({ enabled: false });
    let token: string | undefined;
    if (!widgetIdFrom(req) && !widgetIssueLimited(`widget-issue:${req.ip}`, 20, 3_600_000)) { token = issueWidgetToken(); }   // au plus 20 nouveaux jetons par heure et par IP
    res.set("Cache-Control", "no-store").json({ ...(token ? { token } : {}), ...(await orion.widgetUsage(await widgetKey(req, token))) });
  }));
  router.post("/widget/chat", safe((req, res) => orion.widgetHandler(req, res)));
}

/** Routes d'administration. À monter APRÈS requireAuth (session administrateur). */
export function registerOrionAdminRoutes(router: Router, orion: Orion): void {
  router.get("/admin/ai/status", safe(async (_req, res) => { res.json(await orion.adminStatus()); }));
  router.post("/admin/ai/test", safe(async (_req, res) => {
    const r = await orion.adminTest();
    void logAudit({ action: "admin.ai_test", objetType: "config", details: r.ok ? "ok" : `échec : ${r.code}` });
    res.status(r.ok ? 200 : 502).json(r);
  }));
}
// ═════ fin de la fusion ═════

import { createHash } from "node:crypto";








// ═════ Historique synchronisé + mémoire utilisateur (Neon) ═════
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
export const LIMITS = { conversations: 200, payloadChars: 500_000, titleChars: 120, memoryItems: 50, memoryChars: 300 };
export function createUserData(db: any) {
  const prefs = async (userId: string) => ({ memoryEnabled: (await db.aiUserPref.findUnique({ where: { userId } }))?.memoryEnabled !== false });
  return {
    prefs,
    async setPrefs(userId: string, p: { memoryEnabled?: unknown }) {
      if (typeof p.memoryEnabled !== "boolean") return null;
      await db.aiUserPref.upsert({ where: { userId }, create: { userId, memoryEnabled: p.memoryEnabled }, update: { memoryEnabled: p.memoryEnabled } });
      return prefs(userId);
    },
    async listConvs(userId: string) {
      const rows = await db.aiConversation.findMany({ where: { userId }, orderBy: { clientUpdated: "desc" }, take: LIMITS.conversations });
      return rows.map((r: any) => { let conv: unknown = null; try { conv = JSON.parse(r.payload); } catch { /* ligne illisible ignorée */ } return conv ? { id: r.id, title: r.title, updated: r.clientUpdated.getTime(), conv } : null; }).filter(Boolean);
    },
    /** Dernière écriture gagnante par conversation (selon l'horodatage client) ; jamais d'écrasement par une version plus ancienne. */
    async putConv(userId: string, id: string, b: any): Promise<{ ok: true; stored: boolean } | { ok: false; code: string }> {
      if (!ID_RE.test(id) || !b || typeof b !== "object" || typeof b.conv !== "object" || !b.conv) return { ok: false, code: "bad_request" };
      const updated = Number(b.updated); if (!Number.isFinite(updated) || updated <= 0 || updated > Date.now() + 86_400_000) return { ok: false, code: "bad_request" };
      const payload = JSON.stringify(b.conv); if (payload.length > LIMITS.payloadChars) return { ok: false, code: "payload_too_large" };
      const title = String(b.title ?? b.conv.title ?? "").slice(0, LIMITS.titleChars) || "Conversation";
      const cur = await db.aiConversation.findUnique({ where: { userId_id: { userId, id } } });
      if (cur && cur.clientUpdated.getTime() >= updated) return { ok: true, stored: false };
      if (!cur && (await db.aiConversation.count({ where: { userId } })) >= LIMITS.conversations) return { ok: false, code: "too_many_conversations" };
      await db.aiConversation.upsert({ where: { userId_id: { userId, id } }, create: { userId, id, title, payload, clientUpdated: new Date(updated) }, update: { title, payload, clientUpdated: new Date(updated) } });
      return { ok: true, stored: true };
    },
    async delConv(userId: string, id: string) { await db.aiConversation.deleteMany({ where: { userId, id } }); },
    async delAllConvs(userId: string) { await db.aiConversation.deleteMany({ where: { userId } }); },
    async listMemory(userId: string) { return (await db.aiMemory.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, take: LIMITS.memoryItems })).map((m: any) => ({ id: m.id, text: m.text })); },
    async addMemory(userId: string, text: unknown): Promise<{ ok: true; item: { id: string; text: string } } | { ok: false; code: string }> {
      const t = typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, LIMITS.memoryChars) : "";
      if (t.length < 2) return { ok: false, code: "bad_request" };
      if ((await db.aiMemory.count({ where: { userId } })) >= LIMITS.memoryItems) return { ok: false, code: "memory_full" };
      const row = await db.aiMemory.create({ data: { userId, text: t } });
      return { ok: true, item: { id: row.id, text: row.text } };
    },
    async delMemory(userId: string, id: string) { await db.aiMemory.deleteMany({ where: { userId, id } }); },
    async clearMemory(userId: string) { await db.aiMemory.deleteMany({ where: { userId } }); },
    /** Texte injecté dans le prompt : vide si la mémoire est désactivée. */
    async memoryContext(userId: string): Promise<string> {
      if (!(await prefs(userId)).memoryEnabled) return "";
      return (await this.listMemory(userId)).map((m: { text: string }) => "- " + m.text).join("\n");
    },
    async deleteAllFor(userId: string) { await db.aiConversation.deleteMany({ where: { userId } }); await db.aiMemory.deleteMany({ where: { userId } }); await db.aiUserPref.deleteMany({ where: { userId } }); },
  };
}
export type UserData = ReturnType<typeof createUserData>;

export interface OrionUser { id: string; guest?: boolean }
export type Authenticate = (req: any) => Promise<OrionUser | null>;

export interface OrionDeps {
  db: UsageDb;
  env: Record<string, string | undefined>;
  authenticate: Authenticate;
  /** Identité du widget du site classique (quotas séparés) ; absent = widget indisponible. */
  authenticateWidget?: Authenticate;
  /** Remplaçable en test (faux fournisseur) */
  getProvider?: () => any;
  getWidgetProvider?: () => any;
  /** Remplaçable en test : faits du catalogue public injectés dans le prompt quand la question concerne le studio */
  getStudio?: () => Promise<string>;
  log?: (e: Record<string, unknown>) => void;
}

const WIDGET_GLOBAL_ID = "model:widget";
const pseudo = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 8);   // jamais d'identifiant brut dans les journaux

export function createOrion(deps: OrionDeps) {
  const config = loadAiConfig(deps.env);
  const store = createNeonStore(deps.db);
  const governor = createGovernor({ effectiveLimits: config.effectiveLimits, userLimits: config.userLimits, maxConcurrent: config.maxConcurrent, store });
  const found = createSearchFromEnv(deps.env);
  // Recherche Web : fournisseur d'après l'environnement, quota REMPLACÉ par la version persistante (Neon)
  const search = found ? { provider: found.provider, quota: createNeonSearchQuota(deps.db, { monthly: Number(deps.env["ORION_SEARCH_MONTHLY"]) > 0 ? Number(deps.env["ORION_SEARCH_MONTHLY"]) : 850, perUserDaily: Number(deps.env["ORION_SEARCH_USER_DAILY"]) > 0 ? Number(deps.env["ORION_SEARCH_USER_DAILY"]) : 5 }) } : null;
  let provider: any = null;
  const getProvider = deps.getProvider ?? (() => (provider ??= createProvider(config)));
  const log = deps.log ?? ((e: Record<string, unknown>) => console.log("[ORION]", JSON.stringify(e)));
  const userData = createUserData(deps.db);
  // Faits du catalogue PUBLIC (mêmes filtres que /public/services du site : actif, non archivé, visible sur le site), mis en cache 5 min
  let studioCache: { at: number; text: string } | null = null;
  const studioFacts = async (): Promise<string> => {
    if (deps.getStudio) return deps.getStudio();
    if (studioCache && Date.now() - studioCache.at < 300_000) return studioCache.text;
    const ok = { actif: true, archived: false, visibleSite: true };
    const [categories, prestations] = await Promise.all([
      db.serviceCategorie.findMany({ where: ok, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }], take: 30 }),
      db.prestation.findMany({ where: { ...ok, OR: [{ categorieId: null }, { categorie: { is: ok } }] }, orderBy: [{ ordre: "asc" }, { createdAt: "asc" }], take: 40 }),
    ]);
    const text = formatStudioContext({ categories, prestations }, { email: deps.env["STUDIO_CONTACT_EMAIL"] || "contact@advisionstudio.useinbox.email", discord: deps.env["STUDIO_DISCORD_URL"] || "https://discord.gg/PE4X8wg2Ch", siteUrl: deps.env["SITE_URL"] || "" });
    studioCache = { at: Date.now(), text };
    return text;
  };
  const handler = createChatHandler(<any>{
    config, getProvider, authenticate: deps.authenticate, governor, search, log, getMemory: (id: string) => userData.memoryContext(id), getStudio: () => studioFacts(),
    // Journal de consommation : aucun contenu de conversation, identifiant pseudonymisé
    onUsage: async (u: any) => { log({ event: "ai_usage", user: pseudo(u.user.id), inTok: u.inputTokensEstimated, outTok: u.outputTokensEstimated, real: u.providerUsage?.total_tokens ?? null, truncated: !!u.truncated, ms: u.ms }); },
  });

  // Widget du site classique : MÊME fournisseur, MÊME garde-fou global (Groq compte par organisation) mais budget propre, niveau Low, aucune recherche Web, aucune mémoire.
  // Modèle dédié (gpt-oss-20b) : garde-fou et compteurs SÉPARÉS d'Orion (gpt-oss-120b). Aucune nouvelle table : le « global » du widget est stocké comme une ligne d'usage « model:widget ».
  const wc = config.widget;
  const widgetStore = {
    ...store,
    getGlobal: (day: string) => store.getUser(WIDGET_GLOBAL_ID, day),
    addGlobal: (day: string, requests: number, tokens: number) => store.addUser(WIDGET_GLOBAL_ID, day, requests, tokens),
  };
  const widgetGovernor = wc.separate ? createGovernor({ effectiveLimits: wc.effectiveLimits, userLimits: config.userLimits, maxConcurrent: config.maxConcurrent, store: widgetStore }) : governor;
  const widgetConfigFull = wc.separate ? { ...config, model: wc.model, effectiveLimits: wc.effectiveLimits } : config;
  let widgetProvider: any = null;
  const getWidgetProvider = deps.getWidgetProvider ?? (wc.separate ? () => (widgetProvider ??= createProvider(widgetConfigFull)) : getProvider);
  const widgetHandler = createChatHandler(<any>{
    config: widgetConfigFull, getProvider: getWidgetProvider, authenticate: deps.authenticateWidget ?? (async () => null), governor: widgetGovernor, search: null, log, getStudio: () => studioFacts(), channel: "widget",
    onUsage: async (u: any) => { log({ event: "ai_usage", channel: "widget", user: pseudo(u.user.id), inTok: u.inputTokensEstimated, outTok: u.outputTokensEstimated, real: u.providerUsage?.total_tokens ?? null, truncated: !!u.truncated, ms: u.ms }); },
  });

  /** Réponses JSON des routes annexes (déjà authentifiées par l'appelant). */
  return {
    config, governor, widgetGovernor, search, handler, widgetHandler, userData,
    capabilities: (opts?: { guest?: boolean }) => buildCapabilities(config, { webSearch: !!search?.provider, guest: !!opts?.guest }),
    async usageFor(userId: string) {
      return { enabled: config.enabled, limits: { requestsPerDay: config.userLimits.requestsPerDay, tokensPerDay: config.userLimits.tokensPerDay, requestsPerMinute: config.userLimits.requestsPerMinute }, ...(await governor.userStatus(userId)) };
    },
    /** Consommation d'un invité (sa clé de quota) : uniquement la sienne ; limites du mode invité. */
    async guestUsage(key: string) {
      return { enabled: config.enabled && config.guest.enabled, guest: true, limits: { requestsPerDay: config.guest.limits.requestsPerDay, tokensPerDay: config.guest.limits.tokensPerDay, requestsPerMinute: config.guest.limits.requestsPerMinute }, ...(await governor.userStatus(key, config.guest.limits)) };
    },
    /** Consommation d'un visiteur du widget (la sienne uniquement) + limites publiques. */
    async widgetUsage(key: string) {
      const w = config.widget;
      return { enabled: config.enabled && w.enabled, limits: { ...w.limits, maxMessageChars: w.maxMessageChars, maxOutputTokens: w.maxOutput }, ...(await widgetGovernor.userStatus(key, w.limits)) };
    },
    /** Vue d'administration : AUCUN secret (la clé n'est jamais renvoyée, seulement apiKeySet). */
    async adminStatus() {
      return { config: redacted(config), widget: { enabled: config.widget.enabled, model: config.widget.model, dedicatedModel: config.widget.separate, effectiveLimits: config.widget.effectiveLimits, governor: await widgetGovernor.status(), limits: config.widget.limits, maxOutputTokens: config.widget.maxOutput, pool: { requestsPerDay: config.widget.pool.requestsPerDay, tokensPerDay: config.widget.pool.tokensPerDay }, poolToday: await store.getUser(WIDGET_POOL_ID, new Date().toISOString().slice(0, 10)) }, governor: await governor.status(), search: search ? { provider: search.provider.id, ...(await search.quota.status()) } : { provider: null } };
    },
    /** Requête minimale (≈ 1 token) pour vérifier la clé et la connexion ; passe par le garde-fou comme toute autre génération. */
    async adminTest(): Promise<{ ok: boolean; code?: string; ms?: number }> {
      if (!config.enabled) return { ok: false, code: "ai_disabled" };
      const t0 = Date.now(); const r = await governor.reserve("admin:test", 64);
      if (!r.ok) return { ok: false, code: r.code };
      let usage: any = null, failure: any = null;
      try { for await (const ev of getProvider().stream({ messages: [{ role: "user", content: "ping" }], maxTokens: 16, temperature: undefined, signal: AbortSignal.timeout(config.timeoutMs), reasoningEffort: config.efforts.low.reasoning })) { if (ev.type === "usage") usage = ev.usage; if (ev.type === "ratelimit") governor.observe(ev); } }
      catch (e: any) { failure = e; if (e?.code === "rate_limited") governor.blockFor(e.retryAfter || 60); }
      await governor.settle(r.ticket, { tokens: failure ? 0 : (usage?.total_tokens ?? null), refundRequest: !!failure && (failure.code === "provider_auth" || failure.code === "bad_request") }).catch(() => {});
      return failure ? { ok: false, code: String(failure.code || "ai_unavailable"), ms: Date.now() - t0 } : { ok: true, ms: Date.now() - t0 };
    },
  };
}
export type Orion = ReturnType<typeof createOrion>;
