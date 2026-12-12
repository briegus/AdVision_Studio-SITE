// ═══════════════════════════════════════════════════════════════════════════════
// index.ts — Point d'entrée V3
//
// AMÉLIORATIONS :
//  • Validation .env stricte au démarrage (fail-fast clair)
//  • Health check HTTP enrichi : ws, db, uptime, version
//  • Anti-crash avec rate-limit (évite la boucle infinie sur crash répété)
//  • SIGTERM / SIGINT → shutdown propre garanti
//  • (le schéma n'est plus appliqué automatiquement : voir scripts/db-push.mjs)
// ═══════════════════════════════════════════════════════════════════════════════

import "dotenv/config";
import express     from "express";
import { BotClient } from "./client/BotClient.js";
import apiRouter    from "./api/apiRouter.js";
import { db, assertDatabaseReachable, checkSchemaCurrent } from "./services/database.js";
import { installEmojiStyling } from "./studio/emojis.js";

installEmojiStyling();   // style des emojis (actif seulement quand le jeu est installé ; sinon Unicode inchangé)

// ── Auto-ping (garde le service éveillé sur Render/plateformes similaires) ────
// Render (et d'autres hébergeurs à instance gratuite) met en veille un service
// web après ~15 min sans requête HTTP entrante. On s'auto-ping toutes les 4 min
// pour rester en dessous de ce seuil — sans dépendre d'un service tiers.
//
// RENDER_EXTERNAL_URL est fourni automatiquement par Render à l'exécution pour
// tout service web. Sur un autre hébergeur (Railway, Fly.io...), définis
// SELF_PING_URL manuellement si besoin (facultatif — inutile si le plan ne met
// jamais le service en veille).
function startSelfPing(): void {
  const url = process.env["RENDER_EXTERNAL_URL"] || process.env["SELF_PING_URL"];
  if (!url) {
    console.log("[SELF-PING] Aucune URL publique détectée (RENDER_EXTERNAL_URL / SELF_PING_URL) — auto-ping désactivé.");
    return;
  }

  const PING_INTERVAL_MS = 4 * 60_000; // 4 min < 15 min de seuil de mise en veille Render
  console.log(`[SELF-PING] Activé — ping de ${url} toutes les ${PING_INTERVAL_MS / 60_000} min.`);

  setInterval(() => {
    fetch(`${url.replace(/\/$/, "")}/health`)
      .then(r => console.log(`[SELF-PING] ${r.status} — ${new Date().toISOString()}`))
      .catch(e => console.warn("[SELF-PING] Échec (pas grave, on retente au prochain tour) :", e instanceof Error ? e.message : e));
  }, PING_INTERVAL_MS);
}

// ── Validation .env ───────────────────────────────────────────────────────────
const REQUIRED_ENV = ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "DATABASE_URL"];
const missing = REQUIRED_ENV.filter(k => !process.env[k]);
if (missing.length > 0) {
  console.error(`[BOOT] Variables d'environnement manquantes : ${missing.join(", ")}`);
  process.exit(1);
}

// ── Contrôle de configuration (avertissements lisibles dans les logs Render) ───────────────
{
  const warn = (m: string) => console.warn(`[CONFIG] ⚠️ ${m}`);
  const pwd = process.env["ADMIN_PASSWORD"] ?? "";
  if (!pwd) warn("ADMIN_PASSWORD absent : la connexion au panel Admin du site est impossible.");
  else if (pwd.length < 12) warn("ADMIN_PASSWORD trop court (< 12 caractères) : choisissez un mot de passe long et unique.");
  if (!(process.env["ALLOWED_ORIGINS"] ?? "").trim()) warn("ALLOWED_ORIGINS absent : en production la connexion admin et la connexion des clients sont refusées. Renseignez l'URL de votre site Netlify.");
  if (!process.env["BREVO_API_KEY"] && !process.env["RESEND_API_KEY"]) warn("Aucun fournisseur d'e-mail (BREVO_API_KEY ou RESEND_API_KEY) : les codes de vérification ne peuvent pas être envoyés.");
  else if (!process.env["MAIL_FROM_EMAIL"]) warn("MAIL_FROM_EMAIL absent : l'envoi d'e-mails est désactivé.");
  // AdVision Studio AI (Orion) : seulement des avertissements, jamais bloquants (le bot et le site classique fonctionnent sans)
  if (process.env["ORION_ENABLED"] === "true") {
    if (!process.env["ORION_API_KEY"]) warn("ORION_ENABLED=true mais ORION_API_KEY absent : Orion reste désactivé.");
    if (!(process.env["AI_SITE_ORIGINS"] ?? "").trim()) warn("AI_SITE_ORIGINS absent : le site AdVision Studio AI ne peut ni se connecter ni appeler Orion (connexion par cookie refusée).");
  }
  if (!process.env["API_PUBLIC_URL"] && !process.env["RENDER_EXTERNAL_URL"] && (process.env["GOOGLE_CLIENT_ID"] || process.env["DISCORD_CLIENT_SECRET"])) warn("API_PUBLIC_URL absent : la connexion Google/Discord ne peut pas construire son URL de retour.");
}

// ── Base de données Neon ──────────────────────────────────────────────────────
// Le schéma n'est appliqué NI au build NI au démarrage : opération manuelle et explicite (npm run db:diff puis db:apply, scripts/db-push.mjs).
// Historique : l'ancien build lançait db push à chaque déploiement ; une base indisponible (quota Neon) bloquait alors tout déploiement.
// Plus ancien encore : l'ancien `db push --accept-data-loss` à chaque boot pouvait effacer des colonnes/données, et son
// échec était ignoré (le bot démarrait « cassé »). Ici on vérifie seulement que la base répond.
try {
  await assertDatabaseReachable();
  console.log("[DB] ✅ Connexion Neon OK");
  // Le schéma n'est plus appliqué automatiquement : on vérifie qu'il est à jour et on REFUSE de démarrer sinon (Render conserve alors
  // l'ancienne version en ligne). SCHEMA_CHECK=warn : avertir seulement. SCHEMA_CHECK=off : ne pas vérifier.
  if ((process.env["SCHEMA_CHECK"] ?? "strict") !== "off") {
    const sc = await checkSchemaCurrent();
    if (sc.ok) console.log("[DB] ✅ Schéma à jour");
    else {
      console.error(`[DB] ❌ La base n'est pas à jour par rapport à prisma/schema.prisma : ${sc.problems.join(", ")}.\n` +
        "     → Depuis votre poste, avec DATABASE_URL (et DIRECT_URL) de Neon : npm run db:diff (aperçu), puis npm run db:apply (après instantané Neon).");
      if ((process.env["SCHEMA_CHECK"] ?? "strict") === "strict") process.exit(1);
    }
  }
} catch (e) {
  console.error("[DB] ❌ Impossible de joindre la base de données :", e instanceof Error ? e.message : e);
  process.exit(1);   // inutile de démarrer le bot sans base : on échoue clairement dans les logs
}

// ── Anti-crash global avec rate-limit + alerte Discord ────────────────────────
let _crashCount  = 0;
let _crashWindow = Date.now();

async function sendCrashAlert(type: string, err: unknown): Promise<void> {
  try {
    const cfg = await db.config.findFirst();
    const url = (cfg as unknown as { alertWebhookUrl?: string | null })?.alertWebhookUrl || process.env["ALERT_WEBHOOK_URL"];
    if (!url) return;
    const message = err instanceof Error ? `${err.message}\n${err.stack?.slice(0, 500) ?? ""}` : String(err);
    await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embeds: [{
          title:       `🚨 Crash bot AdVision Studio — ${type}`,
          description: `\`\`\`${message.slice(0, 1900)}\`\`\``,
          color:       0xFF4757,
          timestamp:   new Date().toISOString(),
        }],
      }),
    });
  } catch { /* best-effort, ne doit jamais faire planter le crash handler lui-même */ }
}

function handleCrash(type: string, err: unknown): void {
  const now = Date.now();
  if (now - _crashWindow > 60_000) { _crashCount = 0; _crashWindow = now; }
  _crashCount++;

  console.error(`[CRASH:${type}] (${_crashCount}/10 dans la fenêtre)`, err);
  sendCrashAlert(type, err);

  // Note volontaire : on ne fait JAMAIS process.exit() ici. discord.js gère déjà
  // la reconnexion au gateway tout seul, et un exit() forcé peut déclencher un
  // crash-loop côté Render (délais de redémarrage croissants, voire arrêt du
  // service jusqu'à intervention manuelle) — bien pire qu'un état applicatif
  // dégradé temporaire. On se contente de logguer + alerter, et le bot continue.
  if (_crashCount >= 10) {
    console.error("[CRASH] Beaucoup de crashs répétés en peu de temps — le bot continue de tourner, mais regarde les logs.");
  }
}

process.on("uncaughtException",  err  => handleCrash("uncaughtException", err));
process.on("unhandledRejection", err  => handleCrash("unhandledRejection", err));

// ── Client ────────────────────────────────────────────────────────────────────
const client = new BotClient();

// ── Shutdown propre ───────────────────────────────────────────────────────────
process.on("SIGTERM", () => void client.shutdown());
process.on("SIGINT",  () => void client.shutdown());

// ── Health check HTTP + Dashboard admin (Render / Railway) ───────────────────
const port = Number(process.env["PORT"]) || 0;
if (port > 0) {
  const app = express();
  // Nombre de proxys devant le bot (Render = 1). Si les limites anti-abus s'appliquent à TOUS les visiteurs à la fois,
  // l'IP vue est celle d'un intermédiaire : vérifiez « Admin → État → IP vue » et ajustez TRUST_PROXY_HOPS.
  const hops = Number.parseInt(process.env["TRUST_PROXY_HOPS"] ?? "1", 10);
  app.set("trust proxy", Number.isInteger(hops) && hops >= 0 && hops <= 5 ? hops : 1);
  app.disable("x-powered-by");

  // En-têtes de sécurité (équivalent allégé de helmet, sans dépendance). Le bot ne sert plus de pages HTML
  // d'administration (l'admin vit sur le site) : API JSON uniquement, avec anti-clickjacking, anti-sniffing et HSTS.
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env["NODE_ENV"] === "production") res.setHeader("Strict-Transport-Security", "max-age=15552000");
    next();
  });   // Render = 1 proxy : req.ip devient l'IP réelle et x-forwarded-for n'est plus falsifiable

  // Assets statiques (logo AdVision Studio, etc.) — /public à la racine du repo
  app.use("/public", express.static("public"));

  // Endpoint léger pour UptimeRobot / cron-job.org / Render health check : répond toujours 200 immédiatement.
  app.get("/health", (_req, res) => { res.status(200).json({ ok: true, t: Date.now() }); });

  // Readiness : contrôle RÉEL de la base et de Discord (à utiliser pour une alerte, PAS pour un ping toutes les 5 min :
  // chaque appel réveille Neon et consomme des heures de calcul de son offre gratuite).
  app.get("/ready", async (_req, res) => {
    const h = await client.healthCheck().catch(() => null);
    const ready = !!h && h.dbOk && client.isReady();
    res.status(ready ? 200 : 503).json({ ready, db: h?.dbOk ?? false, discord: client.isReady() });
  });

  app.get("/", async (_req, res) => {
    try {
      const health = await client.healthCheck();
      const status = health.ws < 1000 && health.dbOk ? 200 : 503;
      res.status(status).json({
        ok:      status === 200,
        bot:     client.user?.username ?? "non connecté",
        ws:      `${health.ws}ms`,
        db:      health.dbOk ? `${health.db}ms` : "INJOIGNABLE",
        uptime:  `${Math.floor(health.uptime / 60_000)}min`,
        version: "V4",
        api:     "/api",
      });
    } catch {
      res.status(503).type("text/plain").send("Bot en démarrage");
    }
  });

  app.use("/api", apiRouter(client));

  // Gestionnaire d'erreurs global : jamais de stack trace ni de détail interne renvoyés au client.
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number })?.status;
    if (status === 400 || status === 413) { res.status(status).json({ error: status === 413 ? "Requête trop volumineuse." : "Requête invalide." }); return; }
    console.error("[HTTP] erreur non gérée :", err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ error: "Erreur interne." });
  });

  app.listen(port, "0.0.0.0", () => {
    console.log(`[HTTP] API + health check sur le port ${port} (/api, /health, /ready)`);
    if (!process.env["ADMIN_PASSWORD"]) {
      console.warn("[ADMIN] ⚠️ ADMIN_PASSWORD non défini — /api (connexion admin du site) refusera toute connexion tant que cette variable d'env n'est pas configurée.");
    }
    startSelfPing();
  });
}

console.log("[BOOT] Bot starting…");
await client.start();
