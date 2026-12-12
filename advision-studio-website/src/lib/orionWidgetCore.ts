/**
 * Logique PURE du widget « AdVision Orion 1.0 » du site classique (aucun accès au DOM : testable sous Node).
 * Réutilise le backend Orion existant : GET /api/widget/session (à l'ouverture du chat seulement) puis POST /api/widget/chat (flux SSE).
 * Aucune clé ici : le navigateur n'envoie que le jeton anonyme signé du visiteur et, s'il est connecté au site, son jeton de compte (déjà utilisé par le site).
 * Tous les quotas sont appliqués par le SERVEUR ; les valeurs affichées ici ne sont que des indications.
 */
export type WLang = "en" | "fr";
export interface WMsg { role: "user" | "assistant"; content: string }
export interface WSession {
  enabled: boolean;
  limits: { requestsPerDay: number; tokensPerDay: number; requestsPerMinute: number; maxMessageChars: number; maxOutputTokens: number };
  used: number;       // requêtes déjà consommées aujourd'hui
  limit: number;      // requêtes autorisées par jour
}
export const DEFAULT_MAX_CHARS = 500;
export const HISTORY_SENT = 8;          // nombre maximal de messages renvoyés au serveur (économie de tokens)
export const VISITOR_KEY = "advision_orion_visitor";

export const TEXT = {
  en: {
    bubble: "Chat with AdVision Orion", title: "AdVision Orion 1.0", sub: "Studio assistant", close: "Close chat", reset: "New conversation",
    hello: "Hi, I'm AdVision Orion. Ask me about our services, prices or how to request a quote.",
    ph: "Your question…", send: "Send", stop: "Stop", log: "Conversation with AdVision Orion",
    q1: "Services & prices", q1m: "What services do you offer and how much do they cost?", q2: "Request a quote", q2m: "How do I request a quote?", q3: "Contact us",
    thinking: "Orion is typing…", connecting: "Connecting… the server may need up to a minute to wake up.",
    left: "{n} message(s) left today", limitNote: "Short answers, limited number of messages. For longer tasks, use AdVision Studio AI.",
    contact: "Contact page", discord: "Discord", retry: "Try again",
    eDisabled: "The assistant is switched off for now. You can still reach us through the contact page.",
    eQuota: "You have reached today's message limit for this assistant. Please use the contact page, or come back tomorrow.",
    eCapacity: "The assistant has reached its capacity for today. Please use the contact page, or come back tomorrow.",
    eBusy: "The assistant is busy. Please try again in a moment.", eLong: "This message is too long. Please shorten it.",
    eNet: "Could not reach the assistant. Check your connection or try again in a moment.", eOrigin: "This request was refused. Reload the page and try again.", eUnavailable: "The assistant is unavailable right now. Please try again later or use the contact page.",
  },
  fr: {
    bubble: "Discuter avec AdVision Orion", title: "AdVision Orion 1.0", sub: "Assistant du studio", close: "Fermer le chat", reset: "Nouvelle conversation",
    hello: "Bonjour, je suis AdVision Orion. Posez-moi vos questions sur nos services, nos tarifs ou la façon de demander un devis.",
    ph: "Votre question…", send: "Envoyer", stop: "Arrêter", log: "Conversation avec AdVision Orion",
    q1: "Services et tarifs", q1m: "Quels services proposez-vous et à quels tarifs ?", q2: "Demander un devis", q2m: "Comment demander un devis ?", q3: "Nous contacter",
    thinking: "Orion écrit…", connecting: "Connexion… le serveur peut mettre jusqu'à une minute à se réveiller.",
    left: "{n} message(s) restant(s) aujourd'hui", limitNote: "Réponses courtes, nombre de messages limité. Pour des tâches plus longues, utilisez AdVision Studio AI.",
    contact: "Page contact", discord: "Discord", retry: "Réessayer",
    eDisabled: "L'assistant est désactivé pour le moment. Vous pouvez nous joindre via la page contact.",
    eQuota: "Vous avez atteint la limite de messages du jour pour cet assistant. Utilisez la page contact, ou revenez demain.",
    eCapacity: "L'assistant a atteint sa capacité pour aujourd'hui. Utilisez la page contact, ou revenez demain.",
    eBusy: "L'assistant est occupé. Réessayez dans un instant.", eLong: "Ce message est trop long. Raccourcissez-le.",
    eNet: "Impossible de joindre l'assistant. Vérifiez votre connexion ou réessayez dans un instant.", eOrigin: "Cette demande a été refusée. Rechargez la page et réessayez.", eUnavailable: "L'assistant est indisponible pour le moment. Réessayez plus tard ou utilisez la page contact.",
  },
} as const;
export type WText = typeof TEXT["en"];

export class WidgetError extends Error {
  code: string; status: number; retryAfter: number;
  constructor(code: string, status = 0, retryAfter = 0) { super(code); this.code = code; this.status = status; this.retryAfter = retryAfter; }
}
/** Message affichable pour une erreur (jamais de détail technique ni de secret). */
export function errorText(e: unknown, lang: WLang): string {
  const T = TEXT[lang]; const c = e instanceof WidgetError ? e : new WidgetError("network");
  if (c.code === "widget_disabled" || c.code === "ai_disabled") return T.eDisabled;
  if (c.code === "quota_exceeded") return T.eQuota;
  if (c.code === "widget_capacity_reached" || c.code === "ai_capacity_reached") return T.eCapacity;
  if (c.code === "ai_busy" || c.status === 429) return T.eBusy;
  if (c.code === "request_too_large" || c.status === 413) return T.eLong;
  if (c.code === "forbidden_origin" || c.status === 403) return T.eOrigin;
  if (c.code === "network") return T.eNet;
  return T.eUnavailable;
}
/** Erreurs après lesquelles « Réessayer » n'a aucun sens (le visiteur est orienté vers la page contact). */
export const isFinalError = (e: unknown): boolean => e instanceof WidgetError && ["widget_disabled", "ai_disabled", "quota_exceeded", "widget_capacity_reached", "ai_capacity_reached"].includes(e.code);

export interface Storage1 { getItem(k: string): string | null; setItem(k: string, v: string): void }
export interface ClientOpts { apiUrl: string; fetchFn?: typeof fetch; storage?: Storage1 | null; accountToken?: () => string | null; sleep?: (ms: number) => Promise<void> }

const safeGet = (s: Storage1 | null | undefined, k: string): string | null => { try { return s?.getItem(k) ?? null; } catch { return null; } };
const safeSet = (s: Storage1 | null | undefined, k: string, v: string): void => { try { s?.setItem(k, v); } catch { /* stockage indisponible : le serveur compte alors par adresse IP */ } };

export function parseSession(j: unknown): WSession {
  const o = (j && typeof j === "object" ? j : {}) as Record<string, any>;
  if (o["enabled"] !== true) return { enabled: false, limits: { requestsPerDay: 0, tokensPerDay: 0, requestsPerMinute: 0, maxMessageChars: DEFAULT_MAX_CHARS, maxOutputTokens: 0 }, used: 0, limit: 0 };
  const l = (o["limits"] && typeof o["limits"] === "object" ? o["limits"] : {}) as Record<string, any>;
  const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
  return { enabled: true, limits: { requestsPerDay: n(l["requestsPerDay"], 0), tokensPerDay: n(l["tokensPerDay"], 0), requestsPerMinute: n(l["requestsPerMinute"], 0), maxMessageChars: Math.max(50, n(l["maxMessageChars"], DEFAULT_MAX_CHARS)), maxOutputTokens: n(l["maxOutputTokens"], 0) },
    used: n(o["requests"]?.used, 0), limit: n(o["requests"]?.limit, n(l["requestsPerDay"], 0)) };
}

export function createWidgetClient(o: ClientOpts) {
  const f: typeof fetch = o.fetchFn ?? ((...a) => fetch(...a)); const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = o.apiUrl.replace(/\/$/, "");
  const headers = (json: boolean): Record<string, string> => {
    const h: Record<string, string> = { Accept: json ? "text/event-stream, application/json" : "application/json" };
    if (json) h["Content-Type"] = "application/json";
    const v = safeGet(o.storage, VISITOR_KEY); if (v) h["X-Widget-Token"] = v;
    const a = o.accountToken?.(); if (a) h["Authorization"] = `Bearer ${a}`;
    return h;
  };
  return {
    /** Appelé UNIQUEMENT quand le visiteur ouvre le chat. Patiente si le serveur (hébergement gratuit) se réveille (502/503/504 ou réseau), 3 essais. */
    async session(signal?: AbortSignal): Promise<WSession> {
      for (let i = 0; i < 3; i++) {
        let r: Response | null = null;
        try { r = await f(`${base}/api/widget/session`, { headers: headers(false), signal, cache: "no-store" }); } catch (e) { if ((e as { name?: string })?.name === "AbortError") throw e; r = null; }
        const waking = r === null || r.status === 502 || r.status === 503 || r.status === 504;
        if (waking && i < 2) { await sleep(4000 * (i + 1)); continue; }
        if (!r) throw new WidgetError("network");
        const j = await r.json().catch(() => ({}));
        if (r.status === 503 && !j?.enabled) return parseSession({ enabled: false });
        if (!r.ok) throw new WidgetError(String(j?.error?.code ?? "unavailable"), r.status);
        if (typeof j?.token === "string" && j.token.length > 20 && j.token.length < 100) safeSet(o.storage, VISITOR_KEY, j.token);
        return parseSession(j);
      }
      throw new WidgetError("network");
    },
    /** Envoie la conversation (les HISTORY_SENT derniers messages seulement) et renvoie la réponse en flux. Niveau Low, aucun outil : décidés par le serveur. */
    async chat(messages: WMsg[], onDelta: (t: string) => void, signal?: AbortSignal): Promise<string> {
      const body = { messages: messages.slice(-HISTORY_SENT).map((m) => ({ role: m.role, content: m.content })), model: "orion-1.0", effort: "low", stream: true };
      let r: Response;
      try { r = await f(`${base}/api/widget/chat`, { method: "POST", headers: headers(true), body: JSON.stringify(body), signal }); }
      catch (e) { if ((e as { name?: string })?.name === "AbortError") throw e; throw new WidgetError("network"); }
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new WidgetError(String(j?.error?.code ?? "unavailable"), r.status, Number(r.headers.get("retry-after")) || 0); }
      if (!r.body) { const j = await r.json().catch(() => ({})); const t = j?.choices?.[0]?.message?.content; if (typeof t !== "string") throw new WidgetError("unavailable", 502); onDelta(t); return t; }
      const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "", out = "";
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line.startsWith("data:")) continue;
          const d = line.slice(5).trim(); if (d === "[DONE]") { try { await reader.cancel(); } catch { /* fini */ } return out; }
          let j: any = null; try { j = JSON.parse(d); } catch { /* ligne ignorée */ }
          if (j?.error) throw new WidgetError(String(j.error.code ?? "unavailable"), 502);
          const t = j?.choices?.[0]?.delta?.content; if (typeof t === "string" && t) { out += t; onDelta(t); }
        }
      }
      return out;
    },
  };
}

/** Texte brut sûr pour l'affichage : retire le balisage Markdown le plus courant (le widget n'affiche que du texte, jamais de HTML). */
export const plain = (s: string): string => s.replace(/\*\*(.+?)\*\*/gs, "$1").replace(/__(.+?)__/gs, "$1").replace(/`{1,3}([^`]*)`{1,3}/g, "$1").replace(/^#{1,6}\s+/gm, "").replace(/^\s*[-*]\s+/gm, "• ");
/** Découpe un texte en morceaux (texte / lien http(s)) pour fabriquer des liens SANS jamais injecter de HTML. */
export function linkify(s: string): { t: string; href?: string }[] {
  const out: { t: string; href?: string }[] = []; const re = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g; let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) { if (m.index > last) out.push({ t: s.slice(last, m.index) }); out.push({ t: m[0], href: m[0] }); last = m.index + m[0].length; }
  if (last < s.length) out.push({ t: s.slice(last) }); return out;
}
