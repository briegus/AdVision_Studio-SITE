// Tests du MODE INVITÉ d'Orion (src/orion/handler.mjs). L'amont est un FAUX serveur local : aucun vrai modèle, aucune base réelle.
// Lancer : node --test tests/guest.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import { loadAiConfig, redacted, createGovernor, createChatHandler, createProvider, buildCapabilities, createMemoryStore, newGuestToken, verifyGuestToken, buildGuestCookie, GUEST_COOKIE, GUEST_POOL_ID } from '../src/orion/handler.mjs';

const KEY = 'sk-TEST-KEY-123';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const d = o => `data: ${JSON.stringify(o)}\n\n`; const delta = t => d({ choices: [{ delta: { content: t } }] });
function upstream(behavior) {
  const state = { reqs: [] };
  const srv = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; state.reqs.push(JSON.parse(b || '{}')); await behavior(req, res); });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, state, url: `http://127.0.0.1:${srv.address().port}` })));
}
const sse = parts => async (req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const p of parts) { res.write(p); await sleep(2); } res.end(); };
const cfgFor = (url, extra = {}) => loadAiConfig({ ORION_ENABLED: 'true', ORION_BASE_URL: url, ORION_MODEL: 'test-model', ORION_API_KEY: KEY, ORION_PROVIDER: 'openai-compatible', ORION_FREE_TIER_ONLY: 'false', ORION_LIMIT_RPM: '1000', ORION_LIMIT_RPD: '1000', ORION_LIMIT_TPM: '50000', ORION_LIMIT_TPD: '200000', ...extra });
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function serve(handler) { const srv = http.createServer((q, s) => handler(q, s)); await new Promise(r => srv.listen(0, '127.0.0.1', r)); return { srv, url: `http://127.0.0.1:${srv.address().port}` }; }
const msg = t => ({ messages: [{ role: 'user', content: t }] });

// Harnais : l'identité vient de l'en-tête « x-test-user » : « guest:<id> » = invité, « user » = compte, absent = personne.
async function harness({ cfgExtra = {}, search = null, memory = 'NOTE-MEMOIRE-PRIVEE' } = {}) {
  const up = await upstream(sse([delta('Salut'), 'data: [DONE]\n\n']));
  const cfg = cfgFor(up.url, cfgExtra); const store = createMemoryStore();
  const governor = createGovernor({ effectiveLimits: cfg.effectiveLimits, userLimits: cfg.userLimits, maxConcurrent: cfg.maxConcurrent, store });
  const h = createChatHandler({ config: cfg, governor, search, getProvider: () => createProvider(cfg), getMemory: async () => memory,
    authenticate: async req => { const v = req.headers['x-test-user']; if (!v) return null; return v.startsWith('guest:') ? { id: v, guest: true } : { id: v }; } });
  const s = await serve(h);
  return { up, cfg, governor, store, s, close() { up.srv.close(); s.srv.close(); } };
}

test('config invité : valeurs par défaut sûres, plafond commun dérivé du quota global, aucune clé exposée', () => {
  const c = loadAiConfig({ ORION_ENABLED: 'true', ORION_BASE_URL: 'https://api.groq.com/openai/v1', ORION_API_KEY: KEY });
  assert.equal(c.guest.enabled, true);
  assert.deepEqual(c.guest.limits, { requestsPerDay: 5, tokensPerDay: 10000, requestsPerMinute: 2 });
  assert.ok(c.guest.maxOutput <= c.efforts.low.maxOutput && c.guest.maxOutput === 600);
  assert.ok(c.guest.contextTokens <= c.contextTokens && c.guest.contextTokens === 3000);
  assert.equal(c.guest.pool.requestsPerDay, Math.floor(c.effectiveLimits.rpd * 0.2)); assert.equal(c.guest.pool.tokensPerDay, Math.floor(c.effectiveLimits.tpd * 0.2));
  assert.ok(!JSON.stringify(redacted(c)).includes(KEY)); assert.ok(redacted(c).guest);
  assert.equal(loadAiConfig({ ORION_GUEST_ENABLED: 'false' }).guest.enabled, false);
  const g = loadAiConfig({ ORION_GUEST_DAILY_REQUESTS: '2', ORION_GUEST_POOL_SHARE: '5' }).guest; assert.equal(g.limits.requestsPerDay, 2);
  assert.ok(g.pool.requestsPerDay <= 900 + 1, 'la part du pool est plafonnée à 90 %');
});

test('cookie invité : signé, infalsifiable, aucune confusion entre identifiants', () => {
  const t = newGuestToken('secret-A'); const id = verifyGuestToken('secret-A', t);
  assert.match(id, /^[A-Za-z0-9_-]{16,32}$/); assert.equal(verifyGuestToken('secret-B', t), null, 'autre clé serveur : refusé');
  assert.equal(verifyGuestToken('secret-A', t.slice(0, -2) + 'xx'), null, 'signature modifiée'); assert.equal(verifyGuestToken('secret-A', 'abc'), null);
  assert.equal(verifyGuestToken('secret-A', 'AAAAAAAAAAAAAAAAAAAAAA.' + t.split('.')[1]), null, 'identifiant remplacé');
  assert.equal(verifyGuestToken('secret-A', undefined), null); assert.equal(verifyGuestToken('secret-A', 'x'.repeat(500)), null);
  const c = buildGuestCookie(t); assert.ok(c.startsWith(GUEST_COOKIE + '=')); for (const a of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(c.includes(a)); assert.ok(!/Domain=/i.test(c));
});

test('capacités : un invité voit les restrictions déclarées par le serveur (niveau Low seul, pas de Web, pas de mémoire)', () => {
  const c = cfgFor('http://127.0.0.1:1'); const g = buildCapabilities(c, { webSearch: true, guest: true }); const u = buildCapabilities(c, { webSearch: true });
  assert.equal(g.mode, 'guest'); assert.deepEqual(g.efforts.map(e => e.id), ['low']); assert.equal(g.tools.web, false); assert.equal(g.defaults.effort, 'low');
  assert.equal(g.guest.memory, false); assert.equal(g.guest.historySync, false); assert.equal(g.guest.requestsPerDay, 5); assert.equal(g.efforts[0].maxOutputTokens, 600);
  assert.equal(u.mode, 'user'); assert.deepEqual(u.efforts.map(e => e.id), ['low', 'medium', 'high']); assert.equal(u.tools.web, true); assert.equal(u.guest, undefined);
  const off = cfgFor('http://127.0.0.1:1', { ORION_GUEST_ENABLED: 'false' }); assert.equal(buildCapabilities(off, { guest: true }).models[0].available, false);
});

test('chat invité : répond, niveau Low et sortie réduite imposés quoi que demande le navigateur, mémoire jamais injectée', async () => {
  const t = await harness();
  const r = await post(t.s.url, { ...msg('Bonjour'), effort: 'high', model: 'orion-1.0' }, { 'x-test-user': 'guest:g1' });
  assert.equal(r.status, 200); assert.match(await r.text(), /"content":"Salut"/);
  const sent = t.up.state.reqs[0]; assert.equal(sent.max_tokens, 600, 'sortie plafonnée côté serveur'); assert.equal(sent.reasoning_effort, undefined);
  assert.ok(!JSON.stringify(sent).includes('NOTE-MEMOIRE-PRIVEE'), 'aucune mémoire de compte pour un invité');
  const u = await post(t.s.url, { ...msg('Bonjour'), effort: 'high' }, { 'x-test-user': 'user1' }); await u.text();
  assert.equal(t.up.state.reqs[1].max_tokens, 2500, 'un compte garde son niveau demandé'); assert.ok(JSON.stringify(t.up.state.reqs[1]).includes('NOTE-MEMOIRE-PRIVEE'));
  t.close();
});

test('chat invité : recherche Web refusée côté serveur (403 sign_in_required), sans appel au fournisseur ni quota consommé', async () => {
  const t = await harness({ search: { provider: { id: 'fake', async search() { throw new Error('ne doit jamais être appelé'); } } } });
  const r = await post(t.s.url, { ...msg('actualité ?'), tools: { web: true } }, { 'x-test-user': 'guest:g1' });
  assert.equal(r.status, 403); assert.equal((await r.json()).error.code, 'sign_in_required'); assert.equal(t.up.state.reqs.length, 0);
  assert.equal((await t.store.getUser('guest:g1', new Date().toISOString().slice(0, 10))).requests, 0);
  t.close();
});

test('quota invité : au-delà de la limite du jour → 429 quota_exceeded avec Retry-After, aucun appel de plus au fournisseur ; un autre invité et un compte ne sont pas touchés', async () => {
  const t = await harness({ cfgExtra: { ORION_GUEST_DAILY_REQUESTS: '2', ORION_GUEST_PER_MINUTE: '50' } });
  for (let i = 0; i < 2; i++) { const r = await post(t.s.url, msg('a' + i), { 'x-test-user': 'guest:g1' }); assert.equal(r.status, 200); await r.text(); }
  const blocked = await post(t.s.url, msg('encore'), { 'x-test-user': 'guest:g1' });
  assert.equal(blocked.status, 429); assert.equal((await blocked.json()).error.code, 'quota_exceeded'); assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal(t.up.state.reqs.length, 2, 'le fournisseur n’a pas été appelé pour la 3e requête');
  const other = await post(t.s.url, msg('autre invité'), { 'x-test-user': 'guest:g2' }); assert.equal(other.status, 200); await other.text();
  const user = await post(t.s.url, msg('compte'), { 'x-test-user': 'user1' }); assert.equal(user.status, 200); await user.text();
  t.close();
});

test('quota invité par minute : 2 requêtes/minute par défaut, la 3e est refusée (ai_busy)', async () => {
  const t = await harness({ cfgExtra: { ORION_GUEST_DAILY_REQUESTS: '50' } });
  for (let i = 0; i < 2; i++) { const r = await post(t.s.url, msg('m' + i), { 'x-test-user': 'guest:g1' }); assert.equal(r.status, 200); await r.text(); }
  const r = await post(t.s.url, msg('m3'), { 'x-test-user': 'guest:g1' }); assert.equal(r.status, 429); assert.equal((await r.json()).error.code, 'ai_busy'); t.close();
});

test('plafond COMMUN des invités : des invités différents l’épuisent, puis tous les invités sont refusés (guest_capacity_reached) alors qu’un compte passe encore', async () => {
  // pool = 20 % de 1000 requêtes = 200 par défaut ; on le réduit via la part du pool (1 % de 1000 = 10) puis on le sature avec des invités différents.
  const t = await harness({ cfgExtra: { ORION_GUEST_POOL_SHARE: '0.01', ORION_GUEST_DAILY_REQUESTS: '5', ORION_GUEST_PER_MINUTE: '50' } });
  const cap = t.cfg.guest.pool.requestsPerDay; assert.equal(cap, Math.floor(t.cfg.effectiveLimits.rpd * 0.01));
  let ok = 0, refused = null;
  for (let i = 0; i < 30 && !refused; i++) { const r = await post(t.s.url, msg('x' + i), { 'x-test-user': 'guest:g' + i }); if (r.status === 200) { ok++; await r.text(); } else refused = r; }
  // Le plafond commun porte sur les requêtes ET sur les tokens : c'est le premier atteint qui bloque (ici les tokens : 1 % de 170 000).
  assert.ok(ok >= 1 && ok <= cap, 'au plus ' + cap + ' requêtes invités acceptées au total, obtenu : ' + ok); assert.ok(refused, 'le plafond commun finit par bloquer'); assert.equal(refused.status, 429); assert.equal((await refused.json()).error.code, 'guest_capacity_reached');
  const user = await post(t.s.url, msg('compte'), { 'x-test-user': 'user1' }); assert.equal(user.status, 200, 'un compte connecté n’est pas affecté par l’épuisement du pool'); await user.text();
  const pool = await t.store.getUser(GUEST_POOL_ID, new Date().toISOString().slice(0, 10)); assert.equal(pool.requests, ok); assert.ok(pool.tokens <= t.cfg.guest.pool.tokensPerDay && pool.requests <= t.cfg.guest.pool.requestsPerDay, 'jamais au-delà du plafond commun');
  t.close();
});

test('invités désactivés (ORION_GUEST_ENABLED=false) : 401, aucun appel au fournisseur ; les comptes fonctionnent', async () => {
  const t = await harness({ cfgExtra: { ORION_GUEST_ENABLED: 'false' } });
  const g = await post(t.s.url, msg('a'), { 'x-test-user': 'guest:g1' }); assert.equal(g.status, 401); assert.equal(t.up.state.reqs.length, 0);
  const n = await post(t.s.url, msg('a')); assert.equal(n.status, 401);
  const u = await post(t.s.url, msg('a'), { 'x-test-user': 'user1' }); assert.equal(u.status, 200); await u.text(); t.close();
});

test('requête invité trop grosse pour son contexte réduit : tronquée côté serveur (anciens messages écartés), jamais envoyée en entier', async () => {
  const t = await harness({ cfgExtra: { ORION_GUEST_CONTEXT_TOKENS: '600' } });
  const messages = []; for (let i = 0; i < 12; i++) { messages.push({ role: 'user', content: 'u' + i + ' ' + 'x'.repeat(800) }, { role: 'assistant', content: 'a' + i + ' ' + 'y'.repeat(800) }); } messages.push({ role: 'user', content: 'DERNIER' });
  const r = await post(t.s.url, { messages }, { 'x-test-user': 'guest:g1' }); assert.equal(r.status, 200); await r.text();
  const sent = t.up.state.reqs[0].messages; assert.ok(sent.length < messages.length / 2); assert.equal(sent.at(-1).content, 'DERNIER'); t.close();
});

test('réservation invité remboursée si le fournisseur est en panne : le quota de l’invité et le pool ne sont pas consommés pour rien', async () => {
  const up = await upstream(async (q, s) => { s.writeHead(401); s.end('{}'); });
  const cfg = cfgFor(up.url); const store = createMemoryStore(); const governor = createGovernor({ effectiveLimits: cfg.effectiveLimits, userLimits: cfg.userLimits, maxConcurrent: 2, store });
  const s = await serve(createChatHandler({ config: cfg, governor, getProvider: () => createProvider(cfg), authenticate: async () => ({ id: 'guest:g1', guest: true }) }));
  const r = await post(s.url, msg('a')); assert.equal(r.status, 503);
  const day = new Date().toISOString().slice(0, 10); assert.equal((await store.getUser('guest:g1', day)).requests, 0); assert.equal((await store.getUser(GUEST_POOL_ID, day)).requests, 0);
  up.srv.close(); s.srv.close();
});
