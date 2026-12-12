// Routage des modèles : site classique (widget) → openai/gpt-oss-20b ; AdVision Studio AI (Orion) → openai/gpt-oss-120b. Quotas et blocages 429 INDÉPENDANTS.
// L'amont est un FAUX serveur (aucun appel Groq réel). Lancer : node --test tests/routing.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import { loadAiConfig, createGovernor, createChatHandler, createProvider, createMemoryStore } from '../src/orion/handler.mjs';
const SITE = 'https://advision-studio.netlify.app', AI = 'https://ai.test';
const sse = t => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\ndata: [DONE]\n\n`;
async function fake() { // enregistre le modèle demandé ; renvoie 429 pour un modèle « bloqué »
  const st = { reqs: [], block: new Set() };
  const srv = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; const j = JSON.parse(b); st.reqs.push(j);
    if (st.block.has(j.model)) { res.writeHead(429, { 'retry-after': '30' }); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-ratelimit-remaining-tokens': '5000', 'x-ratelimit-remaining-requests': '900', 'x-ratelimit-reset-tokens': '2s' }); res.end(sse('Bonjour')); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); st.url = `http://127.0.0.1:${srv.address().port}`; st.srv = srv; return st;
}
const env = (url, x = {}) => ({ ORION_ENABLED: 'true', ORION_API_KEY: 'k', ORION_PROVIDER: 'groq', ORION_BASE_URL: url, ALLOWED_ORIGINS: SITE, AI_SITE_ORIGINS: AI, ORION_USER_PER_MINUTE: '100', ORION_WIDGET_PER_MINUTE: '100', ...x });
async function serve(h) { const s = http.createServer(h); await new Promise(r => s.listen(0, '127.0.0.1', r)); return { s, url: `http://127.0.0.1:${s.address().port}` }; }
// Même câblage que src/orion/service.ts : 2 garde-fous, 2 fournisseurs, « global » du widget stocké sous model:widget.
async function wire(up, x = {}) {
  const config = loadAiConfig(env(up.url, x)); const store = createMemoryStore(); const wc = config.widget; const G = 'model:widget';
  const governor = createGovernor({ effectiveLimits: config.effectiveLimits, userLimits: config.userLimits, maxConcurrent: 5, store });
  const wStore = { ...store, getGlobal: d => store.getUser(G, d), addGlobal: (d, r, t) => store.addUser(G, d, r, t) };
  const wGov = wc.separate ? createGovernor({ effectiveLimits: wc.effectiveLimits, userLimits: config.userLimits, maxConcurrent: 5, store: wStore }) : governor;
  const wCfg = wc.separate ? { ...config, model: wc.model, effectiveLimits: wc.effectiveLimits } : config;
  const site = createChatHandler({ config, getProvider: () => createProvider(config), governor, search: null, authenticate: async () => ({ id: 'u1' }), getStudio: async () => '' });
  const widget = createChatHandler({ config: wCfg, getProvider: () => createProvider(wCfg), governor: wGov, search: null, channel: 'widget', authenticate: async req => ({ id: 'widget:' + (req.headers['x-v'] || 'a'), guest: true }), getStudio: async () => '' });
  return { config, store, governor, wGov, S: await serve(site), W: await serve(widget) };
}
const post = (u, o, h = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, ...h }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Salut' }], model: 'orion-1.0', effort: 'low', ...o }) });

test('configuration : Orion = gpt-oss-120b, widget = gpt-oss-20b, limites effectives calculées séparément', () => {
  const c = loadAiConfig(env('https://api.groq.com/openai/v1'));
  assert.equal(c.model, 'openai/gpt-oss-120b'); assert.equal(c.widget.model, 'openai/gpt-oss-20b'); assert.equal(c.widget.separate, true);
  assert.deepEqual(c.effectiveLimits, { rpm: 25, rpd: 850, tpm: 6800, tpd: 170000 }); assert.deepEqual(c.widget.effectiveLimits, { rpm: 25, rpd: 850, tpm: 6800, tpd: 170000 });
  assert.deepEqual([c.userLimits.requestsPerDay, c.userLimits.tokensPerDay], [15, 20000], 'quotas d\'Orion inchangés');
  assert.deepEqual([c.guest.limits.requestsPerDay, c.guest.pool.requestsPerDay], [5, 170], 'invités du site IA inchangés');
  const o = loadAiConfig(env('https://api.groq.com/openai/v1', { ORION_WIDGET_MODEL: 'openai/gpt-oss-120b' })); assert.equal(o.widget.separate, false, 'même modèle = comportement précédent (budget partagé)');
  const m = loadAiConfig(env('https://api.groq.com/openai/v1', { ORION_MODEL: 'autre/modele', ORION_WIDGET_MODEL: 'openai/gpt-oss-20b' })); assert.equal(m.model, 'autre/modele'); assert.equal(m.widget.model, 'openai/gpt-oss-20b');
});
test('chaque canal appelle SON modèle, avec les paramètres gpt-oss (reasoning_effort, include_reasoning=false, max_completion_tokens)', async () => {
  const up = await fake(), t = await wire(up);
  try {
    assert.equal((await post(t.W.url + '/', {})).status, 200); assert.equal((await post(t.S.url + '/', {}, { Origin: AI })).status, 200);
    const [w, s] = up.reqs;
    assert.equal(w.model, 'openai/gpt-oss-20b'); assert.equal(s.model, 'openai/gpt-oss-120b');
    for (const b of [w, s]) { assert.equal(b.include_reasoning, false); assert.ok(b.reasoning_effort); assert.ok(b.max_completion_tokens > 0); assert.equal('reasoning_format' in b, false); assert.equal(b.stream, true); }
    assert.equal(w.reasoning_effort, 'low'); assert.ok(w.max_completion_tokens <= 600, 'réponse du widget bornée');
  } finally { up.srv.close(); t.S.s.close(); t.W.s.close(); }
});
test('quotas INDÉPENDANTS : le widget ne consomme pas le global de gpt-oss-120b ; un 429 sur le 20b ne bloque pas Orion (et inversement)', async () => {
  const up = await fake(), t = await wire(up); const day = new Date().toISOString().slice(0, 10);
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(t.W.url + '/', {}, { 'x-v': 'v' + i })).status, 200);
    assert.equal((await t.store.getGlobal(day)).requests, 0, 'compteur global du 120b intact');
    assert.equal((await t.store.getUser('model:widget', day)).requests, 3, 'compteur du 20b séparé');
    up.block.add('openai/gpt-oss-20b');
    const r = await post(t.W.url + '/', {}, { 'x-v': 'z' }); assert.equal(r.status, 429);
    assert.equal((await post(t.W.url + '/', {}, { 'x-v': 'y' })).status, 429, 'le widget est mis en pause (retry-after)');
    assert.equal((await post(t.S.url + '/', {}, { Origin: AI })).status, 200, 'Orion (120b) continue de répondre');
    up.block.delete('openai/gpt-oss-20b'); up.block.add('openai/gpt-oss-120b');
    assert.equal((await post(t.S.url + '/', {}, { Origin: AI })).status, 429, 'Orion bloqué'); 
    assert.equal(t.wGov.blockFor !== undefined && (await t.wGov.status()).blockedForSeconds > 0, true, 'blocage du widget propre à son garde-fou');
    assert.equal((await t.governor.status()).blockedForSeconds > 0, true);
  } finally { up.srv.close(); t.S.s.close(); t.W.s.close(); }
});
