// @ts-nocheck — test de routes : Express réel + base de quotas EN MÉMOIRE (aucune base ni fournisseur réels).
// Lancer : npx tsx --test tests/guestRoutes.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

process.env.VERIFY_SECRET = "test-secret-guest-routes";
// Base factice : aucune requête de compte n'est faite pour un invité ; seule la recherche d'une session (jeton inconnu) répond « rien ».
(globalThis as any)._db = { siteSession: { findUnique: async () => null, deleteMany: async () => ({ count: 0 }) } };

const { createOrion, registerOrionRoutes } = await import("../src/orion/service.js");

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
    ORION_LIMIT_RPM: "1000", ORION_LIMIT_RPD: "1000", ORION_LIMIT_TPM: "50000", ORION_LIMIT_TPD: "200000", ORION_GUEST_PER_MINUTE: "50", ...envExtra };
  // Même assemblage que createOrionForApi() : compte connecté, sinon INVITÉ. Ici on rejoue l'authentification réelle (siteAuth) via le service.
  const { userFromRequest, guestKey } = await import("../src/services/siteAuth.js");
  const orion = createOrion({ db: db as any, env, getProvider: () => fakeProvider,
    authenticate: async (req: any) => { const user = await userFromRequest(req); return user ? { id: user.id } : { id: guestKey(req), guest: true }; } });
  const app = express(); app.set("trust proxy", 1);
  const router = express.Router(); registerOrionRoutes(router, orion); app.use("/api", router);
  const srv = http.createServer(app); await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
  return { db, orion, base: `http://127.0.0.1:${(srv.address() as any).port}/api`, close: () => srv.close() };
}
const cookieOf = (r: Response) => { const sc = r.headers.getSetCookie?.() ?? []; const c = sc.find(x => x.startsWith("__Host-advision_guest=")); return c ? { raw: c, pair: c.split(";")[0]! } : null; };
const chat = (base: string, cookie?: string, body: any = { messages: [{ role: "user", content: "Salut" }] }) =>
  fetch(base + "/ai/chat", { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });

test("capabilities (visiteur) : mode invité déclaré, cookie d'identité posé HttpOnly/Secure/SameSite=Lax, une seule fois", async () => {
  const t = await start();
  const r = await fetch(t.base + "/ai/capabilities"); assert.equal(r.status, 200);
  const j: any = await r.json(); assert.equal(j.mode, "guest"); assert.deepEqual(j.efforts.map((e: any) => e.id), ["low"]); assert.equal(j.tools.web, false); assert.equal(j.guest.requestsPerDay, 5);
  const c = cookieOf(r); assert.ok(c, "cookie posé"); for (const a of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(c!.raw.includes(a), a); assert.ok(!/Domain=/i.test(c!.raw));
  assert.equal(r.headers.get("cache-control"), "no-store");
  const again = await fetch(t.base + "/ai/capabilities", { headers: { Cookie: c!.pair } }); assert.equal(cookieOf(again), null, "cookie valide : pas de nouveau cookie");
  const forged = await fetch(t.base + "/ai/capabilities", { headers: { Cookie: "__Host-advision_guest=AAAAAAAAAAAAAAAAAAAAAAAA.forged" } }); assert.ok(cookieOf(forged), "cookie falsifié : remplacé");
  t.close();
});

test("chat invité par cookie : compté pour CE navigateur, /me/usage le reflète, le quota bloque ensuite (429) sans toucher un autre visiteur", async () => {
  const t = await start({ ORION_GUEST_DAILY_REQUESTS: "2" });
  const c1 = cookieOf(await fetch(t.base + "/ai/capabilities"))!.pair, c2 = cookieOf(await fetch(t.base + "/ai/capabilities"))!.pair;
  assert.notEqual(c1, c2, "deux visiteurs, deux identités");
  let u: any = await (await fetch(t.base + "/ai/me/usage", { headers: { Cookie: c1 } })).json(); assert.equal(u.guest, true); assert.equal(u.requests.used, 0); assert.equal(u.requests.limit, 2);
  for (let i = 0; i < 2; i++) { const r = await chat(t.base, c1); assert.equal(r.status, 200); assert.match(await r.text(), /"content":"ok"/); }
  u = await (await fetch(t.base + "/ai/me/usage", { headers: { Cookie: c1 } })).json(); assert.equal(u.requests.used, 2);
  const blocked = await chat(t.base, c1); assert.equal(blocked.status, 429); assert.equal((await blocked.json() as any).error.code, "quota_exceeded");
  const other = await chat(t.base, c2); assert.equal(other.status, 200); await other.text();
  t.close();
});

test("chat invité SANS cookie : compteur par adresse IP (jamais illimité) ; l'IP n'est jamais stockée en clair", async () => {
  const t = await start({ ORION_GUEST_DAILY_REQUESTS: "2" });
  for (let i = 0; i < 2; i++) { const r = await chat(t.base); assert.equal(r.status, 200); await r.text(); }
  const r = await chat(t.base); assert.equal(r.status, 429);
  const keys = [...t.db._u.keys()]; assert.ok(keys.some(k => k.startsWith("guest:ip-")), "clé par empreinte d'IP"); assert.ok(!keys.some(k => /127\.0\.0\.1|::1/.test(k)), "aucune IP en clair");
  t.close();
});

test("un invité n'accède à AUCUNE donnée de compte : historique, mémoire → 401 ; un faux cookie de session reste un invité", async () => {
  const t = await start();
  for (const [m, p] of [["GET", "/ai/conversations"], ["GET", "/ai/memory"], ["DELETE", "/ai/conversations"], ["POST", "/ai/memory"]] as const) {
    const r = await fetch(t.base + p, { method: m, headers: { "Content-Type": "application/json", Origin: "https://x.test" }, body: m === "POST" ? "{\"text\":\"abc\"}" : undefined }); assert.equal(r.status, 401, m + " " + p);
  }
  const fakeSession = "__Host-advision_session=" + "a".repeat(40);
  const caps: any = await (await fetch(t.base + "/ai/capabilities", { headers: { Cookie: fakeSession } })).json(); assert.equal(caps.mode, "guest");
  t.close();
});

test("invités désactivés : capabilities et chat refusent un visiteur (401), aucun cookie n'est posé", async () => {
  const t = await start({ ORION_GUEST_ENABLED: "false" });
  const r = await fetch(t.base + "/ai/capabilities"); assert.equal(r.status, 401); assert.equal(cookieOf(r), null);
  assert.equal((await chat(t.base)).status, 401); assert.equal((await fetch(t.base + "/ai/me/usage")).status, 401);
  t.close();
});

test("limite d'émission : au plus 20 nouveaux cookies invités par heure et par IP (au-delà, pas de cookie : le compteur par IP s'applique)", async () => {
  const t = await start(); let issued = 0, notIssued = 0;
  // IP dédiée à ce test (trust proxy = 1) : le limiteur d'émission est partagé par le processus, les autres tests ont déjà consommé l'IP locale.
  for (let i = 0; i < 24; i++) { const r = await fetch(t.base + "/ai/capabilities", { headers: { "X-Forwarded-For": "203.0.113.77" } }); if (cookieOf(r)) issued++; else notIssued++; await r.text(); }
  assert.equal(issued, 20); assert.equal(notIssued, 4); t.close();
});
