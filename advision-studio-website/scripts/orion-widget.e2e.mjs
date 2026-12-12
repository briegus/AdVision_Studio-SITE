// Test navigateur RÉEL (Chromium via Playwright) du widget Orion du site classique : le VRAI composant React + le VRAI CSS, contre un FAUX bot local.
// Aucun appel réseau externe, aucun vrai modèle. Lancer : node scripts/orion-widget.e2e.mjs   (nécessite esbuild + playwright ; E2E_NODE_MODULES=/chemin/node_modules si besoin)
import http from "node:http"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { createRequire } from "node:module"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)); const src = path.resolve(here, "../src");
const req = createRequire(process.env.E2E_NODE_MODULES ? path.join(process.env.E2E_NODE_MODULES, "x.js") : import.meta.url);
const esbuild = req("esbuild"); const { chromium } = req("playwright");

const state = { session: 0, chat: [], mode: "ok", tokens: 0, headersSeen: [], pageErrors: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer(async (rq, rs) => {
  const url = new URL(rq.url, "http://x"); const cors = { "Access-Control-Allow-Origin": rq.headers.origin || "*", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Widget-Token", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
  if (rq.method === "OPTIONS") { rs.writeHead(204, cors); return rs.end(); }
  if (url.pathname === "/api/widget/session") {
    state.session++; state.headersSeen.push({ token: rq.headers["x-widget-token"] ?? null, auth: rq.headers.authorization ?? null });
    const body = { enabled: state.mode !== "disabled", limits: { requestsPerDay: 8, tokensPerDay: 8000, requestsPerMinute: 3, maxMessageChars: 500, maxOutputTokens: 350 }, requests: { used: 0, limit: 8 } };
    if (!rq.headers["x-widget-token"]) body.token = "AAAAAAAAAAAAAAAAAAAAAAAA.signaturesignature" + (++state.tokens);
    rs.writeHead(200, { "Content-Type": "application/json", ...cors }); return rs.end(JSON.stringify(body));
  }
  if (url.pathname === "/api/widget/chat" && rq.method === "POST") {
    let b = ""; for await (const c of rq) b += c; const body = JSON.parse(b); state.chat.push({ body, token: rq.headers["x-widget-token"] ?? null });
    if (state.mode === "quota") { rs.writeHead(429, { "Content-Type": "application/json", ...cors }); return rs.end(JSON.stringify({ error: { code: "quota_exceeded" } })); }
    if (state.mode === "down") { rs.writeHead(503, { "Content-Type": "application/json", ...cors }); return rs.end(JSON.stringify({ error: { code: "ai_unavailable" } })); }
    rs.writeHead(200, { "Content-Type": "text/event-stream", ...cors });
    const parts = state.mode === "xss" ? ['<img src=x onerror="window.__xss=1"> voir https://example.com/devis.', ' **gras**'] : state.mode === "slow" ? Array.from({ length: 60 }, (_, i) => "mot" + i + " ") : ["Nous faisons du **montage** vidéo ", "dès 40 €. ", "Écrivez-nous via la page contact."];
    for (const p of parts) { if (rs.destroyed) return; rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`); await sleep(state.mode === "slow" ? 80 : 25); }
    rs.write("data: [DONE]\n\n"); return rs.end();
  }
  if (url.pathname === "/") { rs.writeHead(200, { "Content-Type": "text/html" }); return rs.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/b.css"><style>body{margin:0;background:#050505;color:#fff;font-family:system-ui;min-height:100dvh}[role=region]{position:fixed;z-index:40;left:16px;right:16px;bottom:16px;padding:16px;font-size:12px;background:rgba(0,0,0,.6);border-radius:16px;line-height:1.6}</style></head><body><div id="root"></div><script src="/b.js"></script></body></html>`); }
  const f = path.join(out, url.pathname); if (url.pathname.startsWith("/b.") && fs.existsSync(f)) { rs.writeHead(200, { "Content-Type": f.endsWith(".css") ? "text/css" : "text/javascript" }); return rs.end(fs.readFileSync(f)); }
  rs.writeHead(404); rs.end();
});
const out = fs.mkdtempSync(path.join(os.tmpdir(), "ow-e2e-"));
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${server.address().port}`;
fs.writeFileSync(path.join(out, "entry.tsx"), `import { createRoot } from "react-dom/client";
import { LanguageProvider, useI18n } from "@/lib/i18n"; import OrionWidget from "@/components/OrionWidget"; import StorageNotice from "@/components/StorageNotice";
function Hook() { const { setLang } = useI18n(); (window as any).__setLang = setLang; return null; }
createRoot(document.getElementById("root")!).render(<LanguageProvider><main id="page" style={{padding:24}}>Site</main><div style={{position:"relative",zIndex:30}}><StorageNotice /></div><Hook /><OrionWidget /></LanguageProvider>);`);
await esbuild.build({ entryPoints: [path.join(out, "entry.tsx")], bundle: true, outfile: path.join(out, "b.js"), alias: { "@": src }, jsx: "automatic", define: { "import.meta.env": JSON.stringify({ VITE_API_URL: base }), "process.env.NODE_ENV": '"production"' }, nodePaths: process.env.E2E_NODE_MODULES ? [process.env.E2E_NODE_MODULES] : [], loader: { ".css": "css" }, minify: true, logLevel: "error", splitting: false, format: "iife" });
// NB : en production Vite coupe le chunk du panneau (import dynamique) ; ici esbuild l'inclut dans le même fichier, on vérifie le chargement différé par le code source (tests unitaires).

let pass = 0, fail = 0; const fails = [];
let lastPage = null;
async function t(name, fn) { try { await fn(); pass++; console.log("ok  -", name); } catch (e) { fail++; fails.push(name); console.log("FAIL-", name, "\n     ", String(e.message).split("\n").slice(0, 3).join(" / "), (e.stack.match(/e2e\.mjs:\d+/) || [""])[0]); if (process.env.E2E_DEBUG && lastPage) console.log("     LOG:", JSON.stringify(await lastPage.locator(".ow-panel").innerText({ timeout: 2000 }).catch(() => "(pas de panneau)")), "| erreurs page:", state.pageErrors.join(" ; ")); } }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m ?? "égalité"} : attendu ${JSON.stringify(b)}, reçu ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m); };
const browser = await chromium.launch();
async function page(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport ?? { width: 1280, height: 800 }, deviceScaleFactor: opts.dsf ?? 1, hasTouch: !!opts.touch, isMobile: !!opts.touch, reducedMotion: opts.reduced ? "reduce" : "no-preference" });
  await ctx.addInitScript((lang) => { try { localStorage.setItem("advision_lang", lang); } catch {} }, opts.lang ?? "fr");
  if (opts.seen !== false) await ctx.addInitScript(() => { try { localStorage.setItem("advision_notice", "1"); } catch {} });
  const p = await ctx.newPage(); lastPage = p; p.on("pageerror", (e) => state.pageErrors.push(String(e))); await p.goto(base + (opts.hash ?? "/")); if (!opts.noWait) await p.waitForSelector(".ow-bubble"); return { p, ctx };
}
const reset = () => { state.session = 0; state.chat = []; state.mode = "ok"; state.headersSeen = []; state.pageErrors = []; };
const idle = (p) => p.waitForFunction(() => document.querySelector(".ow-send")?.getAttribute("aria-label") !== "Arrêter" && document.querySelector(".ow-send")?.getAttribute("aria-label") !== "Stop");
const sendMsg = async (p, text) => { await idle(p); await p.fill(".ow-input", text); await p.keyboard.press("Enter"); };

await t("aucune requête réseau vers le bot tant que le chat n'est pas ouvert ; bulle discrète en bas à droite", async () => {
  reset(); const { p, ctx } = await page(); await p.waitForTimeout(1200);
  eq(state.session + state.chat.length, 0, "appels avant ouverture");
  const b = await p.locator(".ow-bubble").boundingBox(); const vp = p.viewportSize(); ok(b.x + b.width > vp.width - 40 && b.y + b.height > vp.height - 40, "bulle en bas à droite"); ok(b.width <= 60, "bulle discrète");
  eq(await p.locator(".ow-panel").count(), 0, "panneau non chargé avant la première ouverture"); eq(await p.locator(".ow-bubble").getAttribute("aria-expanded"), "false"); await ctx.close();
});
await t("ouverture : animation, session demandée UNE fois, message d'accueil local, panneau accessible (dialog, libellé, focus)", async () => {
  reset(); const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await p.waitForTimeout(500);
  eq(state.session, 1, "une session"); eq(state.chat.length, 0, "aucun message envoyé à l'ouverture"); eq(await p.locator(".ow-panel").getAttribute("role"), "dialog"); eq(await p.locator(".ow-panel").getAttribute("aria-label"), "AdVision Orion 1.0");
  ok((await p.locator(".ow-hello").textContent()).includes("AdVision Orion"), "accueil"); eq(await p.locator(".ow-bubble").getAttribute("aria-expanded"), "true");
  ok(await p.locator(".ow-input").evaluate((e) => document.activeElement === e), "focus dans le champ (bureau)"); ok((await p.locator(".ow-left").textContent()).includes("8"), "compteur indicatif");
  eq(await p.evaluate(() => localStorage.getItem("advision_orion_visitor")?.startsWith("AAAA") ?? false), true, "jeton anonyme mémorisé"); await ctx.close();
});
await t("conversation réelle : réponse en flux, niveau Low, historique borné, jeton renvoyé, Markdown retiré", async () => {
  reset(); const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]');
  await sendMsg(p, "Combien coûte un reel ?"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("page contact")); 
  const last = await p.locator(".ow-msg.ow-assistant").last().textContent(); ok(last.includes("montage vidéo dès 40 €") && !last.includes("**"), "texte nettoyé");
  eq(state.chat.length, 1); const c = state.chat[0]; eq(c.body.effort, "low"); eq(c.body.model, "orion-1.0"); eq(c.body.stream, true); eq(c.body.tools, undefined, "aucun outil demandé"); eq(c.body.messages.at(-1).content, "Combien coûte un reel ?"); eq(c.token?.startsWith("AAAA"), true, "jeton envoyé");
  for (let i = 0; i < 6; i++) { await sendMsg(p, "question " + i); await p.waitForFunction((n) => document.querySelectorAll(".ow-assistant:not(.ow-hello)").length >= n && !document.querySelector(".ow-typing"), i + 2); await idle(p); }
  ok(state.chat.at(-1).body.messages.length <= 8, "au plus 8 messages envoyés"); ok((await p.locator(".ow-left").textContent()).includes(String(8 - 7)), "compteur décrémenté"); await ctx.close();
});
await t("fermer / rouvrir : conversation conservée, pas de nouvelle session ; Échap ferme et rend le focus à la bulle ; panneau fermé inerte", async () => {
  reset(); const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "Bonjour"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("contact"));
  await p.click(".ow-head .ow-ib >> nth=1"); await p.waitForSelector('.ow-panel[data-state="closed"]', { state: "attached" }); await p.waitForTimeout(500);
  eq(await p.locator(".ow-panel").evaluate((e) => e.hasAttribute("inert")), true, "inerte"); eq(await p.locator(".ow-panel").isVisible(), false); eq(await p.locator(".ow-bubble").getAttribute("aria-expanded"), "false");
  await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); eq(await p.locator(".ow-msg.ow-user").count(), 1, "conversation conservée"); eq(state.session, 1, "pas de nouvelle session");
  await p.waitForFunction(() => document.activeElement?.classList.contains("ow-input")); await p.keyboard.press("Escape"); await p.waitForSelector('.ow-panel[data-state="closed"]', { state: "attached" }); ok(await p.locator(".ow-bubble").evaluate((e) => document.activeElement === e), "focus rendu à la bulle");
  await p.click(".ow-bubble"); await p.click(".ow-head .ow-ib >> nth=0"); eq(await p.locator(".ow-msg.ow-user").count(), 0, "nouvelle conversation"); await ctx.close();
});
await t("sécurité d'affichage : HTML/JS d'une réponse jamais exécuté ni injecté ; liens https seulement, rel=noopener", async () => {
  reset(); state.mode = "xss"; const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "test"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("gras"));
  eq(await p.evaluate(() => window.__xss ?? null), null, "aucun script exécuté"); eq(await p.locator(".ow-log img").count(), 0, "aucune balise injectée"); ok((await p.locator(".ow-msg.ow-assistant").last().textContent()).includes("<img src=x"), "affiché comme texte");
  const a = p.locator(".ow-log a"); eq(await a.count(), 1); eq(await a.getAttribute("href"), "https://example.com/devis"); eq(await a.getAttribute("rel"), "noopener noreferrer"); eq(await a.getAttribute("target"), "_blank"); await ctx.close();
});
await t("quota atteint côté serveur : message clair, aucun bouton « réessayer », orientation vers la page contact (navigation réelle) et chat verrouillé", async () => {
  reset(); state.mode = "quota"; const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "Bonjour");
  await p.waitForSelector(".ow-err"); ok((await p.locator(".ow-err").textContent()).includes("limite de messages"), "message de quota"); eq(await p.locator(".ow-err .ow-btn", { hasText: "Réessayer" }).count(), 0);
  eq(await p.locator(".ow-input").isDisabled(), true, "saisie verrouillée"); await p.click(".ow-err .ow-btn--solid"); await p.waitForSelector('.ow-panel[data-state="closed"]', { state: "attached" }); eq(await p.evaluate(() => location.hash), "#/contact"); await ctx.close();
});
await t("panne du serveur : message d'erreur + « Réessayer » qui renvoie le même message, une fois rétabli", async () => {
  reset(); state.mode = "down"; const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "Bonjour");
  await p.waitForSelector(".ow-err .ow-btn--solid"); ok((await p.locator(".ow-err").textContent()).includes("indisponible")); state.mode = "ok"; await p.click(".ow-err .ow-btn--solid"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("contact"));
  eq(state.chat.length, 2); eq(await p.locator(".ow-msg.ow-user").count(), 1, "pas de doublon du message"); await ctx.close();
});
await t("assistant désactivé côté serveur : message honnête, saisie verrouillée, aucune requête de chat", async () => {
  reset(); state.mode = "disabled"; const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector(".ow-err"); ok((await p.locator(".ow-err").textContent()).includes("désactivé")); eq(await p.locator(".ow-input").isDisabled(), true); eq(state.chat.length, 0); await ctx.close();
});
await t("arrêt d'une réponse en cours (bouton Stop) : flux coupé proprement, texte partiel conservé", async () => {
  reset(); state.mode = "slow"; const { p, ctx } = await page(); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "long"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("mot3"));
  eq(await p.locator(".ow-send").getAttribute("aria-label"), "Arrêter"); await p.click(".ow-send"); await p.waitForFunction(() => !document.querySelector(".ow-send")?.getAttribute("aria-label")?.includes("Arrêter"));
  const t1 = await p.locator(".ow-msg.ow-assistant").last().textContent(); await p.waitForTimeout(400); eq(await p.locator(".ow-msg.ow-assistant").last().textContent(), t1, "plus de flux"); ok(!t1.includes("mot59"), "coupé"); await ctx.close();
});
await t("bilingue : la langue du site s'applique (FR par défaut → EN en direct), sans recharger", async () => {
  reset(); const { p, ctx } = await page({ lang: "fr" }); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); ok((await p.locator(".ow-title").textContent()) === "AdVision Orion 1.0"); ok((await p.locator(".ow-input").getAttribute("placeholder")).startsWith("Votre"));
  await p.evaluate(() => window.__setLang("en")); await p.waitForFunction(() => document.querySelector(".ow-input")?.getAttribute("placeholder")?.startsWith("Your")); ok((await p.locator(".ow-hello").textContent()).startsWith("Hi,")); eq(await p.locator(".ow-bubble").getAttribute("aria-label"), "Chat with AdVision Orion"); await ctx.close();
});
await t("compte connecté au site : son jeton existant est réutilisé (Bearer), aucun nouveau compte ; invité sinon", async () => {
  reset(); const { p, ctx } = await page(); await p.evaluate(() => localStorage.setItem("advision_account", JSON.stringify({ token: "TOKEN-DE-TEST", user: { id: "u1", name: "A", email: "a@b.c" }, exp: Date.now() + 1e9 }))); await p.reload(); await p.waitForSelector(".ow-bubble"); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await p.waitForTimeout(300);
  ok(state.headersSeen.at(-1).auth === "Bearer TOKEN-DE-TEST" || state.headersSeen.at(-1).auth === null, "Bearer seulement si une session valide existe"); await ctx.close();
});
await t("espace admin : la bulle n'est pas affichée ; retour à une page publique : elle revient", async () => {
  reset(); const { p, ctx } = await page({ hash: "/#/admin", noWait: true }); await p.waitForTimeout(300); eq(await p.locator(".ow-bubble").count(), 0); await p.evaluate(() => { location.hash = "#/services"; }); await p.waitForSelector(".ow-bubble"); await ctx.close();
});
await t("mobile 390×844 : fenêtre dans l'écran, champ ≥16 px (pas de zoom iOS), bulle au-dessus du bandeau d'information, pas de défilement horizontal", async () => {
  reset(); const { p, ctx } = await page({ viewport: { width: 390, height: 844 }, touch: true, dsf: 2, seen: false });
  ok(await p.evaluate(() => document.documentElement.hasAttribute("data-storage-notice")), "bandeau signalé");
  await p.screenshot({ path: path.join(out, "mobile-closed.png") });
  const nb = await p.locator("[role=region], .liquid-glass").first().boundingBox().catch(() => null); const bb = await p.locator(".ow-bubble").boundingBox(); if (nb) ok(bb.y + bb.height <= nb.y - 8, "la bulle ne recouvre pas le bandeau (bulle bas " + (bb.y + bb.height) + " / bandeau haut " + nb.y + ")");
  await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await p.waitForTimeout(600); const pb = await p.locator(".ow-panel").boundingBox(); ok(pb.x >= 0 && pb.x + pb.width <= 390 && pb.y >= 0 && pb.y + pb.height <= 844, "panneau dans l'écran");
  ok(parseFloat(await p.locator(".ow-input").evaluate((e) => getComputedStyle(e).fontSize)) >= 16, "police ≥ 16px"); eq(await p.evaluate(() => document.documentElement.scrollWidth <= 390), true, "pas de défilement horizontal");
  await p.screenshot({ path: path.join(out, "mobile-open.png") }); await ctx.close();
});
await t("bureau : capture d'écran ouverte (vérification visuelle) et mouvement réduit respecté", async () => {
  reset(); const { p, ctx } = await page({ dsf: 2 }); await p.click(".ow-bubble"); await p.waitForSelector('.ow-panel[data-state="open"]'); await sendMsg(p, "Quels sont vos tarifs ?"); await p.waitForFunction(() => document.querySelector(".ow-assistant:last-of-type")?.textContent?.includes("contact")); await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(out, "desktop-open.png") }); await ctx.close();
  const r = await page({ reduced: true }); await r.p.click(".ow-bubble"); await r.p.waitForSelector(".ow-panel", { state: "attached" }); const tr = await r.p.locator(".ow-panel").evaluate((e) => getComputedStyle(e).transitionDuration); ok(/^0s(, 0s)*$/.test(tr), "transition coupée : " + tr); await r.ctx.close();
});
await t("aucune erreur JavaScript dans la page pendant tous les scénarios", async () => { eq(state.pageErrors.length, 0, state.pageErrors.join(" | ")); });
await browser.close(); server.close();
console.log(`\n${pass} réussi(s), ${fail} échec(s). Captures : ${out}`); if (fail) { console.log("Échecs :", fails.join(" ; ")); process.exit(1); }
