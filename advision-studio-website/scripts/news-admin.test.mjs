// Test de la passerelle News avec un faux bot (fetch simulé) : session vérifiée, liste blanche, clé jamais exposée, en-têtes obligatoires transmis.
import { test } from "node:test";
import assert from "node:assert/strict";
process.env.ADVISION_BOT_API_URL = "https://bot.test/api/site/v1";
process.env.ADVISION_BOT_API_KEY = "advk_secret.key";
process.env.SITE_URL = "https://site.test";
const handler = (await import("../netlify/functions/news-admin.mjs")).default;
const calls = []; let sessionOk = true;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url).endsWith("/api/auth/session")) return new Response("{}", { status: sessionOk ? 200 : 401 });
  return new Response(JSON.stringify({ news: { externalId: "n1", version: 2 }, items: [] }), { status: 200 });
};
const call = (body, auth = "Bearer admintoken123") => handler(new Request("https://site.test/.netlify/functions/news-admin", { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body) }));
const botCalls = () => calls.filter((c) => !c.url.endsWith("/api/auth/session"));

test("sans session valide : refus, aucun appel au bot avec la clé", async () => {
  calls.length = 0; assert.equal((await call({ op: "list" }, null)).status, 401);
  sessionOk = false; assert.equal((await call({ op: "list" })).status, 401); assert.equal(botCalls().length, 0); sessionOk = true;
});
test("création : brouillon forcé, champs filtrés, Idempotency-Key et lienSource transmis, clé côté serveur", async () => {
  calls.length = 0;
  const r = await call({ op: "create", externalId: "n1", idem: "create:abcdefgh", data: { titre: "T", contenu: "C", categorie: "info", imageUrl: "", evil: "x", publish: true } });
  assert.equal(r.status, 200); const c = botCalls()[0];
  assert.equal(c.url, "https://bot.test/api/site/v1/news"); assert.equal(c.init.headers.Authorization, "Bearer advk_secret.key"); assert.equal(c.init.headers["Idempotency-Key"], "create:abcdefgh");
  const b = JSON.parse(c.init.body); assert.equal(b.publish, false); assert.equal(b.evil, undefined); assert.equal(b.imageUrl, null); assert.equal(b.lienSource, "https://site.test/#/news?id=n1");
  assert.equal((await r.text()).includes("advk_secret"), false);
});
test("modification : If-Match obligatoire ; actions en liste blanche ; identifiants invalides refusés", async () => {
  calls.length = 0;
  assert.equal((await call({ op: "update", externalId: "n1", idem: "edit:abcdefgh", data: { titre: "T" } })).status, 400);
  assert.equal((await call({ op: "update", externalId: "n1", version: 3, idem: "edit:abcdefgh", data: { titre: "T" } })).status, 200);
  assert.equal(botCalls()[0].init.headers["If-Match"], "3");
  assert.equal((await call({ op: "publish", externalId: "n1", idem: "pub:abcdefgh" })).status, 200);
  assert.equal((await call({ op: "delete", externalId: "n1", idem: "del:abcdefgh" })).status, 400);
  assert.equal((await call({ op: "get", externalId: "../admin" })).status, 422);
  assert.equal((await call({ op: "publish", externalId: "n1", idem: "x" })).status, 422);
});
test("méthode autre que POST refusée", async () => { assert.equal((await handler(new Request("https://site.test/x"))).status, 405); });
