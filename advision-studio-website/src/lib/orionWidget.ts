/**
 * Interface (DOM natif, sans React) du widget AdVision Orion 1.0 : chargée à la PREMIÈRE ouverture du chat seulement (import dynamique depuis components/OrionWidget.tsx).
 * Aucun HTML n'est jamais injecté depuis une réponse : tout passe par textContent / createElement (pas d'innerHTML sur du contenu externe).
 */
import { TEXT, DEFAULT_MAX_CHARS, WidgetError, createWidgetClient, errorText, isFinalError, linkify, plain, type Storage1, type WLang, type WMsg, type WSession } from "./orionWidgetCore";

export interface PanelOpts {
  apiUrl: string; lang: WLang; discordUrl: string;
  accountToken: () => string | null; goContact: () => void; onClose: () => void;
  fetchFn?: typeof fetch; storage?: Storage1 | null;
}
export interface Panel { open(): void; close(): void; setLang(l: WLang): void; isOpen(): boolean; destroy(): void }

const MARK = '<svg viewBox="366 362 520 255" aria-hidden="true" focusable="false"><polygon fill="currentColor" points="512,370 590,370 703,609 645,609 540,423 432,609 373,609"/><polygon fill="currentColor" points="602,370 660,370 737,515 820,370 878,370 753,609 714,609"/></svg>';
const X = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const NEW = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const UP = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 19V6M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>';

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e;
}

export function createPanel(host: HTMLElement, o: PanelOpts): Panel {
  let lang = o.lang; let T = TEXT[lang];
  const client = createWidgetClient({ apiUrl: o.apiUrl, fetchFn: o.fetchFn, storage: o.storage ?? null, accountToken: o.accountToken });
  const msgs: WMsg[] = []; let session: WSession | null = null; let sessionP: Promise<WSession> | null = null;
  let busy = false, ctrl: AbortController | null = null, isOpen = false, destroyed = false, shownChips = true, final = false;

  const root = h("section", "ow-panel"); root.dataset["state"] = "closed"; root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "false"); root.tabIndex = -1; root.setAttribute("inert", "");
  const head = h("header", "ow-head"); const mark = h("span", "ow-mark"); mark.innerHTML = MARK;
  const tt = h("div", "ow-tt"); const title = h("div", "ow-title"); const sub = h("div", "ow-sub"); tt.append(title, sub);
  const bReset = h("button", "ow-ib"); bReset.type = "button"; bReset.innerHTML = NEW; const bClose = h("button", "ow-ib"); bClose.type = "button"; bClose.innerHTML = X;
  head.append(mark, tt, bReset, bClose);
  const status = h("p", "ow-status"); status.hidden = true;
  const log = h("div", "ow-log"); log.setAttribute("role", "log"); log.setAttribute("aria-live", "polite");
  const chips = h("div", "ow-chips");
  const form = h("form", "ow-form"); form.noValidate = true;
  const ta = h("textarea", "ow-input"); ta.rows = 1; ta.maxLength = DEFAULT_MAX_CHARS; ta.autocomplete = "off"; ta.enterKeyHint = "send";
  const bSend = h("button", "ow-send"); bSend.type = "submit"; form.append(ta, bSend);
  const note = h("p", "ow-note"); const noteTx = h("span"); const left = h("span", "ow-left"); note.append(noteTx, left);
  root.append(head, status, log, chips, form, note); host.appendChild(root);

  const maxChars = () => session?.limits.maxMessageChars ?? DEFAULT_MAX_CHARS;
  function labels() {
    T = TEXT[lang]; root.setAttribute("aria-label", T.title); title.textContent = T.title; sub.textContent = T.sub;
    bReset.setAttribute("aria-label", T.reset); bReset.title = T.reset; bClose.setAttribute("aria-label", T.close); bClose.title = T.close;
    log.setAttribute("aria-label", T.log); ta.placeholder = T.ph; ta.setAttribute("aria-label", T.ph); noteTx.textContent = T.limitNote; status.textContent = T.connecting;
    syncSend(); renderLeft(); renderChips(); const first = log.querySelector(".ow-hello"); if (first) first.textContent = T.hello;
  }
  function syncSend() { bSend.innerHTML = busy ? STOP : UP; bSend.setAttribute("aria-label", busy ? T.stop : T.send); bSend.disabled = !busy && (final || !ta.value.trim()); ta.disabled = final; }
  function renderLeft() { if (session?.enabled && session.limit > 0) { const n = Math.max(0, session.limit - session.used); left.textContent = " " + T.left.replace("{n}", String(n)); } else left.textContent = ""; }
  function scroll() { log.scrollTop = log.scrollHeight; }
  function addText(el: HTMLElement, text: string) {
    el.textContent = "";
    for (const p of linkify(plain(text))) {
      if (p.href) { const a = h("a", "", p.t); a.href = p.href; a.target = "_blank"; a.rel = "noopener noreferrer"; el.appendChild(a); } else el.appendChild(document.createTextNode(p.t));
    }
  }
  function bubble(role: "user" | "assistant", text: string): HTMLElement { const b = h("div", "ow-msg ow-" + role); if (role === "assistant") addText(b, text); else b.textContent = text; log.appendChild(b); scroll(); return b; }
  function contactRow(): HTMLElement {
    const r = h("div", "ow-actions"); const c = h("button", "ow-btn ow-btn--solid", T.contact); c.type = "button"; c.onclick = () => { o.goContact(); api.close(); };
    const d = h("a", "ow-btn", T.discord); d.href = o.discordUrl; d.target = "_blank"; d.rel = "noopener noreferrer"; r.append(c, d); return r;
  }
  function renderChips() {
    chips.textContent = ""; chips.hidden = !shownChips || final;
    const mk = (label: string, fn: () => void) => { const b = h("button", "ow-chip", label); b.type = "button"; b.onclick = fn; chips.appendChild(b); };
    mk(T.q1, () => void send(T.q1m)); mk(T.q2, () => void send(T.q2m)); mk(T.q3, () => { o.goContact(); api.close(); });
  }
  function hello() { const b = h("div", "ow-msg ow-assistant ow-hello", T.hello); log.appendChild(b); }
  function ensureSession(): Promise<WSession> {
    if (session) return Promise.resolve(session);
    if (!sessionP) {
      const t = setTimeout(() => { if (!session) status.hidden = false; }, 2500);
      sessionP = client.session().then((s) => { session = s; ta.maxLength = maxChars(); if (!s.enabled) disable(T.eDisabled); renderLeft(); return s; })
        .catch((e) => { sessionP = null; throw e; }).finally(() => { clearTimeout(t); status.hidden = true; });
    }
    return sessionP;
  }
  function disable(text: string) { final = true; shownChips = false; renderChips(); const b = h("div", "ow-msg ow-assistant ow-err", text); b.appendChild(contactRow()); log.appendChild(b); scroll(); syncSend(); }
  async function send(text: string) {
    text = text.trim(); if (!text || busy || final) return;
    if (text.length > maxChars()) text = text.slice(0, maxChars());
    busy = true; shownChips = false; renderChips(); ta.value = ""; autosize(); syncSend();
    const userNode = bubble("user", text); const am = bubble("assistant", ""); am.classList.add("ow-typing"); am.setAttribute("aria-label", T.thinking); am.textContent = "…";
    ctrl = new AbortController(); let acc = "";
    try {
      await ensureSession();
      if (final) throw new WidgetError("widget_disabled");
      acc = await client.chat([...msgs, { role: "user", content: text }], (d) => { am.classList.remove("ow-typing"); acc += d; addText(am, acc); scroll(); }, ctrl.signal);
      if (!acc.trim()) throw new WidgetError("unavailable", 502);
      addText(am, acc); am.classList.remove("ow-typing"); msgs.push({ role: "user", content: text }, { role: "assistant", content: acc });
      if (session) { session.used += 1; if (session.limit > 0 && session.used >= session.limit) { renderLeft(); disable(T.eQuota); } }
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") { am.classList.remove("ow-typing"); if (!acc) am.remove(); else { addText(am, acc); msgs.push({ role: "user", content: text }, { role: "assistant", content: acc }); } }
      else {
        am.remove(); const err = h("div", "ow-msg ow-assistant ow-err", errorText(e, lang)); err.setAttribute("role", "alert");
        if (e instanceof WidgetError && (e.code === "quota_exceeded" || e.code === "widget_capacity_reached" || e.code === "widget_disabled" || e.code === "ai_disabled")) { final = true; }
        if (isFinalError(e)) err.appendChild(contactRow());
        else { const a = h("div", "ow-actions"); const r = h("button", "ow-btn ow-btn--solid", T.retry); r.type = "button"; r.onclick = () => { err.remove(); userNode.remove(); void send(text); }; const c = h("button", "ow-btn", T.contact); c.type = "button"; c.onclick = () => { o.goContact(); api.close(); }; a.append(r, c); err.appendChild(a); }
        log.appendChild(err); scroll();
      }
    } finally { busy = false; ctrl = null; renderChips(); renderLeft(); syncSend(); if (isOpen && !final && !matchMedia("(pointer: coarse)").matches) ta.focus({ preventScroll: true }); }
  }
  function autosize() { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 110) + "px"; }
  function reset() { ctrl?.abort(); msgs.length = 0; log.textContent = ""; final = !!(session && !session.enabled); shownChips = !final; hello(); if (final) disable(T.eDisabled); else if (session && session.limit > 0 && session.used >= session.limit) disable(T.eQuota); renderChips(); syncSend(); }

  form.addEventListener("submit", (e) => { e.preventDefault(); if (busy) { ctrl?.abort(); return; } void send(ta.value); });
  ta.addEventListener("input", () => { autosize(); syncSend(); });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) void send(ta.value); } });
  root.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); api.close(); } });
  bClose.addEventListener("click", () => api.close()); bReset.addEventListener("click", () => { if (!busy) reset(); else { ctrl?.abort(); } });
  hello(); labels();

  const api: Panel = {
    open() {
      if (destroyed || isOpen) return; isOpen = true; root.removeAttribute("inert");
      requestAnimationFrame(() => { root.dataset["state"] = "open"; });
      void ensureSession().catch(() => { /* l'erreur réseau s'affichera à l'envoi : le visiteur peut réessayer */ });
      setTimeout(() => { if (isOpen) { if (matchMedia("(pointer: coarse)").matches) root.focus({ preventScroll: true }); else ta.focus({ preventScroll: true }); } }, 60);
    },
    close() { if (!isOpen) return; isOpen = false; root.dataset["state"] = "closed"; root.setAttribute("inert", ""); o.onClose(); },
    setLang(l) { if (l === lang) return; lang = l; labels(); },
    isOpen: () => isOpen,
    destroy() { destroyed = true; ctrl?.abort(); root.remove(); },
  };
  return api;
}
