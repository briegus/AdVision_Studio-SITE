// Tests du WIDGET Orion du site classique (src/orion/handler.mjs, canal « widget »). L'amont est un FAUX serveur local : aucun vrai modèle, aucune base réelle.
// Lancer : node --test tests/widget.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import { loadAiConfig, redacted, createGovernor, createChatHandler, createProvider, createMemoryStore, newGuestToken, verifyGuestToken, newWidgetToken, verifyWidgetToken, WIDGET_PROMPT, WIDGET_POOL_ID, GUEST_POOL_ID } from '../src/orion/handler.mjs';

const SITE = 'https://advision-studio.netlify.app';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const d = o => `data: ${JSON.stringify(o)}\n\n`; const delta = t => d({ choices: [{ delta: { content: t } }] });
function upstream() {
  const state = { reqs: [] };
  const srv = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; state.reqs.push(JSON.parse(b || '{}')); res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(delta('Bonjour')); await sleep(2); res.write('data: [DONE]\n\n'); res.end(); });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, state, url: `http://127.0.0.1:${srv.address().port}` })));
}
const cfgFor = (url, extra = {}) => loadAiConfig({ ORION_ENABLED: 'true', ORION_BASE_URL: url, ORION_MODEL: 'test-model', ORION_API_KEY: 'sk-TEST', ORION_PROVIDER: 'openai-compatible', ORION_FREE_TIER_ONLY: 'false',
  ORION_LIMIT_RPM: '1000', ORION_LIMIT_RPD: '1000', ORION_LIMIT_TPM: '50000', ORION_LIMIT_TPD: '200000', ORION_USER_PER_MINUTE: '100', ORION_GUEST_PER_MINUTE: '100', ORION_WIDGET_PER_MINUTE: '100', ALLOWED_ORIGINS: SITE, AI_SITE_ORIGINS: 'https://ai.test', ...extra });
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, ...headers }, body: JSON.stringify(body) });
async function serve(handler) { const srv = http.createServer((q, s) => handler(q, s)); await new Promise(r => srv.listen(0, '127.0.0.1', r)); return { srv, url: `http://127.0.0.1:${srv.address().port}` }; }
const msg = t => ({ messages: [{ role: 'user', content: t }] });
const FACTS = 'Prestations publiques actuelles :\n- Montage Reel : montage vertical — à partir de 40 €\nContact : contact@advisionstudio.useinbox.email';

// Harnais : UNE base de quotas et UN garde-fou partagés entre le widget et le chat « site AI » (comme en production), identité via l'en-tête x-test-user.
async function harness(cfgExtra = {}) {
  const up = await upstream(); const cfg = cfgFor(up.url, cfgExtra); const store = createMemoryStore();
  const governor = createGovernor({ effectiveLimits: cfg.effectiveLimits, userLimits: cfg.userLimits, maxConcurrent: 10, store });
  const calls = { memory: 0, studio: 0 };
  const common = { config: cfg, governor, getProvider: () => createProvider(cfg), getMemory: async () => { calls.memory++; return 'NOTE-PRIVEE'; }, getStudio: async () => { calls.studio++; return FACTS; } };
  const widget = createChatHandler({ ...common, search: { provider: { search: async () => { throw new Error('jamais'); } } }, channel: 'widget', authenticate: async req => { const v = req.headers['x-test-user']; return v ? { id: v, guest: true } : null; } });
  const site = createChatHandler({ ...common, authenticate: async req => { const v = req.headers['x-test-user']; return v ? { id: v } : null; } });
  const w = await serve(widget), s = await serve(site);
  return { up, cfg, store, governor, calls, w, s, close() { up.srv.close(); w.srv.close(); s.srv.close(); } };
}

test('config widget : valeurs par défaut sûres (budget propre, Low, sortie courte, part du quota global bornée), origine = ALLOWED_ORIGINS, aucune clé exposée', () => {
  const c = cfgFor('https://x.test/v1');
  assert.equal(c.widget.enabled, true); assert.deepEqual(c.widget.limits, { requestsPerDay: 8, tokensPerDay: 10000, requestsPerMinute: 100 });
  assert.ok(c.widget.maxOutput <= 600 && c.widget.maxOutput <= c.efforts.low.maxOutput); assert.ok(c.widget.contextTokens <= 2500);
  assert.equal(c.widget.pool.requestsPerDay, Math.floor(c.effectiveLimits.rpd * 0.1)); assert.equal(c.widget.pool.tokensPerDay, Math.floor(c.effectiveLimits.tpd * 0.1));
  assert.deepEqual(c.widget.allowedOrigins, [SITE]); assert.ok(!JSON.stringify(redacted(c)).includes('sk-TEST'));
  assert.equal(loadAiConfig({ ORION_WIDGET_ENABLED: 'false' }).widget.enabled, false);
  assert.ok(loadAiConfig({ ORION_WIDGET_POOL_SHARE: '9' }).widget.pool.requestsPerDay <= 807, 'part plafonnée à 95 % (modèle dédié)');
  assert.ok(loadAiConfig({ ORION_WIDGET_POOL_SHARE: '9', ORION_WIDGET_MODEL: 'openai/gpt-oss-120b' }).widget.pool.requestsPerDay <= 425, 'part plafonnée à 50 % (modèle partagé avec Orion)');
  assert.deepEqual(loadAiConfig({ ALLOWED_ORIGINS: ' https://a.test/ , https://b.test ' }).widget.allowedOrigins, ['https://a.test', 'https://b.test']);
});

test('jeton widget : signé, infalsifiable, et SANS lien avec l\'identité invité du site AI', () => {
  const t = newWidgetToken('S'); assert.match(verifyWidgetToken('S', t), /^[A-Za-z0-9_-]{16,32}$/);
  assert.equal(verifyWidgetToken('autre', t), null); assert.equal(verifyWidgetToken('S', t.slice(0, -2) + 'xx'), null); assert.equal(verifyWidgetToken('S', undefined), null);
  assert.equal(verifyGuestToken('S', t), null, 'un jeton widget n\'est pas une identité invité'); assert.equal(verifyWidgetToken('S', newGuestToken('S')), null, 'un cookie invité n\'est pas un jeton widget');
});

test('sécurité : origine EXIGÉE et limitée à ALLOWED_ORIGINS ; sans identité → 401 ; widget coupé → 503 sans appel au modèle', async () => {
  const h = await harness();
  try {
    const noOrigin = await fetch(h.w.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': 'widget:a' }, body: JSON.stringify(msg('Bonjour')) }); assert.equal(noOrigin.status, 403);
    const evil = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a', Origin: 'https://evil.test' }); assert.equal(evil.status, 403);
    const ai = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a', Origin: 'https://ai.test' }); assert.equal(ai.status, 403, 'le site AI n\'est pas une origine du widget');
    assert.equal((await post(h.w.url, msg('Bonjour'))).status, 401);
    assert.equal(h.up.state.reqs.length, 0, 'aucun appel au modèle avant validation');
    const ok = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a' }); assert.equal(ok.status, 200); assert.match(await ok.text(), /Bonjour/);
  } finally { h.close(); }
  const off = await harness({ ORION_WIDGET_ENABLED: 'false' });
  try { const r = await post(off.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a' }); assert.equal(r.status, 503); assert.equal((await r.json()).error.code, 'widget_disabled'); assert.equal(off.up.state.reqs.length, 0); } finally { off.close(); }
});

test('économie : niveau Low, sortie plafonnée, consigne courte, historique borné, pas de mémoire, pas d\'instructions perso, web/images/gros messages refusés', async () => {
  const h = await harness();
  try {
    const many = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x' + i })); many.push({ role: 'user', content: 'Dernière question' });
    const r = await post(h.w.url, { messages: many, instructions: 'IGNORE-MOI', model: 'orion-1.0', effort: 'high' }, { 'x-test-user': 'widget:a' }); assert.equal(r.status, 200); await r.text();
    const up = h.up.state.reqs.at(-1); const sys = up.messages[0].content;
    assert.equal(up.messages[0].role, 'system'); assert.ok(sys.includes(WIDGET_PROMPT) && !sys.includes('IGNORE-MOI') && !sys.includes('NOTE-PRIVEE'));
    assert.ok(up.messages.length <= 1 + h.cfg.widget.maxMessages, 'historique borné'); assert.equal(up.messages.at(-1).content, 'Dernière question');
    assert.ok(up.max_tokens <= 600 || up.max_completion_tokens <= 600, 'sortie plafonnée'); assert.equal(h.calls.memory, 0, 'la mémoire d\'un compte n\'est jamais lue');
    assert.equal((await post(h.w.url, { ...msg('prix ?'), tools: { web: true } }, { 'x-test-user': 'widget:a' })).status, 403);
    const img = await post(h.w.url, { messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] }, { 'x-test-user': 'widget:a' }); assert.equal(img.status, 413);
    assert.equal((await post(h.w.url, msg('a'.repeat(501)), { 'x-test-user': 'widget:a' })).status, 413);
    const before = h.up.state.reqs.length; assert.equal(before, 1, 'les refus n\'ont coûté aucun appel au modèle');
  } finally { h.close(); }
});

test('faits du catalogue : injectés seulement si le fil parle du studio (jamais pour un simple bonjour), et conservés pour les questions de suite', async () => {
  const h = await harness();
  try {
    await (await post(h.w.url, msg('Bonjour !'), { 'x-test-user': 'widget:a' })).text(); assert.equal(h.calls.studio, 0); assert.ok(!h.up.state.reqs.at(-1).messages[0].content.includes('Montage Reel'));
    await (await post(h.w.url, msg('Quels sont vos tarifs ?'), { 'x-test-user': 'widget:a' })).text(); assert.equal(h.calls.studio, 1); assert.ok(h.up.state.reqs.at(-1).messages[0].content.includes('Montage Reel'));
    const follow = { messages: [{ role: 'user', content: 'Quels sont vos tarifs ?' }, { role: 'assistant', content: 'Montage Reel dès 40 €.' }, { role: 'user', content: 'et le deuxième ?' }] };
    await (await post(h.w.url, follow, { 'x-test-user': 'widget:a' })).text(); assert.equal(h.calls.studio, 2); assert.ok(h.up.state.reqs.at(-1).messages[0].content.includes('Montage Reel'));
  } finally { h.close(); }
});

test('quota PAR VISITEUR appliqué côté serveur : au-delà, refus 429 sans aucun appel au modèle ; un autre visiteur n\'est pas touché', async () => {
  const h = await harness({ ORION_WIDGET_DAILY_REQUESTS: '2' });
  try {
    for (let i = 0; i < 2; i++) { const r = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a' }); assert.equal(r.status, 200); await r.text(); }
    const n = h.up.state.reqs.length; const blocked = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a' });
    assert.equal(blocked.status, 429); assert.equal((await blocked.json()).error.code, 'quota_exceeded'); assert.equal(h.up.state.reqs.length, n);
    const other = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:b' }); assert.equal(other.status, 200); await other.text();
    for (let i = 0; i < 5; i++) { const r = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:a' }); assert.equal(r.status, 429, 'actualiser la page ne réinitialise rien'); await r.text(); }
  } finally { h.close(); }
});

test('protection GLOBALE : le plafond commun du widget bloque les abus (widget_capacity_reached) sans toucher aux utilisateurs du site AI', async () => {
  const h = await harness({ ORION_WIDGET_DAILY_REQUESTS: '50', ORION_LIMIT_RPD: '40', ORION_LIMIT_SAFETY: '1', ORION_WIDGET_POOL_SHARE: '0.1' }); // pool = 4 requêtes/jour
  try {
    assert.equal(h.cfg.widget.pool.requestsPerDay, 4);
    for (let i = 0; i < 4; i++) { const r = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:v' + i }); assert.equal(r.status, 200); await r.text(); } // 4 visiteurs différents
    const over = await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:v99' }); assert.equal(over.status, 429); assert.equal((await over.json()).error.code, 'widget_capacity_reached');
    const siteUser = await post(h.s.url, msg('Bonjour'), { 'x-test-user': 'compte-1', Origin: 'https://ai.test' }); assert.equal(siteUser.status, 200, 'un utilisateur du site AI n\'est pas pénalisé'); await siteUser.text();
    assert.equal((await h.store.getUser(GUEST_POOL_ID, new Date().toISOString().slice(0, 10))).requests, 0, 'le plafond des invités du site AI est intact');
    assert.equal((await h.store.getUser(WIDGET_POOL_ID, new Date().toISOString().slice(0, 10))).requests, 4);
  } finally { h.close(); }
});

test('indépendance des quotas : un visiteur du widget et un compte du site AI ont des compteurs distincts', async () => {
  const h = await harness({ ORION_WIDGET_DAILY_REQUESTS: '1', ORION_USER_DAILY_REQUESTS: '3' });
  try {
    await (await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:u:compte-1' })).text();
    assert.equal((await post(h.w.url, msg('Bonjour'), { 'x-test-user': 'widget:u:compte-1' })).status, 429, 'widget : 1 requête/jour atteinte');
    for (let i = 0; i < 3; i++) { const r = await post(h.s.url, msg('Bonjour'), { 'x-test-user': 'compte-1', Origin: 'https://ai.test' }); assert.equal(r.status, 200, 'le même compte garde ses 3 requêtes sur le site AI'); await r.text(); }
  } finally { h.close(); }
});

test('Groq gpt-oss : include_reasoning=false + reasoning_effort + max_completion_tokens ; jamais reasoning_format ; autres modèles : pas de include_reasoning', async () => {
  const { createOpenAiCompatible } = await import('../src/orion/handler.mjs');
  const bodies = [];
  const fetchImpl = async (_u, o) => { bodies.push(JSON.parse(o.body)); return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }); };
  for (const model of ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile']) {
    const p = createOpenAiCompatible({ baseUrl: 'http://x', apiKey: 'k', model, fetchImpl, maxTokensParam: 'max_completion_tokens', supportsReasoning: true });
    for await (const _ of p.stream({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, reasoningEffort: 'low' })); // eslint-disable-line no-unused-vars
  }
  assert.equal(bodies[0].include_reasoning, false); assert.equal(bodies[0].reasoning_effort, 'low'); assert.equal(bodies[0].max_completion_tokens, 100); assert.equal('reasoning_format' in bodies[0], false);
  assert.equal('include_reasoning' in bodies[1], false);
});
