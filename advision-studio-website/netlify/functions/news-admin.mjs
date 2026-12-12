// netlify/functions/news-admin.mjs — Passerelle SERVEUR entre l'administration du site et l'API actualités du bot (/api/site/v1).
// Pourquoi : l'API du bot refuse tout appel de navigateur (Origin/cookie) et exige une clé secrète ; cette clé ne doit JAMAIS atteindre le navigateur.
// Sécurité : (1) session admin vérifiée auprès du bot à CHAQUE appel ; (2) opérations en liste blanche ; (3) champs filtrés ; (4) la clé reste dans les variables Netlify.
// Variables Netlify (côté serveur, NON préfixées VITE_) : ADVISION_BOT_API_URL = https://<bot>/api/site/v1 · ADVISION_BOT_API_KEY = clé « advk_… » · SITE_URL (facultatif : sinon l'URL Netlify).
const EXT_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const IDEM = /^[A-Za-z0-9_.:-]{8,80}$/;
const FIELDS = ["titre", "contenu", "categorie", "imageUrl", "lien", "pinned"];
const ACTIONS = new Set(["publish", "unpublish", "archive", "restore", "retry"]);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const err = (status, code, message) => json(status, { error: { code, message } });

export default async (req) => {
  if (req.method !== "POST") return err(405, "method_not_allowed", "POST uniquement.");
  const API = process.env.ADVISION_BOT_API_URL, KEY = process.env.ADVISION_BOT_API_KEY;
  let base;
  try { base = new URL(API ?? ""); if (base.protocol !== "https:" || !KEY) throw new Error(); } catch { return err(503, "not_configured", "Passerelle non configurée (ADVISION_BOT_API_URL en https et ADVISION_BOT_API_KEY requis)."); }
  const root = API.replace(/\/+$/, "");

  // 1) Session admin : vérifiée auprès du bot (jamais de confiance au navigateur).
  const auth = req.headers.get("authorization") ?? "";
  if (!/^Bearer \S{10,}$/.test(auth)) return err(401, "unauthorized", "Session administrateur requise.");
  try {
    const s = await fetch(`${base.origin}/api/auth/session`, { headers: { Authorization: auth }, signal: AbortSignal.timeout(8000) });
    if (!s.ok) return err(401, "unauthorized", "Session expirée ou invalide.");
  } catch { return err(502, "bot_unreachable", "Bot injoignable."); }

  // 2) Requête : taille bornée, JSON strict.
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > 20_000) return err(413, "payload_too_large", "Requête trop volumineuse.");
  let b; try { b = await req.json(); } catch { return err(400, "invalid_json", "JSON invalide."); }
  const op = String(b?.op ?? ""), id = b?.externalId === undefined ? null : String(b.externalId);
  if (id !== null && !EXT_ID.test(id)) return err(422, "validation_failed", "externalId invalide.");
  const idem = b?.idem === undefined ? null : String(b.idem);
  if (idem !== null && !IDEM.test(idem)) return err(422, "validation_failed", "Clé d'idempotence invalide.");
  const pick = (src) => Object.fromEntries(FIELDS.filter((k) => k in (src ?? {})).map((k) => [k, src[k] === "" ? null : src[k]]));
  const siteUrl = (process.env.SITE_URL || process.env.URL || "").replace(/\/+$/, "");
  const lienSource = (x) => (/^https:\/\//.test(siteUrl) ? { lienSource: `${siteUrl}/#/news?id=${encodeURIComponent(x)}` } : {});

  // 3) Opération en liste blanche → appel du bot avec la clé.
  let path, method = "GET", body, headers = {};
  if (op === "list") {
    const q = new URLSearchParams();
    if (typeof b.statut === "string" && /^(brouillon|publie|depublie|archive)$/.test(b.statut)) q.set("statut", b.statut);
    if (typeof b.cursor === "string" && b.cursor.length < 200) q.set("cursor", b.cursor);
    q.set("limit", "50"); path = `/news?${q}`;
  } else if (op === "get" && id) path = `/news/${id}`;
  else if (op === "create" && id && idem) { method = "POST"; path = "/news"; body = { externalId: id, ...pick(b.data), ...lienSource(id), publish: false }; headers = { "Idempotency-Key": idem }; }
  else if (op === "update" && id && idem && Number.isInteger(b.version)) { method = "PUT"; path = `/news/${id}`; body = { ...pick(b.data), ...lienSource(id) }; headers = { "Idempotency-Key": idem, "If-Match": String(b.version) }; }
  else if (ACTIONS.has(op) && id && idem) { method = "POST"; path = `/news/${id}/${op}`; headers = { "Idempotency-Key": idem }; }
  else return err(400, "bad_request", "Opération inconnue ou paramètres manquants.");

  try {
    const r = await fetch(root + path, { method, headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    return new Response(text, { status: r.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  } catch { return err(502, "bot_unreachable", "Bot injoignable."); }
};
