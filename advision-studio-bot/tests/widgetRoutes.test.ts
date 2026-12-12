// @ts-nocheck — test de routes : Express réel + base de quotas EN MÉMOIRE (aucune base ni fournisseur réels).
// Lancer : npx tsx --test tests/guestRoutes.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

process.env.VERIFY_SECRET = "test-secret-widget-routes";
// Base factice : aucune requête de compte n'est faite pour un invité ; seule la recherche d'une session (jeton inconnu) répond « rien ».
(globalThis as any)._db = { siteSession: { findUnique: async () => null, deleteMany: async () => ({ count: 0 }) } };

const { createOrion, registerWidgetRoutes } = await import("../src/orion/service.js");

function memDb() {
  const u = new Map<string, any>(), g = new Map<string, any>(), s = new Map<string, any>();
  const upsertIn = (m: Map<string, any>, k: string, a: any) => { const cur = m.get(k); if (cur) { for (const [f, v] of Object.entries(a.update)) cur[f] += (v as any).increment ?? 0; } else m.set(k, { ...a.create }); };
  return {
    aiUsageDaily: { findUnique: async (a: any) => u.get(a.where.userId_day.userId + "|" + a.where.userId_day.day) ?? null, upsert: async (a: any) => upsertIn(u, a.where.userId_day.userId + "|" + a.where.userId_day.day, a), deleteMany: async () => ({}) },
    aiUsageGlobalDaily: { findUnique: async (a: any) => g.get(a.where.day) ?? null, upsert: async (a: any) => upsertIn(g, a.where.day, a), deleteMany: async () => ({}) },
    aiSearchUsage: { findUnique: async () => null, upsert: async () => ({}), updateMany: async () => ({}), deleteMany: async () => ({}) },
    _u: u,
  };
}
const fakeProvider = { stream: async function* () { yield { type: "delta", text: "ok" }; } };

async function start(envExtra: Record<string, string> = {}) {
  const db = memDb();
  const env = { ORION_ENABLED: "true", ORION_PROVIDER: "openai-compatible", ORION_BASE_URL: "https://x.test/v1", ORION_MODEL: "m", ORION_API_KEY: "k", ORION_FREE_TIER_ONLY: "false",
    ORION_LIMIT_RPM: "1000", ORION_LIMIT_RPD: "1000", ORION_LIMIT_TPM: "50000", ORION_LIMIT_TPD: "200000", ORION_WIDGET_PER_MINUTE: "50", ALLOWED_ORIGINS: "https://advision-studio.netlify.app", ...envExtra };
  // Même assemblage que createOrionForApi() : identité du widget = compte du site classique, sinon jeton signé, sinon empreinte d'IP.
  const { widgetKey } = await import("../src/services/siteAuth.js");
  const orion = createOrion({ db: db as any, env, getProvider: () => fakeProvider,
    authenticate: async () => null, authenticateWidget: async (req: any) => ({ id: await widgetKey(req), guest: true }) });
  const app = express(); app.set("trust proxy", 1);
  const router = express.Router(); registerWidgetRoutes(router, orion); app.use("/api", router);
  const srv = http.createServer(app); await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
  return { db, orion, base: `http://127.0.0.1:${(srv.address() as any).port}/api`, close: () => srv.close() };
}
const SITE = "https://advision-studio.netlify.app";
const chat = (base: string, token?: string, body: any = { messages: [{ role: "user", content: "Salut" }] }, origin: string | null = SITE) =>
  fetch(base + "/widget/chat", { method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}), ...(token ? { "X-Widget-Token": token } : {}) }, body: JSON.stringify(body) });
const session = (base: string, token?: string) => fetch(base + "/widget/session", { headers: { ...(token ? { "X-Widget-Token": token } : {}) } });

test("session : appelée à l'ouverture seulement ; émet UN jeton signé, aucun cookie, limites publiques sans secret", async () => {
  const t = await start();
  const r = await session(t.base); assert.equal(r.status, 200); assert.equal(r.headers.get("cache-control"), "no-store"); assert.equal(r.headers.getSetCookie?.().length ?? 0, 0, "aucun cookie");
  const j: any = await r.json(); assert.equal(j.enabled, true); assert.match(j.token, /^[A-Za-z0-9_-]{16,32}\.[A-Za-z0-9_-]{10,}$/);
  assert.equal(j.limits.requestsPerDay, 8); assert.equal(j.limits.maxMessageChars, 500); assert.equal(j.requests.used, 0); assert.ok(!JSON.stringify(j).includes("k\""), "aucun secret");
  const again: any = await (await session(t.base, j.token)).json(); assert.equal(again.token, undefined, "jeton valide : pas de nouveau jeton");
  const forged: any = await (await session(t.base, "AAAAAAAAAAAAAAAAAAAAAAAA.forged")).json(); assert.ok(forged.token, "jeton falsifié : remplacé");
  t.close();
});

test("session : désactivée (ORION_WIDGET_ENABLED=false) → enabled:false, aucun jeton", async () => {
  const t = await start({ ORION_WIDGET_ENABLED: "false" }); const j: any = await (await session(t.base)).json(); assert.deepEqual(j, { enabled: false }); t.close();
});

test("chat par jeton : compté pour CE visiteur, la session le reflète, le quota bloque ensuite (429) sans toucher un autre visiteur", async () => {
  const t = await start({ ORION_WIDGET_DAILY_REQUESTS: "2" });
  const a: any = await (await session(t.base)).json(), b: any = await (await session(t.base)).json(); assert.notEqual(a.token, b.token);
  for (let i = 0; i < 2; i++) { const r = await chat(t.base, a.token); assert.equal(r.status, 200); assert.match(await r.text(), /"content":"ok"/); }
  const u: any = await (await session(t.base, a.token)).json(); assert.equal(u.requests.used, 2); assert.equal(u.requests.limit, 2);
  const blocked = await chat(t.base, a.token); assert.equal(blocked.status, 429); assert.equal((await blocked.json() as any).error.code, "quota_exceeded");
  const other = await chat(t.base, b.token); assert.equal(other.status, 200); await other.text();
  t.close();
});

test("chat SANS jeton : compteur par empreinte d'IP (jamais illimité) ; l'IP n'est jamais stockée en clair ; clés du widget séparées de celles du site AI", async () => {
  const t = await start({ ORION_WIDGET_DAILY_REQUESTS: "2" });
  for (let i = 0; i < 2; i++) { const r = await chat(t.base); assert.equal(r.status, 200); await r.text(); }
  assert.equal((await chat(t.base)).status, 429);
  const keys = [...t.db._u.keys()]; assert.ok(keys.some(k => k.startsWith("widget:ip-")), "clé par empreinte d'IP"); assert.ok(!keys.some(k => /127\.0\.0\.1|::1/.test(k)), "aucune IP en clair");
  assert.ok(keys.every(k => k.startsWith("widget:")), "aucune clé du site AI (guest:… / compte) n'est utilisée"); t.close();
});

test("chat : origine refusée (absente ou inconnue) → 403 ; corps invalide → 400 ; aucune dépense", async () => {
  const t = await start();
  assert.equal((await chat(t.base, undefined, undefined, null)).status, 403); assert.equal((await chat(t.base, undefined, undefined, "https://evil.test")).status, 403);
  assert.equal((await chat(t.base, undefined, { messages: [] })).status, 400);
  assert.equal(t.db._u.size, 0, "rien n'a été compté ni appelé"); t.close();
});

test("branchement : le routeur de l'API monte le widget APRÈS le CORS et autorise l'en-tête X-Widget-Token (contrôle statique du source)", async () => {
  const { readFileSync } = await import("node:fs"); const s = readFileSync(new URL("../src/api/apiRouter.ts", import.meta.url), "utf8");
  assert.ok(s.includes("Content-Type, Authorization, X-Widget-Token")); assert.ok(s.indexOf("registerWidgetRoutes(router, orion)") > s.indexOf("Access-Control-Allow-Origin"), "monté après le CORS");
  assert.ok(s.indexOf("registerWidgetRoutes(router, orion)") > s.indexOf("router.use(express.json"), "monté après le parseur 64 ko");
});
