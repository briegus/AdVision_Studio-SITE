// ═══════════════════════════════════════════════════════════════════════════════
// api/authRoutes.ts — Connexion des CLIENTS du site : Google, Discord ou adresse e-mail (code à 6 chiffres)
//
//  GET  /api/auth/providers                    → { google, discord, email } (ce qui est réellement configuré)
//  GET  /api/auth/google|discord/start?return= → redirige vers le fournisseur (état signé + cookie nonce)
//  GET  /api/auth/google|discord/callback      → vérifie l'état, lit le profil, crée/relie le compte,
//                                                 renvoie le navigateur vers le site avec un TICKET à usage unique (60 s)
//  POST /api/auth/exchange        { ticket }   → échange le ticket contre un jeton de session
//  POST /api/auth/email/request   { email, name?, lang? } · POST /api/auth/email/verify { id, code }
//  GET  /api/me · GET /api/me/demandes · POST /api/me/logout · DELETE /api/me   (jeton Bearer du compte)
//
// Le jeton de session n'apparaît jamais dans une URL : seul le ticket (valable 60 s, usage unique) y transite.
// ═══════════════════════════════════════════════════════════════════════════════
import crypto from "node:crypto";
import type { Router, Request, Response } from "express";
import type { SiteUser } from "@prisma/client";
import { db } from "../services/database.js";
import { mailerConfigured } from "../services/mailer.js";
import { EMAIL_RE, verificationSecret, createLimiter, issueCode, checkCode, verificationDeps, sendFlowError } from "../services/verificationFlow.js";
import { authorizeUrl, fetchProfile, parseCookies, randomToken, safeReturnUrl, sha256, signState, verifyState, type OAuthProfile, type Provider } from "../services/oauth.js";
import { createSession, publicUser, userFromRequest, sessionTokenFrom, aiSiteOrigins, isAiOrigin, setSessionCookie, clearSessionCookieOn } from "../services/siteAuth.js";
import { logAudit } from "../studio/notify.js";

// ═════ fusionné depuis src/studio/rgpd.ts (limite de 100 fichiers GitHub) ═════
// studio/rgpd.ts — Données personnelles (PHASE 5) : export, anonymisation, conservation.
// Principe : les éléments MÉTIER (demandes, projets, tickets) sont archivés, jamais supprimés ; ce sont les données qui IDENTIFIENT une personne
// qui sont exportées / anonymisées sur demande (ou après la durée de conservation choisie par le studio). L'anonymisation garde la ligne métier.
export const ANON_LABEL = "Anonymisé";
export interface Subject { userId?: string | null; email?: string | null; discordId?: string | null }
export type AnonScope = "identite" | "complet";

const lower = (s?: string | null): string | null => (s ? s.trim().toLowerCase() : null);
export const emailTag = (email: string): string => crypto.createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 8);   // pour le journal : jamais l'adresse en clair

/** Critères qui retrouvent les demandes d'une personne : compte du site, identifiant Discord, ou e-mail de contact (demandes sans compte). */
function demandeWhere(s: Subject): Record<string, unknown> | null {
  const or: Record<string, unknown>[] = [];
  if (s.userId) or.push({ siteUserId: s.userId });
  if (s.discordId) or.push({ discordId: s.discordId });
  const e = lower(s.email); if (e) or.push({ contact: { startsWith: e, mode: "insensitive" } });
  return or.length ? { OR: or } : null;
}
function avisIds(s: Subject): string[] { return [s.userId, s.userId && `site:${s.userId}`, s.discordId].filter((x): x is string => !!x); }
const parse = (j: string | null | undefined): unknown => { try { return JSON.parse(j ?? "{}"); } catch { return {}; } };

/** Export lisible (droit d'accès / portabilité) : tout ce que le système conserve sur la personne, sans notes internes du studio. */
export async function buildExport(s: Subject): Promise<Record<string, unknown>> {
  const email = lower(s.email);
  const user = s.userId ? await db.siteUser.findUnique({ where: { id: s.userId } }) : email ? await db.siteUser.findUnique({ where: { email } }) : null;
  const subj: Subject = { userId: user?.id ?? s.userId, discordId: user?.discordId ?? s.discordId, email: email ?? user?.email };
  const w = demandeWhere(subj);
  const demandes = w ? await db.demande.findMany({ where: w, orderBy: { createdAt: "desc" }, take: 500 }) : [];
  const ids = avisIds(subj);
  const avis = ids.length ? await db.avis.findMany({ where: { userId: { in: ids } }, orderBy: { createdAt: "desc" }, take: 200 }) : [];
  const sessions = user ? await db.siteSession.findMany({ where: { userId: user.id }, select: { createdAt: true, expiresAt: true } }) : [];
  const pending = subj.email ? await db.siteVerification.count({ where: { email: subj.email } }) : 0;
  return {
    generatedAt: new Date().toISOString(),
    notice: "Export des données personnelles conservées par AdVision Studio. Les messages échangés dans les tickets Discord ne sont pas inclus (ils restent dans Discord) ; contactez-nous pour les obtenir.",
    account: user ? { id: user.id, email: user.email, emailVerified: user.emailVerified, name: user.name, avatarUrl: user.avatarUrl, googleLinked: !!user.googleId, discordLinked: !!user.discordId, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt, activeSessions: sessions.length } : null,
    requests: demandes.map((d: Record<string, unknown>) => ({ ref: d["ref"], status: d["statut"], source: d["source"], type: d["type"], createdAt: d["createdAt"], name: d["demandeur"], brand: d["marque"], formula: d["typePub"], service: d["prestationNom"], description: d["description"], format: d["format"], duration: d["duree"], budget: d["budget"], contact: d["contact"], references: d["references"], answers: parse(d["donnees"] as string) })),
    reviews: avis.map((a: Record<string, unknown>) => ({ createdAt: a["createdAt"], source: a["source"], displayedName: a["auteurNom"], rating: a["note"], comment: a["commentaire"], status: a["status"], requestRef: a["demandeRef"] })),
    pendingVerifications: pending,
  };
}

/** Supprime l'historique, la mémoire et les préférences Orion d'un compte (aucune clé étrangère : rien ne le fait automatiquement). Ne bloque jamais la suppression du compte, mais journalise l'échec. */
async function purgeOrionData(userId: string): Promise<boolean> {
  try {
    await Promise.all([db.aiConversation.deleteMany({ where: { userId } }), db.aiMemory.deleteMany({ where: { userId } }), db.aiUserPref.deleteMany({ where: { userId } })]);
    return true;
  } catch (e) { console.error("[RGPD] Purge des données Orion impossible pour un compte supprimé :", e instanceof Error ? e.message : e); return false; }
}

export interface AnonResult { demandes: number; avis: number; accountDeleted: boolean; verifications: number }
/** Anonymise une personne. « identite » : nom, contact, identifiants retirés des demandes (le contenu métier reste). « complet » : retire aussi le texte libre de la demande. */
export async function anonymizePerson(s: Subject, scope: AnonScope, opts: { deleteAccount?: boolean } = {}): Promise<AnonResult> {
  const email = lower(s.email);
  const user = s.userId ? await db.siteUser.findUnique({ where: { id: s.userId } }) : email ? await db.siteUser.findUnique({ where: { email } }) : null;
  const subj: Subject = { userId: user?.id ?? s.userId, discordId: user?.discordId ?? s.discordId, email: email ?? user?.email };
  const w = demandeWhere(subj);
  const data: Record<string, unknown> = { demandeur: ANON_LABEL, contact: null, discordId: null, siteUserId: null };
  if (scope === "complet") Object.assign(data, { marque: null, description: "Contenu supprimé à la demande de la personne concernée.", references: null, budget: null, donnees: "{}" });
  const d = w ? await db.demande.updateMany({ where: w, data }) : { count: 0 };
  const ids = avisIds(subj);
  const a = ids.length ? await db.avis.updateMany({ where: { userId: { in: ids } }, data: { auteurNom: "Anonyme", ...(scope === "complet" ? { commentaire: null } : {}) } }) : { count: 0 };
  const v = subj.email ? await db.siteVerification.deleteMany({ where: { email: subj.email } }) : { count: 0 };
  let accountDeleted = false;
  if (user && opts.deleteAccount !== false) {
    await purgeOrionData(user.id);   // historique + mémoire Orion (effacement RGPD demandé par l'administration compris)
    await db.siteSession.deleteMany({ where: { userId: user.id } }); await db.siteAuthTicket.deleteMany({ where: { userId: user.id } });
    await db.siteUser.delete({ where: { id: user.id } }); accountDeleted = true;
  }
  return { demandes: d.count, avis: a.count, accountDeleted, verifications: v.count };
}

export const retentionMonths = (env: NodeJS.ProcessEnv): number => { const n = Number(env["RETENTION_DEMANDES_MONTHS"]); return Number.isInteger(n) && n >= 1 && n <= 240 ? n : 0; };

/** Tâche périodique de conservation. Ne supprime AUCUNE ligne métier : elle retire seulement les codes/sessions périmés et, si le studio a fixé une durée
 *  (RETENTION_DEMANDES_MONTHS), anonymise l'identité des demandes traitées/archivées plus anciennes que cette durée. Désactivée par défaut (durée à décider). */
export async function runRetention(env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<{ verifications: number; sessions: number; tickets: number; anonymized: number }> {
  const v = await db.siteVerification.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 3600_000) } } });
  const s = await db.siteSession.deleteMany({ where: { expiresAt: { lt: now } } });
  const t = await db.siteAuthTicket.deleteMany({ where: { expiresAt: { lt: now } } });
  let anonymized = 0; const months = retentionMonths(env);
  if (months) {
    const cutoff = new Date(now); cutoff.setMonth(cutoff.getMonth() - months);
    const rows = await db.demande.findMany({
      where: { updatedAt: { lt: cutoff }, AND: [{ OR: [{ archived: true }, { statut: { in: ["traitee", "refusee"] } }] }, { OR: [{ contact: { not: null } }, { discordId: { not: null } }, { siteUserId: { not: null } }, { demandeur: { not: ANON_LABEL } }] }] },
      select: { id: true }, take: 200,
    });
    if (rows.length) anonymized = (await db.demande.updateMany({ where: { id: { in: rows.map((r: { id: string }) => r.id) } }, data: { demandeur: ANON_LABEL, contact: null, discordId: null, siteUserId: null } })).count;
  }
  return { verifications: v.count, sessions: s.count, tickets: t.count, anonymized };
}
// ═════ fin de la fusion ═════

const limited = createLimiter();
const origins = () => (process.env["ALLOWED_ORIGINS"] ?? "").split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean);
// Sites autorisés comme destination du retour de connexion : site classique (ALLOWED_ORIGINS) + site AI (AI_SITE_ORIGINS). L'administration, elle, ne regarde QUE ALLOWED_ORIGINS.
const returnOrigins = () => [...origins(), ...aiSiteOrigins()];
// Mode « cookie » (site AI) : la session est posée en cookie HttpOnly et le jeton n'est PAS renvoyé dans le JSON. Refusé si l'origine n'est pas un site AI déclaré.
const wantsCookie = (req: Request): boolean => req.body?.session === "cookie";
function refuseCookieMode(req: Request, res: Response): boolean {
  if (!wantsCookie(req) || isAiOrigin(req)) return false;
  res.status(403).json({ code: "forbidden_origin", error: "Origine non autorisée." });
  return true;
}
function sendSession(req: Request, res: Response, s: { token: string; expiresAt: Date }, user: SiteUser): void {
  if (wantsCookie(req)) { setSessionCookie(res, s.token, s.expiresAt); res.json({ expiresAt: s.expiresAt, user: publicUser(user) }); return; }
  res.json({ token: s.token, expiresAt: s.expiresAt, user: publicUser(user) });
}
const isProd = () => process.env["NODE_ENV"] === "production";
const apiBase = () => (process.env["API_PUBLIC_URL"] || process.env["RENDER_EXTERNAL_URL"] || "").replace(/\/$/, "");
const redirectUri = (p: Provider) => `${apiBase()}/api/auth/${p}/callback`;

function credentials(p: Provider): { clientId: string; clientSecret: string } | null {
  const clientId = p === "google" ? process.env["GOOGLE_CLIENT_ID"] : process.env["DISCORD_CLIENT_ID"];
  const clientSecret = p === "google" ? process.env["GOOGLE_CLIENT_SECRET"] : process.env["DISCORD_CLIENT_SECRET"];
  return clientId && clientSecret && apiBase() ? { clientId, clientSecret } : null;
}

async function upsertFromProfile(p: OAuthProfile): Promise<SiteUser> {
  const find = (id: string) => (p.provider === "google" ? db.siteUser.findUnique({ where: { googleId: id } }) : db.siteUser.findUnique({ where: { discordId: id } }));
  let user = await find(p.id);
  if (!user && p.email && p.emailVerified) {
    // Même adresse e-mail VÉRIFIÉE par le fournisseur → on relie au compte existant (un seul compte par personne)
    const byMail = await db.siteUser.findUnique({ where: { email: p.email } });
    if (byMail) {
      const avatarUrl = byMail.avatarUrl ?? p.avatarUrl;
      if (p.provider === "google") user = await db.siteUser.update({ where: { id: byMail.id }, data: { googleId: p.id, emailVerified: true, avatarUrl } });
      else                         user = await db.siteUser.update({ where: { id: byMail.id }, data: { discordId: p.id, emailVerified: true, avatarUrl } });
    }
  }
  if (!user) {
    const verified = !!p.email && p.emailVerified;
    const base = { email: verified ? p.email : null, emailVerified: verified, name: p.name, avatarUrl: p.avatarUrl };
    user = p.provider === "google"
      ? await db.siteUser.create({ data: { ...base, googleId: p.id } })
      : await db.siteUser.create({ data: { ...base, discordId: p.id } });
  } else {
    user = await db.siteUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  }
  return user;
}

async function issueTicket(userId: string): Promise<string> {
  const ticket = randomToken(32);
  await db.siteAuthTicket.create({ data: { id: sha256(ticket), userId, expiresAt: new Date(Date.now() + 60_000) } });
  db.siteAuthTicket.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});
  return ticket;
}

const cookie = (nonce: string | null) =>
  `adv_oauth=${nonce ?? ""}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${nonce ? 600 : 0}${isProd() ? "; Secure" : ""}`;

export function registerAuthRoutes(router: Router): void {
  router.get("/auth/providers", (_req, res) => {
    res.json({ google: !!credentials("google"), discord: !!credentials("discord"), email: mailerConfigured() });
  });

  // ───────── 1) départ vers Google / Discord ─────────
  router.get("/auth/:provider/start", (req: Request, res: Response) => {
    const p = req.params["provider"] as Provider;
    if (p !== "google" && p !== "discord") { res.status(404).json({ error: "Fournisseur inconnu." }); return; }
    const ret = safeReturnUrl(req.query["return"], returnOrigins(), !isProd());
    if (!ret) { res.status(400).json({ error: "Adresse de retour non autorisée (ALLOWED_ORIGINS)." }); return; }
    const c = credentials(p);
    if (!c) { res.redirect(302, `${ret}#/login?error=provider_off`); return; }
    if (limited(`oauth-start:${req.ip}`, 30, 600_000)) { res.redirect(302, `${ret}#/login?error=rate`); return; }

    const nonce = randomToken(16);
    const state = signState(verificationSecret(), { n: nonce, r: ret, p, exp: Date.now() + 10 * 60_000 });
    res.setHeader("Set-Cookie", cookie(nonce));
    res.redirect(302, authorizeUrl(p, { clientId: c.clientId, redirectUri: redirectUri(p), state }));
  });

  // ───────── 2) retour du fournisseur ─────────
  router.get("/auth/:provider/callback", async (req: Request, res: Response) => {
    const p = req.params["provider"] as Provider;
    const st = p === "google" || p === "discord" ? verifyState(verificationSecret(), String(req.query["state"] ?? "")) : null;
    if (!st || st.p !== p) { res.status(400).type("text/plain").send("Connexion invalide ou expirée. Retournez sur le site et réessayez."); return; }
    res.setHeader("Set-Cookie", cookie(null));

    const back = (code: string) => res.redirect(302, `${st.r}#/login?error=${code}`);
    const nonce = parseCookies(req.headers.cookie)["adv_oauth"] ?? "";
    const a = Buffer.from(nonce), b = Buffer.from(st.n);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { back("state"); return; }   // le navigateur n'est pas celui qui a lancé la connexion
    if (req.query["error"] || typeof req.query["code"] !== "string") { back("denied"); return; }
    const c = credentials(p);
    if (!c) { back("provider_off"); return; }

    try {
      const profile = await fetchProfile(p, req.query["code"], { ...c, redirectUri: redirectUri(p) });
      const user = await upsertFromProfile(profile);
      const ticket = await issueTicket(user.id);
      void logAudit({ action: "client.connexion", objetType: "config", auteur: `site:${user.id}`, details: p });
      res.redirect(302, `${st.r}#/auth?ticket=${ticket}`);
    } catch (e) {
      console.error("[AUTH]", e instanceof Error ? e.message : e);
      back("failed");
    }
  });

  // ───────── 3) ticket → jeton de session ─────────
  router.post("/auth/exchange", async (req, res) => {
    const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : "";
    if (ticket.length < 20 || ticket.length > 100) { res.status(400).json({ error: "Ticket invalide." }); return; }
    if (refuseCookieMode(req, res)) return;   // avant de consommer le ticket
    if (limited(`exchange:${req.ip}`, 30, 600_000)) { res.status(429).json({ error: "Trop de tentatives." }); return; }
    try {
      const id = sha256(ticket);
      const t = await db.siteAuthTicket.findUnique({ where: { id } });
      const used = await db.siteAuthTicket.deleteMany({ where: { id } });          // usage unique, atomique
      if (!t || used.count === 0 || t.expiresAt < new Date()) { res.status(410).json({ error: "Connexion expirée, réessayez." }); return; }
      const user = await db.siteUser.findUnique({ where: { id: t.userId } });
      if (!user) { res.status(410).json({ error: "Compte introuvable." }); return; }
      const s = await createSession(user.id);
      sendSession(req, res, s, user);
    } catch (e) { console.error("[AUTH]", e); res.status(500).json({ error: "Connexion impossible pour le moment." }); }
  });

  // ───────── 4) connexion par adresse e-mail (code à 6 chiffres) ─────────
  router.post("/auth/email/request", async (req, res) => {
    const b = req.body ?? {};
    if (typeof b.website === "string" && b.website.trim()) { res.json({ ok: true, id: "x" }); return; }
    const email = typeof b.email === "string" ? b.email.trim().toLowerCase().slice(0, 200) : "";
    const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 80) : email.split("@")[0] ?? "Client";
    if (!EMAIL_RE.test(email)) { res.status(400).json({ code: "invalid_email", error: "Adresse e-mail invalide." }); return; }
    if (limited(`login-ip:${req.ip}`, 10, 3_600_000) || limited(`login-mail:${email}`, 4, 3_600_000)) { res.status(429).json({ code: "rate_limited", error: "Trop de demandes. Réessayez dans une heure." }); return; }
    if (!mailerConfigured()) { res.status(503).json({ code: "mail_unavailable", error: "L'envoi d'e-mails n'est pas disponible pour le moment. Utilisez Google ou Discord." }); return; }
    try {
      const r = await issueCode(verificationDeps(), { email, purpose: "login", payload: JSON.stringify({ name }), name, lang: b.lang === "en" ? "en" : "fr" });
      if (!r.ok) { sendFlowError(res, r); return; }
      res.json({ ok: true, id: r.id, expiresInSec: r.expiresInSec, cooldownSec: r.cooldownSec });
    } catch (e) { console.error("[AUTH]", e instanceof Error ? e.message : e); res.status(500).json({ code: "server_error", error: "Envoi impossible pour le moment. Réessayez." }); }
  });

  router.post("/auth/email/verify", async (req, res) => {
    if (refuseCookieMode(req, res)) return;   // avant de consommer le code
    if (limited(`login-verify:${req.ip}`, 30, 3_600_000)) { res.status(429).json({ code: "rate_limited", error: "Trop de tentatives." }); return; }
    try {
      const r = await checkCode(verificationDeps(), { id: req.body?.id, code: req.body?.code, purpose: "login" });
      if (!r.ok) { sendFlowError(res, r); return; }

      const name = (JSON.parse(r.payload) as { name?: string }).name ?? r.email.split("@")[0] ?? "Client";
      let user = await db.siteUser.findUnique({ where: { email: r.email } });
      user = user
        ? await db.siteUser.update({ where: { id: user.id }, data: { emailVerified: true, lastLoginAt: new Date() } })
        : await db.siteUser.create({ data: { email: r.email, emailVerified: true, name } });
      const s = await createSession(user.id);
      void logAudit({ action: "client.connexion", objetType: "config", auteur: `site:${user.id}`, details: "email" });
      sendSession(req, res, s, user);
    } catch (e) { console.error("[AUTH]", e); res.status(500).json({ code: "server_error", error: "Connexion impossible pour le moment." }); }
  });

  // ───────── 5) compte connecté ─────────
  router.get("/me", async (req, res) => {
    const u = await userFromRequest(req);
    if (!u) { res.status(401).json({ error: "Non connecté." }); return; }
    res.json({ user: publicUser(u) });
  });

  router.get("/me/demandes", async (req, res) => {
    const u = await userFromRequest(req);
    if (!u) { res.status(401).json({ error: "Non connecté." }); return; }
    const rows = await db.demande.findMany({
      where: { OR: [{ siteUserId: u.id }, ...(u.discordId ? [{ discordId: u.discordId }] : [])] }, orderBy: { createdAt: "desc" }, take: 50,
      select: { ref: true, statut: true, marque: true, typePub: true, format: true, duree: true, description: true, createdAt: true },
    });
    res.json({ demandes: rows });
  });

  router.post("/me/logout", async (req, res) => {
    const t = sessionTokenFrom(req);
    if (t) await db.siteSession.deleteMany({ where: { id: sha256(t.token) } }).catch(() => {});
    if (t?.via === "cookie") clearSessionCookieOn(res);   // site AI : le cookie HttpOnly ne peut être effacé que par le serveur
    res.json({ ok: true });
  });

  // Export des données personnelles (droit d'accès / portabilité)
  router.get("/me/export", async (req, res) => {
    const u = await userFromRequest(req);
    if (!u) { res.status(401).json({ error: "Non connecté." }); return; }
    const data = await buildExport({ userId: u.id });
    void logAudit({ action: "client.export_donnees", objetType: "config", auteur: `site:${u.id}` });
    res.setHeader("Content-Disposition", 'attachment; filename="mes-donnees-advision-studio.json"');
    res.json(data);
  });

  // Suppression du compte (RGPD) : sessions supprimées ; demandes conservées mais détachées du compte.
  // Avec ?anonymize=1, l'identité portée par les demandes (nom, contact) est aussi effacée ; le contenu métier reste (archivage).
  router.delete("/me", async (req, res) => {
    const u = await userFromRequest(req);
    if (!u) { res.status(401).json({ error: "Non connecté." }); return; }
    const orionPurged = await purgeOrionData(u.id);   // données Orion du compte (les compteurs de quota sont conservés exprès)
    if (req.query["anonymize"] === "1") await anonymizePerson({ userId: u.id }, "identite", { deleteAccount: true });
    else { await db.demande.updateMany({ where: { siteUserId: u.id }, data: { siteUserId: null } }); await db.siteUser.delete({ where: { id: u.id } }); }
    if (sessionTokenFrom(req)?.via === "cookie") clearSessionCookieOn(res);
    void logAudit({ action: "client.compte_supprime", objetType: "config", auteur: `site:${u.id}`, details: (req.query["anonymize"] === "1" ? "avec anonymisation des demandes" : "demandes conservées") + (orionPurged ? "" : " ; PURGE ORION ÉCHOUÉE (données IA à supprimer à la main)") });
    res.json({ ok: true });
  });
}
