import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createWidgetClient, errorText, isFinalError, linkify, parseSession, plain, WidgetError, TEXT, HISTORY_SENT, VISITOR_KEY } from "./orionWidgetCore.ts";

const rd = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const sse = (parts: string[]) => new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); for (const p of parts) c.enqueue(e.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)); c.enqueue(e.encode("data: [DONE]\n\n")); c.close(); } }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
const SESSION = { enabled: true, token: "A".repeat(24) + ".sig" + "x".repeat(20), limits: { requestsPerDay: 8, tokensPerDay: 8000, requestsPerMinute: 3, maxMessageChars: 500, maxOutputTokens: 350 }, requests: { used: 2, limit: 8 } };

test("session : jeton mémorisé puis renvoyé, jeton de compte (Bearer) réutilisé, usage lu", async () => {
  const st = mem(); const calls: { url: string; h: Record<string, string> }[] = [];
  const c = createWidgetClient({ apiUrl: "https://bot.test/", storage: st, accountToken: () => "ACC", fetchFn: (async (u: string, i: RequestInit) => { calls.push({ url: u, h: i.headers as Record<string, string> }); return json(200, SESSION); }) as typeof fetch });
  const s = await c.session(); assert.equal(s.enabled, true); assert.equal(s.used, 2); assert.equal(s.limit, 8); assert.equal(s.limits.maxMessageChars, 500);
  assert.equal(calls[0].url, "https://bot.test/api/widget/session"); assert.equal(calls[0].h["Authorization"], "Bearer ACC"); assert.equal(calls[0].h["X-Widget-Token"], undefined, "premier appel : pas de jeton");
  assert.equal(st.m.get(VISITOR_KEY), SESSION.token); await c.session(); assert.equal(calls[1].h["X-Widget-Token"], SESSION.token);
});
test("session : jeton absurde ignoré ; sans stockage (navigation privée) : aucune erreur ; sans compte : pas d'en-tête Authorization", async () => {
  const st = mem(); const hs: Record<string, string>[] = [];
  const f = (async (_u: string, i: RequestInit) => { hs.push(i.headers as Record<string, string>); return json(200, { ...SESSION, token: "x" }); }) as typeof fetch;
  await createWidgetClient({ apiUrl: "https://b", storage: st, fetchFn: f }).session(); assert.equal(st.m.size, 0); assert.equal(hs[0]["Authorization"], undefined);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal((await createWidgetClient({ apiUrl: "https://b", storage: broken, fetchFn: (async () => json(200, SESSION)) as typeof fetch }).session()).enabled, true);
});
test("session : le serveur gratuit qui se réveille (503/réseau) est attendu, 3 essais ; échec final = erreur réseau claire", async () => {
  let n = 0; const waits: number[] = [];
  const c = createWidgetClient({ apiUrl: "https://b", sleep: async (ms) => void waits.push(ms), fetchFn: (async () => { n++; if (n < 3) throw new TypeError("fetch failed"); return json(200, SESSION); }) as typeof fetch });
  assert.equal((await c.session()).enabled, true); assert.equal(n, 3); assert.deepEqual(waits, [4000, 8000]);
  const dead = createWidgetClient({ apiUrl: "https://b", sleep: async () => {}, fetchFn: (async () => { throw new TypeError("x"); }) as typeof fetch });
  await assert.rejects(() => dead.session(), (e: WidgetError) => e.code === "network");
});
test("session : désactivée côté serveur → enabled:false ; JSON invalide → valeurs sûres", async () => {
  const c = createWidgetClient({ apiUrl: "https://b", fetchFn: (async () => json(200, { enabled: false })) as typeof fetch }); assert.equal((await c.session()).enabled, false);
  assert.equal(parseSession(null).enabled, false); assert.equal(parseSession({ enabled: true, limits: { maxMessageChars: -5 }, requests: { used: "x" } }).limits.maxMessageChars, 500);
});
test("chat : corps minimal (Low, flux, aucun outil), 8 derniers messages, flux SSE assemblé, jeton envoyé", async () => {
  const st = mem(); st.setItem(VISITOR_KEY, "TOK"); let sent: any = null; let hd: any = null;
  const c = createWidgetClient({ apiUrl: "https://b", storage: st, fetchFn: (async (_u: string, i: RequestInit) => { sent = JSON.parse(String(i.body)); hd = i.headers; return sse(["Bon", "jour ", "!"]); }) as typeof fetch });
  const hist = Array.from({ length: 20 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: "m" + i }));
  const deltas: string[] = []; const out = await c.chat(hist, (d) => deltas.push(d));
  assert.equal(out, "Bonjour !"); assert.deepEqual(deltas, ["Bon", "jour ", "!"]);
  assert.equal(sent.effort, "low"); assert.equal(sent.model, "orion-1.0"); assert.equal(sent.stream, true); assert.equal(sent.tools, undefined); assert.equal(sent.instructions, undefined);
  assert.equal(sent.messages.length, HISTORY_SENT); assert.equal(sent.messages.at(-1).content, "m19"); assert.equal(hd["X-Widget-Token"], "TOK");
});
test("chat : erreurs serveur → codes exploitables ; aucun détail technique n'est affiché", async () => {
  const mk = (st: number, code: string, h: Record<string, string> = {}) => createWidgetClient({ apiUrl: "https://b", fetchFn: (async () => json(st, { error: { code, message: "SECRET-INTERNE" } }, h)) as typeof fetch });
  for (const [st, code] of [[429, "quota_exceeded"], [429, "widget_capacity_reached"], [403, "forbidden_origin"], [413, "request_too_large"], [503, "widget_disabled"], [502, "ai_unavailable"]] as const) {
    const e = await mk(st, code).chat([{ role: "user", content: "a" }], () => {}).catch((x) => x); assert.ok(e instanceof WidgetError); assert.equal(e.code, code);
    for (const l of ["fr", "en"] as const) { const t = errorText(e, l); assert.ok(t.length > 10 && !t.includes("SECRET")); }
  }
  assert.equal(isFinalError(new WidgetError("quota_exceeded")), true); assert.equal(isFinalError(new WidgetError("ai_busy", 429)), false);
  const net = await createWidgetClient({ apiUrl: "https://b", fetchFn: (async () => { throw new TypeError("x"); }) as typeof fetch }).chat([{ role: "user", content: "a" }], () => {}).catch((x) => x); assert.equal(net.code, "network");
  const inStream = createWidgetClient({ apiUrl: "https://b", fetchFn: (async () => new Response("data: " + JSON.stringify({ error: { code: "ai_busy" } }) + "\n\n")) as typeof fetch });
  assert.equal((await inStream.chat([{ role: "user", content: "a" }], () => {}).catch((x) => x)).code, "ai_busy");
});
test("textes : FR et EN complets (mêmes clés, aucune valeur vide) ; plain() et linkify() ne produisent jamais de HTML", () => {
  assert.deepEqual(Object.keys(TEXT.fr).sort(), Object.keys(TEXT.en).sort()); for (const l of ["fr", "en"] as const) for (const v of Object.values(TEXT[l])) assert.ok(v.length > 1);
  assert.equal(plain("**gras** et __ital__ `code`\n# Titre\n- item"), "gras et ital code\nTitre\n• item");
  assert.deepEqual(linkify("voir https://a.test/x, puis javascript:alert(1) et http://b.test."), [{ t: "voir " }, { t: "https://a.test/x", href: "https://a.test/x" }, { t: ", puis javascript:alert(1) et " }, { t: "http://b.test", href: "http://b.test" }, { t: "." }]);
});
test("intégration : le panneau est chargé À LA DEMANDE (import dynamique), rien n'est appelé au chargement de la page, le widget est monté une seule fois, hors admin", () => {
  const w = rd("../components/OrionWidget.tsx"); const app = rd("../App.tsx");
  assert.match(w, /await import\("@\/lib\/orionWidget"\)/); assert.doesNotMatch(w, /^import (?!type)[^;]*from "@\/lib\/orionWidget";/m, "aucun import statique du panneau (seul `import type` est permis : effacé à la compilation)");
  assert.doesNotMatch(w, /fetch\(/, "aucun fetch dans la coque"); assert.match(w, /route === "admin"/); assert.match(w, /if \(!API_URL/);
  assert.equal((app.match(/<OrionWidget \/>/g) ?? []).length, 1); assert.match(app, /import OrionWidget from "@\/components\/OrionWidget"/);
});
test("sécurité : aucune clé/secret dans le code du widget, pas d'innerHTML sur du contenu externe, pas de cookie, pas d'eval", () => {
  const files = ["./orionWidgetCore.ts", "./orionWidget.ts", "../components/OrionWidget.tsx"].map(rd).join("\n");
  assert.doesNotMatch(files, /gsk_|tvly-|sk-[A-Za-z0-9]{16}|GROQ|TAVILY|api[_-]?key|document\.cookie|\beval\(|new Function/i);
  const ui = rd("./orionWidget.ts"); const inner = ui.match(/innerHTML\s*=\s*[^;]+/g) ?? []; assert.ok(inner.length > 0 && inner.every((x) => /\b(MARK|X|NEW|UP|STOP)\b/.test(x)), "innerHTML seulement pour des icônes SVG constantes : " + inner.join(" | "));
});
test("compatibilité : aucun fichier existant du site n'est touché hormis App.tsx, StorageNotice.tsx, textes légaux ; les routes et la variable VITE_API_URL sont réutilisées", () => {
  assert.doesNotMatch(rd("../components/OrionWidget.tsx"), /VITE_|import\.meta/); assert.match(rd("../components/OrionWidget.tsx"), /import \{ API_URL \} from "@\/lib\/api"/);
  const styles = readdirSync(new URL("../styles/", import.meta.url)); assert.ok(styles.includes("orion-widget.css")); const css = rd("../styles/orion-widget.css");
  assert.ok(css.split("\n").filter((l) => /^[.#a-z@]/.test(l) && !l.startsWith("@") && !l.startsWith("/*")).every((l) => /^(\.ow-|html\[data-storage-notice\])/.test(l)), "toutes les règles sont préfixées .ow-");
});
