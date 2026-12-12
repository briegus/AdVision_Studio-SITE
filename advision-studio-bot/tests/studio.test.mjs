// Connaissance « studio » d'Orion : détection d'intention, libellés de prix honnêtes, injection dans le prompt (src/orion/studio.mjs + handler).
// Lancer : node --test tests/studio.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import { studioIntent, priceLabel, formatStudioContext } from '../src/orion/studio.mjs';
import { loadAiConfig, createGovernor, createChatHandler, createProvider, createMemoryStore } from '../src/orion/handler.mjs';

test('intention : questions sur le studio détectées (FR/EN), questions générales ignorées', () => {
  for (const t of ['Quels sont vos services ?', 'Combien coûte un logo ?', "j'aimerais un devis", 'How much is a website?', 'What do you offer?', 'Parle-moi du studio AdVision', 'Comment commander ?']) assert.equal(studioIntent(t), true, t);
  for (const t of ['Explique la photosynthèse', 'Écris une fonction Python', 'Quelle est la capitale de la France ?', '', undefined, 'x'.repeat(5000) + ' prix']) assert.equal(studioIntent(t), false, String(t).slice(0, 30));
});

test('prix : seulement ce qui est renseigné, sinon « sur devis » (jamais de prix inventé)', () => {
  assert.equal(priceLabel({ prixMode: 'devis' }), 'sur devis'); assert.equal(priceLabel({ prixMode: 'fixe', prixMin: null }), 'sur devis'); assert.equal(priceLabel({ prixMode: 'aucun', prixMin: 50 }), 'sur devis');
  assert.match(priceLabel({ prixMode: 'fixe', prixMin: 50, devise: 'EUR' }), /50/); assert.match(priceLabel({ prixMode: 'a_partir', prixMin: 100, devise: 'EUR' }), /^à partir de .*100/);
  assert.match(priceLabel({ prixMode: 'fourchette', prixMin: 100, prixMax: 300, devise: 'EUR' }), /100.* à .*300/); assert.equal(priceLabel({ prixMode: 'fourchette', prixMin: 100, prixMax: null }), 'sur devis');
});

test('contexte : catalogue formaté, borné, avec contact ; catalogue vide déclaré tel quel', () => {
  const cat = { categories: [{ id: 'c1', nom: 'Design' }], prestations: [{ nom: 'Logo', description: 'Identité visuelle', categorieId: 'c1', prixMode: 'a_partir', prixMin: 120, devise: 'EUR', delai: '5 jours' }, { nom: 'Bot Discord', description: 'Sur mesure', categorieId: null, prixMode: 'devis' }] };
  const t = formatStudioContext(cat, { email: 'contact@advisionstudio.useinbox.email', discord: 'https://discord.gg/x' });
  assert.match(t, /Logo \[Design\].*à partir de .*120.*délai indicatif : 5 jours/); assert.match(t, /Bot Discord.*sur devis/); assert.match(t, /contact@advisionstudio\.useinbox\.email/);
  assert.match(formatStudioContext({ categories: [], prestations: [] }, { email: 'a@b.c' }), /aucune prestation/);
  const big = { categories: [], prestations: Array.from({ length: 80 }, (_, i) => ({ nom: 'P' + i, description: 'd'.repeat(300), prixMode: 'devis' })) };
  const b = formatStudioContext(big, { email: 'a@b.cd' }); assert.ok(b.length < 2200 && /autres prestations/.test(b));
});

const sleep = ms => new Promise(r => setTimeout(r, ms)); const d = o => `data: ${JSON.stringify(o)}\n\n`;
async function harness(getStudio, { guest = false } = {}) {
  const reqs = []; const up = http.createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; reqs.push(JSON.parse(b)); s.writeHead(200, { 'Content-Type': 'text/event-stream' }); s.write(d({ choices: [{ delta: { content: 'ok' } }] })); await sleep(2); s.end('data: [DONE]\n\n'); });
  await new Promise(r => up.listen(0, '127.0.0.1', r));
  const cfg = loadAiConfig({ ORION_ENABLED: 'true', ORION_BASE_URL: `http://127.0.0.1:${up.address().port}`, ORION_MODEL: 'm', ORION_API_KEY: 'k', ORION_PROVIDER: 'openai-compatible', ORION_FREE_TIER_ONLY: 'false', ORION_LIMIT_RPD: '1000', ORION_LIMIT_TPD: '200000', ORION_LIMIT_RPM: '1000', ORION_LIMIT_TPM: '50000' });
  const governor = createGovernor({ effectiveLimits: cfg.effectiveLimits, userLimits: cfg.userLimits, maxConcurrent: 2, store: createMemoryStore() });
  const h = createChatHandler({ config: cfg, governor, getProvider: () => createProvider(cfg), getStudio, authenticate: async () => (guest ? { id: 'guest:g', guest: true } : { id: 'u1' }) });
  const srv = http.createServer(h); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const ask = async text => { const r = await fetch(`http://127.0.0.1:${srv.address().port}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: text }] }) }); await r.text(); return r.status; };
  return { reqs, ask, close() { up.close(); srv.close(); } };
}
const sysOf = r => r.messages.find(m => m.role === 'system')?.content || '';

test('prompt : faits du catalogue ajoutés SEULEMENT pour une question sur le studio (compte et invité) ; une panne du catalogue ne casse pas le chat', async () => {
  let calls = 0; const t = await harness(async () => { calls++; return 'Prestations publiques actuelles :\n- Logo : x — à partir de 120 €'; });
  assert.equal(await t.ask('Quels sont vos tarifs ?'), 200); assert.ok(sysOf(t.reqs[0]).includes('AdVision Studio facts') && sysOf(t.reqs[0]).includes('Logo'));
  assert.equal(await t.ask('Explique la photosynthèse'), 200); assert.ok(!sysOf(t.reqs[1]).includes('AdVision Studio facts')); assert.equal(calls, 1, 'catalogue non lu pour une question générale');
  t.close();
  const g = await harness(async () => 'Prestations publiques actuelles :\n- Logo : x — sur devis', { guest: true });
  assert.equal(await g.ask('Combien coûte un site ?'), 200); assert.ok(sysOf(g.reqs[0]).includes('Logo'), 'les faits publics sont aussi donnés aux invités'); g.close();
  const f = await harness(async () => { throw new Error('base indisponible'); });
  assert.equal(await f.ask('Vos services ?'), 200); assert.ok(!sysOf(f.reqs[0]).includes('AdVision Studio facts')); f.close();
});
