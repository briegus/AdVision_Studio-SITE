// api/adminAuthRoutes.ts — Connexion administrateur (PHASE 5) : sessions persistantes en base, anti-force-brute persistant, double authentification (TOTP).
import express from "express";
import type { Request, Response, NextFunction, Router } from "express";
import crypto from "node:crypto";
import { parseAdminAccounts, verifyAdminLogin, adminContext, attemptKeys, lockoutRemainingMs, registerFailure, clearFailures, createSession, getSession, revokeSessionByToken, revokeSessionById, revokeOtherSessions, listSessions, twoFactorEnabled, beginSetup, confirmSetup, verifySecondFactor, disableTwoFactor, regenerateRecovery, recoveryCodesLeft, createChallenge, completeChallenge, markSessionTwoFactor, purgeAdminSecurity, applyTwoFactorReset, SESSION_TTL_MS, hashIp, type SessionInfo } from "../services/adminSecurity.js";
import { logAudit } from "../studio/notify.js";

// ═════ fusionné depuis src/api/cspRoutes.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// cspRoutes.ts — collecte des rapports de Content Security Policy (CSP) du site
//
// Phase « report-only » : le navigateur signale ce que la politique BLOQUERAIT, sans rien bloquer. On agrège les rapports
// (par directive + ressource bloquée + page) afin d'écrire une politique stricte à partir de données réelles, puis de la rendre bloquante.
//   POST /api/csp-report            (public, sans cookie) : reçoit les rapports (report-uri : application/csp-report ; Reporting API : application/reports+json)
//   GET  /api/admin/csp-reports     (administrateur)      : synthèse agrégée
// Aucune table : tout est gardé en mémoire (plafonné) et journalisé. Un redémarrage de Render remet la synthèse à zéro : c'est volontaire
// (aucune migration, aucune donnée personnelle conservée). Les adresses sont réduites à origine + chemin (jamais la requête ni le fragment).
// ═══════════════════════════════════════════════════════════════════════════════
export interface CspSample { directive: string; blocked: string; page: string; disposition: string }
export interface CspBucket extends CspSample { key: string; count: number; first: number; last: number }

const MAX_BUCKETS = 300, MAX_PER_MINUTE_PER_IP = 60;
const buckets = new Map<string, CspBucket>();
const hits = new Map<string, { n: number; reset: number }>();
let total = 0, rejected = 0;

const cut = (s: unknown, n: number): string => (typeof s === "string" ? s : "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, n);
/** Réduit une adresse à origine + chemin ; « inline », « eval », « data », « blob » sont conservés tels quels. */
export function safeUrl(raw: unknown): string {
  const s = cut(raw, 600).trim();
  if (!s) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s.length > 40 ? s.slice(0, 40) : s;          // inline, eval, data, blob, self…
  try { const u = new URL(s); return `${u.origin}${u.pathname}`.slice(0, 300); } catch { return "invalid-url"; }
}

/** Normalise les deux formats de rapport en une liste d'échantillons (jamais d'exception). */
export function parseReports(body: unknown): CspSample[] {
  const out: CspSample[] = [];
  const one = (r: Record<string, unknown>, disposition: string) => {
    const directive = cut(r["effective-directive"] ?? r["effectiveDirective"] ?? r["violated-directive"] ?? r["violatedDirective"], 80).split(" ")[0] ?? "";
    if (!directive) return;
    out.push({ directive, blocked: safeUrl(r["blocked-uri"] ?? r["blockedURL"] ?? r["blockedURI"]), page: safeUrl(r["document-uri"] ?? r["documentURL"] ?? r["documentURI"]), disposition: cut(r["disposition"] ?? disposition, 12) || disposition });
  };
  if (Array.isArray(body)) {                                   // Reporting API : [{ type: "csp-violation", body: {…} }]
    for (const e of body.slice(0, 20)) if (e && typeof e === "object" && (e as Record<string, unknown>)["type"] === "csp-violation") { const b = (e as Record<string, unknown>)["body"]; if (b && typeof b === "object") one(b as Record<string, unknown>, "report"); }
  } else if (body && typeof body === "object") {              // report-uri : { "csp-report": {…} }
    const r = (body as Record<string, unknown>)["csp-report"];
    if (r && typeof r === "object") one(r as Record<string, unknown>, "report");
  }
  return out;
}

export function recordReports(samples: CspSample[], now = Date.now()): number {
  for (const s of samples) {
    total++;
    const key = `${s.directive}|${s.blocked}|${s.page}`;
    const b = buckets.get(key);
    if (b) { b.count++; b.last = now; continue; }
    if (buckets.size >= MAX_BUCKETS) { const oldest = [...buckets.values()].sort((a, z) => a.last - z.last)[0]; if (oldest) buckets.delete(oldest.key); }
    buckets.set(key, { ...s, key, count: 1, first: now, last: now });
    console.warn(`[CSP] ${s.directive} bloquerait ${s.blocked || "(inline)"} sur ${s.page}`);          // visible dans les journaux Render
  }
  return samples.length;
}

export function cspSummary() {
  const list = [...buckets.values()].sort((a, z) => z.count - a.count);
  const byDirective: Record<string, number> = {};
  for (const b of list) byDirective[b.directive] = (byDirective[b.directive] ?? 0) + b.count;
  return { total, rejected, distinct: list.length, byDirective, reports: list.slice(0, 100), since: "dernier redémarrage du service" };
}
export function resetCspReports(): void { buckets.clear(); hits.clear(); total = 0; rejected = 0; }

function limited(ip: string, now = Date.now()): boolean {
  const h = hits.get(ip);
  if (!h || h.reset < now) { if (hits.size > 5000) hits.clear(); hits.set(ip, { n: 1, reset: now + 60_000 }); return false; }
  h.n++; return h.n > MAX_PER_MINUTE_PER_IP;
}

const parser = express.json({ type: ["application/csp-report", "application/reports+json", "application/json"], limit: "16kb" });

/** Point de collecte PUBLIC (à monter AVANT l'authentification). */
export function registerCspCollector(router: Router): void {
  router.post("/csp-report", (req: Request, res: Response, next: NextFunction) => {
    if (limited(String(req.ip ?? "?"))) { rejected++; res.sendStatus(429); return; }
    parser(req, res, (err?: unknown) => {
      if (err) { rejected++; res.sendStatus(400); return; }
      try { recordReports(parseReports(req.body)); } catch { rejected++; }
      res.sendStatus(204);                                      // toujours 204 : le navigateur n'a rien à savoir de plus
    });
    void next;
  });
}

/** Synthèse pour l'administration (à monter APRÈS l'authentification). */
export function registerCspAdmin(router: Router): void {
  router.get("/admin/csp-reports", (_req: Request, res: Response) => { res.json(cspSummary()); });
  router.delete("/admin/csp-reports", (_req: Request, res: Response) => { resetCspReports(); res.json({ ok: true }); });
}
// ═════ fin de la fusion ═════

type AuthedRequest = Request & { adminSession?: SessionInfo; adminToken?: string };
const SETUP_PATHS = /^\/auth\/(2fa|session|sessions|logout)/;
const bearer = (req: Request): string | null => { const h = req.headers.authorization ?? ""; return h.startsWith("Bearer ") ? h.slice(7) : null; };
const getClientIp = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? "unknown";   // req.ip fiable : « trust proxy » actif (index.ts)
const str = (x: unknown, max: number): string => (typeof x === "string" ? x.slice(0, max) : "");
const userHash = (u: string): string => crypto.createHash("sha256").update(u.toLowerCase()).digest("hex").slice(0, 8);

/** Enregistre les routes /auth/* de l'administration et renvoie le middleware d'authentification à appliquer aux routes protégées. */
export function registerAdminAuthRoutes(router: Router, allowedOrigins: string[]): (req: Request, res: Response, next: NextFunction) => void {
  const requireTwoFactor = () => String(process.env["ADMIN_REQUIRE_2FA"] ?? "").toLowerCase() === "true";

  // Réinitialisation de secours + nettoyage périodique (échecs silencieux : jamais bloquant)
  void applyTwoFactorReset(process.env).then(done => { if (done.length) console.warn(`[SÉCURITÉ] 2FA réinitialisée pour : ${done.join(", ")} — retirez ADMIN_2FA_RESET de Render.`); }).catch(() => {});
  setInterval(() => { void purgeAdminSecurity().catch(() => {}); }, 6 * 3_600_000).unref();   // était 10 min : ne supprime que des lignes expirées depuis plus de 7 jours (la validité d'une session ne dépend pas de la purge)

  async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const token = bearer(req);
      const s = token ? await getSession(token) : null;
      if (!token || !s) { res.status(401).json({ error: "Non authentifié." }); return; }
      if (requireTwoFactor() && !s.twoFactor && !SETUP_PATHS.test(req.path)) {
        res.status(403).json({ error: "La double authentification est obligatoire : activez-la dans l'onglet « Accès et données ».", code: "2fa_setup_required" }); return;
      }
      (req as AuthedRequest).adminSession = s; (req as AuthedRequest).adminToken = token;
      adminContext.run({ user: s.user }, () => next());   // le journal d'audit sait QUI agit
    } catch (e) { console.error("[AUTH]", e instanceof Error ? e.message : e); res.status(500).json({ error: "Erreur d'authentification." }); }
  }
  const guarded = (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: Request, res: Response): void => {
    fn(req as AuthedRequest, res).catch(e => { console.error("[AUTH]", e instanceof Error ? e.message : e); if (!res.headersSent) res.status(500).json({ error: "Erreur serveur." }); });
  };
  const originOk = (req: Request, res: Response): boolean => {
    if (process.env["NODE_ENV"] === "production" && allowedOrigins.length === 0) { res.status(500).json({ error: "ALLOWED_ORIGINS non configuré côté serveur : la connexion admin est désactivée par sécurité." }); return false; }
    if (allowedOrigins.length > 0 && !allowedOrigins.includes(String(req.headers.origin ?? ""))) { res.status(403).json({ error: "Origine non autorisée." }); return false; }
    return true;
  };
  const finish = async (res: Response, user: string, ip: string, twoFactor: boolean, extra: Record<string, unknown> = {}): Promise<void> => {
    const { token } = await createSession(user, ip, twoFactor);
    await logAudit({ action: "admin.connexion", objetType: "config", auteur: user, details: `ip#${hashIp(ip).slice(0, 8)}${twoFactor ? " 2fa" : ""}` });
    res.json({ token, expiresIn: SESSION_TTL_MS, user, twoFactor, ...extra });
  };

  // ── Connexion : identifiant + mot de passe, puis (si activée) code 2FA ──
  router.post("/auth/login", guarded(async (req, res) => {
    const ip = getClientIp(req);
    const userIn = str(req.body?.user, 30).trim(), password = str(req.body?.password, 200);
    const keys = attemptKeys(ip, userIn || "admin");
    const wait = await lockoutRemainingMs(keys);
    if (wait > 0) { res.status(429).json({ error: `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 60_000)} min.` }); return; }
    const { accounts } = parseAdminAccounts(process.env);
    if (!accounts.length) { res.status(500).json({ error: "ADMIN_PASSWORD (ou ADMIN_USERS) non configuré côté serveur." }); return; }
    if (!originOk(req, res)) return;
    const who = verifyAdminLogin(accounts, userIn, password);
    if (!who) {
      const remaining = await registerFailure(keys);
      void logAudit({ action: "admin.connexion.echec", objetType: "config", auteur: "inconnu", details: `compte#${userHash(userIn || "admin")} ip#${hashIp(ip).slice(0, 8)}` });
      res.status(401).json({ error: "Mot de passe incorrect.", remaining }); return;
    }
    await clearFailures(keys);
    if (await twoFactorEnabled(who.toLowerCase())) {
      const c = await createChallenge(who.toLowerCase());
      res.json({ twoFactorRequired: true, challenge: c.id, expiresIn: c.expiresInMs, user: who }); return;
    }
    await finish(res, who, ip, false, { mustSetup2fa: requireTwoFactor() });
  }));

  router.post("/auth/login/2fa", guarded(async (req, res) => {
    const ip = getClientIp(req);
    const challenge = str(req.body?.challenge, 60), code = str(req.body?.code, 30);
    if (!challenge || !code) { res.status(400).json({ error: "Code requis." }); return; }
    if (!originOk(req, res)) return;
    const ipKeys = attemptKeys(ip, undefined);
    const wait = await lockoutRemainingMs(ipKeys);
    if (wait > 0) { res.status(429).json({ error: `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 60_000)} min.` }); return; }
    const r = await completeChallenge(challenge, code);
    if (!r.ok) {
      const keys = attemptKeys(ip, r.user ?? undefined); const remaining = await registerFailure(keys);
      const lockedUser = r.user ? await lockoutRemainingMs(keys) : 0;
      void logAudit({ action: "admin.2fa.echec", objetType: "config", auteur: r.user ?? "inconnu", details: `${r.reason ?? "wrong"} ip#${hashIp(ip).slice(0, 8)}` });
      if (lockedUser > 0) { res.status(429).json({ error: `Trop de tentatives. Réessayez dans ${Math.ceil(lockedUser / 60_000)} min.` }); return; }
      res.status(401).json({ error: r.reason === "expired" ? "Le délai est dépassé : reconnectez-vous." : r.reason === "locked" ? "Trop d'essais : reconnectez-vous." : "Code incorrect.", remaining, code: r.reason }); return;
    }
    await clearFailures(attemptKeys(ip, r.user!));
    const left = r.usedRecovery ? await recoveryCodesLeft(r.user!) : undefined;
    const display = parseAdminAccounts(process.env).accounts.find(a => a.name.toLowerCase() === r.user)?.name ?? r.user!;
    await finish(res, display, ip, true, r.usedRecovery ? { recoveryUsed: true, recoveryLeft: left } : {});
  }));

  router.post("/auth/logout", requireAuth, guarded(async (req, res) => {
    if (req.adminToken) await revokeSessionByToken(req.adminToken);
    res.json({ ok: true });
  }));

  // ── Session courante, double authentification, sessions actives ──
  router.get("/auth/session", requireAuth, guarded(async (req, res) => {
    const s = req.adminSession!; const enabled = await twoFactorEnabled(s.user.toLowerCase());
    res.json({ user: s.user, twoFactor: s.twoFactor, twoFactorEnabled: enabled, required: requireTwoFactor(), mustSetup2fa: requireTwoFactor() && !s.twoFactor });
  }));
  router.get("/auth/2fa", requireAuth, guarded(async (req, res) => {
    const u = req.adminSession!.user.toLowerCase();
    res.json({ enabled: await twoFactorEnabled(u), recoveryLeft: await recoveryCodesLeft(u), required: requireTwoFactor() });
  }));

  /** Les routes qui valident un code (activer, désactiver, régénérer) subissent le même verrouillage que la connexion. */
  const codeGuard = async (req: AuthedRequest, res: Response): Promise<{ keys: string[]; user: string } | null> => {
    const user = req.adminSession!.user.toLowerCase(); const keys = attemptKeys(getClientIp(req), user);
    const wait = await lockoutRemainingMs(keys);
    if (wait > 0) { res.status(429).json({ error: `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 60_000)} min.` }); return null; }
    return { keys, user };
  };
  router.post("/auth/2fa/setup", requireAuth, guarded(async (req, res) => {
    const u = req.adminSession!.user.toLowerCase();
    try { const r = await beginSetup(u); await logAudit({ action: "admin.2fa.preparation", objetType: "config", auteur: req.adminSession!.user }); res.json({ secret: r.secret, uri: r.uri }); }
    catch (e) { res.status(409).json({ error: e instanceof Error ? e.message : "Impossible." }); }
  }));
  router.post("/auth/2fa/enable", requireAuth, guarded(async (req, res) => {
    const g = await codeGuard(req, res); if (!g) return;
    const codes = await confirmSetup(g.user, str(req.body?.code, 10).trim());
    if (!codes) { const remaining = await registerFailure(g.keys); res.status(400).json({ error: "Code incorrect.", remaining }); return; }
    await clearFailures(g.keys); await markSessionTwoFactor(req.adminSession!.id);
    await logAudit({ action: "admin.2fa.activee", objetType: "config", auteur: req.adminSession!.user });
    res.json({ ok: true, recoveryCodes: codes });
  }));
  router.post("/auth/2fa/disable", requireAuth, guarded(async (req, res) => {
    const g = await codeGuard(req, res); if (!g) return;
    if (requireTwoFactor()) { res.status(409).json({ error: "La double authentification est obligatoire sur ce serveur (ADMIN_REQUIRE_2FA)." }); return; }
    const r = await verifySecondFactor(g.user, str(req.body?.code, 30));
    if (!r.ok) { const remaining = await registerFailure(g.keys); res.status(400).json({ error: "Code incorrect.", remaining }); return; }
    await clearFailures(g.keys); await disableTwoFactor(g.user);
    await logAudit({ action: "admin.2fa.desactivee", objetType: "config", auteur: req.adminSession!.user });
    res.json({ ok: true });
  }));
  router.post("/auth/2fa/recovery", requireAuth, guarded(async (req, res) => {
    const g = await codeGuard(req, res); if (!g) return;
    const r = await verifySecondFactor(g.user, str(req.body?.code, 30));
    if (!r.ok || r.usedRecovery) { const remaining = await registerFailure(g.keys); res.status(400).json({ error: "Saisissez le code à 6 chiffres de votre application.", remaining }); return; }
    await clearFailures(g.keys);
    await logAudit({ action: "admin.2fa.recuperation_regeneree", objetType: "config", auteur: req.adminSession!.user });
    res.json({ recoveryCodes: await regenerateRecovery(g.user) });
  }));
  router.get("/auth/sessions", requireAuth, guarded(async (req, res) => {
    const me = req.adminSession!.id;
    res.json({ sessions: (await listSessions()).map(s => ({ id: s.id, user: s.user, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, twoFactor: s.twoFactor, current: s.id === me, ip: s.ipHash ? `#${s.ipHash.slice(0, 6)}` : null })) });
  }));
  router.post("/auth/sessions/revoke-others", requireAuth, guarded(async (req, res) => {
    const n = await revokeOtherSessions(req.adminSession!.user, req.adminSession!.id);
    await logAudit({ action: "admin.session.revoquees", objetType: "config", auteur: req.adminSession!.user, details: `${n} session(s)` });
    res.json({ ok: true, revoked: n });
  }));
  router.delete("/auth/sessions/:id", requireAuth, guarded(async (req, res) => {
    const id = String(req.params["id"] ?? "");
    if (id === req.adminSession!.id) { res.status(400).json({ error: "Pour fermer votre propre session, utilisez « Déconnexion »." }); return; }
    if (!(await revokeSessionById(id))) { res.status(404).json({ error: "Session introuvable." }); return; }
    await logAudit({ action: "admin.session.revoquee", objetType: "config", objetId: id, auteur: req.adminSession!.user });
    res.json({ ok: true });
  }));

  return (req, res, next) => { void requireAuth(req, res, next); };
}
