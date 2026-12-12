// ═══════════════════════════════════════════════════════════════════════════════
// api/siteNewsRoutes.ts — API serveur-à-serveur « actualités » : /api/site/v1/*
//
// UNE seule famille de routes pour les deux sites. La SOURCE (« classique » ou « ai ») est déduite de la CLÉ D'API, jamais du corps de la requête :
// une clé du site classique ne voit ni ne modifie une actualité du site AI, et inversement. Le site « ai » est inactif tant qu'il n'est pas activé
// (SiteSource.actif) : ses clés sont refusées. Documentation complète : RAPPORT-CORRIGE_10.md.
//
// Sécurité : clé Bearer hachée en base (révocable, expirable, scopes) • refus de toute requête navigateur (Origin / cookie) • limitation de débit
// par IP et par clé • Idempotency-Key obligatoire en écriture • validation stricte (newsCore) • aucune suppression physique • aucune mention Discord.
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import type { Client } from "discord.js";
import { db } from "../services/database.js";
import { createLimiter } from "../services/verificationFlow.js";
import type { Scope } from "../studio/newsCore.js";
import { authenticateKey, runIdempotent, getNews, listNews, createNews, updateNews, transitionNews, retryNews, type SiteAuth, type Result } from "../studio/newsService.js";
import { EXTERNAL_ID_RE, IDEMPOTENCY_KEY_RE, globalSyncEnabled, requestHash, validateNewsBody, type NewsAction } from "../studio/newsCore.js";

const limited = createLimiter();
const STATUTS = ["brouillon", "publie", "depublie", "archive"];

function errBody(rid: string, code: string, message: string, details?: unknown, extra?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}), ...(extra ?? {}) }, requestId: rid };
}

export function registerSiteNewsRoutes(router: Router, client: Client, onChange: () => void): void {
  const r = express.Router();

  // 1) En-têtes, identifiant de requête, refus des requêtes navigateur, limite par IP
  r.use((req: Request, res: Response, next: NextFunction) => {
    const rid = crypto.randomUUID();
    res.locals["rid"] = rid;
    res.setHeader("X-Request-Id", rid); res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin || req.headers.cookie) { res.status(403).json(errBody(rid, "browser_not_allowed", "Cette API est réservée aux appels serveur à serveur (ni Origin ni cookie).")); return; }
    if (limited(`site-ip:${req.ip}`, 300, 60_000)) { res.setHeader("Retry-After", "60"); res.status(429).json(errBody(rid, "rate_limited", "Trop de requêtes.")); return; }
    next();
  });

  // 2) Authentification par clé. Réponse UNIFORME en cas d'échec (clé inconnue, révoquée, expirée, site inactif…)
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    const rid = res.locals["rid"] as string;
    const deny = () => {
      if (limited(`site-authfail:${req.ip}`, 20, 600_000)) { res.setHeader("Retry-After", "600"); res.status(429).json(errBody(rid, "rate_limited", "Trop d'échecs d'authentification.")); }
      else res.status(401).json(errBody(rid, "unauthorized", "Clé d'API absente ou invalide."));
    };
    try {
      const auth = await authenticateKey(req.headers.authorization);
      if (!auth) return deny();
      if (limited(`site-key:${auth.keyId}`, 120, 60_000)) { res.setHeader("Retry-After", "60"); res.status(429).json(errBody(rid, "rate_limited", "Trop de requêtes pour cette clé.")); return; }
      if (!auth.lastUsedAt || Date.now() - auth.lastUsedAt.getTime() > 5 * 60_000) void db.siteApiKey.update({ where: { id: auth.keyId }, data: { lastUsedAt: new Date() } }).catch(() => {});
      res.locals["auth"] = auth;
      next();
    } catch (e) { console.error("[SITE-NEWS] authentification :", e instanceof Error ? e.message : e); res.status(500).json(errBody(rid, "internal", "Erreur interne.")); }
  });

  /** Enveloppe de route : droit, limite d'écriture, idempotence, erreurs. */
  type Out = { status: number; body: unknown };
  const toOut = <T>(res: Result<T>, rid: string, wrap: (d: T) => unknown): Out =>
    res.ok ? { status: res.status, body: wrap(res.data) } : { status: res.status, body: errBody(rid, res.code, res.message, undefined, res.extra) };

  const route = (method: "get" | "post" | "put", path: string, o: { scope: Scope; write?: boolean },
    fn: (req: Request, a: SiteAuth, rid: string) => Promise<Out>) => {
    r[method](path, async (req: Request, res: Response) => {
      const rid = res.locals["rid"] as string; const a = res.locals["auth"] as SiteAuth;
      try {
        if (!a.scopes.has(o.scope)) { res.status(403).json(errBody(rid, "forbidden_scope", `Cette clé n'a pas le droit « ${o.scope} ».`)); return; }
        if (o.write) {
          if (limited(`site-keyw:${a.keyId}`, 30, 60_000)) { res.setHeader("Retry-After", "60"); res.status(429).json(errBody(rid, "rate_limited", "Trop d'écritures.")); return; }
          const idem = req.headers["idempotency-key"];
          if (typeof idem !== "string" || !IDEMPOTENCY_KEY_RE.test(idem)) { res.status(422).json(errBody(rid, "idempotency_key_required", "En-tête Idempotency-Key (8 à 80 caractères [A-Za-z0-9_.:-]) obligatoire.")); return; }
          const out = await runIdempotent(a.ctx.key, idem, requestHash(req.method, req.path, req.body ?? null),
            () => ({ status: 422, body: errBody(rid, "idempotency_conflict", "Cette Idempotency-Key a déjà servi pour une requête différente.") }),
            async () => { const o2 = await fn(req, a, rid); if (o2.status < 300) onChange(); return o2; });
          if (out.replay) res.setHeader("Idempotent-Replay", "true");
          res.status(out.status).json(out.body); return;
        }
        const out = await fn(req, a, rid);
        res.status(out.status).json(out.body);
      } catch (e) {
        console.error("[SITE-NEWS]", req.method, req.path, e instanceof Error ? e.message : e);
        res.status(500).json(errBody(rid, "internal", "Erreur interne. Réessayez ; l'opération est rejouable avec la même Idempotency-Key."));
      }
    });
  };

  const extId = (req: Request): string | null => { const v = req.params["externalId"]; return typeof v === "string" && EXTERNAL_ID_RE.test(v) ? v : null; };
  const badId = (rid: string): Out => ({ status: 422, body: errBody(rid, "validation_failed", "externalId invalide.", [{ field: "externalId", issue: "invalid_format" }]) });
  const needJson = (req: Request, rid: string): Out | null => req.is("application/json") ? null : { status: 415, body: errBody(rid, "unsupported_media_type", "Content-Type: application/json requis.") };

  // ── État ──
  route("get", "/health", { scope: "status:read" }, async (_req, a) => ({ status: 200, body: {
    ok: true, source: a.ctx.key, botReady: client.isReady(),
    sync: { globalEnabled: globalSyncEnabled(), siteEnabled: a.ctx.syncEnabled, channelConfigured: !!a.ctx.channelId }, time: Date.now(),
  } }));

  // ── Lecture ──
  route("get", "/news", { scope: "news:read" }, async (req, a, rid) => {
    const limit = req.query["limit"] === undefined ? 50 : Number(req.query["limit"]);
    const statut = req.query["statut"] === undefined ? undefined : String(req.query["statut"]);
    const cursor = req.query["cursor"] === undefined ? undefined : String(req.query["cursor"]);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (statut && !STATUTS.includes(statut)) || (cursor && !/^[a-z0-9]{20,40}$/.test(cursor)))
      return { status: 422, body: errBody(rid, "validation_failed", "Paramètres invalides (limit 1–100, statut, cursor).") };
    return { status: 200, body: await listNews(a.ctx, { limit, ...(statut ? { statut } : {}), ...(cursor ? { cursor } : {}) }) };
  });
  route("get", "/news/:externalId", { scope: "news:read" }, async (req, a, rid) => {
    const id = extId(req); if (!id) return badId(rid);
    return toOut(await getNews(a.ctx, id), rid, news => ({ news }));
  });
  route("get", "/news/:externalId/sync", { scope: "news:read" }, async (req, a, rid) => {
    const id = extId(req); if (!id) return badId(rid);
    return toOut(await getNews(a.ctx, id), rid, n => ({ externalId: n.externalId, statut: n.statut, version: n.version, discord: n.discord }));
  });

  // ── Écriture ──
  route("post", "/news", { scope: "news:write", write: true }, async (req, a, rid) => {
    const bad = needJson(req, rid); if (bad) return bad;
    const v = validateNewsBody(req.body, "create", { imageHosts: a.ctx.imageHosts });
    if (!v.ok) return { status: 422, body: errBody(rid, v.details.some(d => d.issue === "unknown_field") ? "unknown_field" : "validation_failed", "Données invalides.", v.details) };
    if (v.value.publish && !a.scopes.has("news:publish")) return { status: 403, body: errBody(rid, "forbidden_scope", "Publier à la création exige le droit « news:publish ».") };
    return toOut(await createNews(a.ctx, v.value, v.value.publish, a.prefix), rid, news => ({ news }));
  });
  route("put", "/news/:externalId", { scope: "news:write", write: true }, async (req, a, rid) => {
    const id = extId(req); if (!id) return badId(rid);
    const bad = needJson(req, rid); if (bad) return bad;
    const m = /^"?(\d{1,9})"?$/.exec(String(req.headers["if-match"] ?? ""));
    if (!m) return { status: 428, body: errBody(rid, "precondition_required", "En-tête If-Match: <version> obligatoire.") };
    const v = validateNewsBody(req.body, "update", { imageHosts: a.ctx.imageHosts });
    if (!v.ok) return { status: 422, body: errBody(rid, v.details.some(d => d.issue === "unknown_field") ? "unknown_field" : "validation_failed", "Données invalides.", v.details) };
    if (v.value.externalId && v.value.externalId !== id) return { status: 422, body: errBody(rid, "validation_failed", "externalId du corps différent de celui de l'URL.", [{ field: "externalId", issue: "mismatch" }]) };
    return toOut(await updateNews(a.ctx, id, { ...v.value, externalId: id }, Number(m[1]), a.prefix), rid, news => ({ news }));
  });

  const actions: [string, NewsAction, Scope][] = [["publish", "publish", "news:publish"], ["unpublish", "unpublish", "news:publish"], ["archive", "archive", "news:archive"], ["restore", "restore", "news:archive"]];
  for (const [seg, action, scope] of actions) {
    route("post", `/news/:externalId/${seg}`, { scope, write: true }, async (req, a, rid) => {
      const id = extId(req); if (!id) return badId(rid);
      return toOut(await transitionNews(a.ctx, id, action, a.prefix), rid, news => ({ news }));
    });
  }
  route("post", "/news/:externalId/retry", { scope: "news:publish", write: true }, async (req, a, rid) => {
    const id = extId(req); if (!id) return badId(rid);
    return toOut(await retryNews(a.ctx, id, a.prefix), rid, news => ({ news }));
  });

  r.use((_req: Request, res: Response) => { res.status(404).json(errBody(res.locals["rid"] as string, "not_found", "Route inconnue.")); });
  router.use("/site/v1", r);
  // Erreurs de lecture du corps (JSON invalide, corps trop grand) → même enveloppe d'erreur
  router.use("/site/v1", (err: { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) { next(err); return; }
    const rid = (res.locals["rid"] as string | undefined) ?? crypto.randomUUID();
    if (err?.type === "entity.too.large") res.status(413).json(errBody(rid, "payload_too_large", "Corps trop volumineux (64 Ko max)."));
    else if (err?.type === "entity.parse.failed") res.status(400).json(errBody(rid, "invalid_json", "JSON invalide."));
    else res.status(500).json(errBody(rid, "internal", "Erreur interne."));
  });
}
