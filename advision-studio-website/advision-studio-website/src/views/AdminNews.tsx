import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import LoadState from "@/components/LoadState";
import { ApiError } from "@/lib/api";
import { listNews, getNews, createNews, updateNews, newsAction, type AdminNews, type NewsInput, type NewsStatut } from "@/lib/admin";
import { cn } from "@/utils/cn";
import { ta, taServer } from "@/lib/adminI18n";

/**
 * Onglet « News » — branché sur l'API du bot par la passerelle serveur du site (le navigateur n'appelle jamais le bot pour les News).
 * Brouillon → publication → le bot diffuse sur Discord (envoi, modification, retrait) ; l'état de synchronisation est affiché ici.
 */
const btn = "rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-body text-white/80 hover:bg-white/10 transition-colors disabled:opacity-40";
const lab = "block text-xs font-medium tracking-wide text-white/75 font-body";
const CATS = ["annonce", "nouveaute", "offre", "info"] as const;
const catLabel = (c: string) => ({ annonce: ta("Annonce"), nouveaute: ta("Nouveauté"), offre: ta("Offre"), info: ta("Information") } as Record<string, string>)[c] ?? c;
const statutLabel = (s: string) => ({ brouillon: ta("Brouillon"), publie: ta("Publiée"), depublie: ta("Dépubliée"), archive: ta("Archivée") } as Record<string, string>)[s] ?? s;
const syncLabel = (s: string) => ({ disabled: ta("Synchronisation Discord désactivée"), config_incomplete: ta("Salon Discord non configuré"), pending: ta("En attente d'envoi"), retrying: ta("Nouvelle tentative en cours"), failed: ta("Échec (relance manuelle requise)"), synced: ta("Synchronisée avec Discord") } as Record<string, string>)[s] ?? s;
const EMPTY: NewsInput = { titre: "", contenu: "", categorie: "annonce", imageUrl: "", lien: "", pinned: false };
const draftOf = (n: AdminNews): NewsInput => ({ titre: n.titre, contenu: n.contenu, categorie: n.categorie, imageUrl: n.imageUrl ?? "", lien: n.lien ?? "", pinned: n.pinned });

export default function NewsTab({ onExpired }: { onExpired: () => void }) {
  const [items, setItems] = useState<AdminNews[]>([]);
  const [load, setLoad] = useState<"loading" | "ok" | "error">("loading");
  const [statut, setStatut] = useState("");
  const [form, setForm] = useState<NewsInput>(EMPTY); const [cur, setCur] = useState<AdminNews | null>(null);
  const [preview, setPreview] = useState(false); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { onExpired(); return; }
    if (e instanceof ApiError && e.status === 412) { setErr(ta("Cette News a été modifiée ailleurs : elle a été rechargée, vérifiez puis réessayez.")); return; }
    if (e instanceof ApiError && e.status === 503) { setErr(ta("Passerelle News non configurée sur Netlify (voir le rapport).")); return; }
    setErr(e instanceof ApiError && e.status ? taServer(e.message) : ta("Serveur injoignable, réessayez."));
  }, [onExpired]);

  const refresh = useCallback(() => { setLoad("loading"); listNews(statut).then((r) => { setItems(r); setLoad("ok"); }).catch((e) => { fail(e); setLoad("error"); }); }, [statut, fail]);
  useEffect(refresh, [refresh]);

  const open = (n: AdminNews | null) => { setMsg(""); setErr(""); setPreview(false); setCur(n); setForm(n ? draftOf(n) : EMPTY); };
  const dirty = useMemo(() => JSON.stringify(cur ? draftOf(cur) : EMPTY) !== JSON.stringify(form), [cur, form]);
  const set = <K extends keyof NewsInput>(k: K, v: NewsInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async (e?: FormEvent) => {
    e?.preventDefault(); setBusy(true); setMsg(""); setErr("");
    try {
      const n = cur ? await updateNews(cur.externalId, cur.version, form) : await createNews(form);
      setMsg(cur ? ta("Modifications enregistrées.") : ta("Brouillon enregistré. Rien n'est diffusé tant que vous ne publiez pas.")); setCur(n); setForm(draftOf(n)); refresh();
    } catch (x) { fail(x); if (x instanceof ApiError && x.status === 412 && cur) getNews(cur.externalId).then((n) => { setCur(n); }).catch(() => undefined); } finally { setBusy(false); }
  };
  const act = async (op: "publish" | "unpublish" | "archive" | "restore" | "retry") => {
    if (!cur) return;
    if (dirty && op !== "retry") { setErr(ta("Enregistrez d'abord vos modifications.")); return; }
    setBusy(true); setMsg(""); setErr("");
    try { await newsAction(cur.externalId, op); const n = await getNews(cur.externalId); setCur(n); setForm(draftOf(n)); setMsg(`${statutLabel(n.statut)}. ${syncLabel(n.discord.status)}.`); refresh(); } catch (x) { fail(x); } finally { setBusy(false); }
  };
  const st: NewsStatut | undefined = cur?.statut;

  return (
    <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 md:gap-6 min-h-0">
      <section className="space-y-3 min-w-0">
        <div className="flex flex-wrap gap-2">
          <select className="glass-field flex-1 min-w-32" aria-label={ta("Statut")} value={statut} onChange={(e) => setStatut(e.target.value)}>
            <option value="">{ta("Tous les statuts")}</option>
            {(["brouillon", "publie", "depublie", "archive"] as const).map((s) => <option key={s} value={s}>{statutLabel(s)}</option>)}
          </select>
          <button type="button" className={btn} onClick={() => open(null)}>{ta("Nouvelle News")}</button>
        </div>
        {load !== "ok" ? <LoadState state={load} onRetry={refresh} /> : items.length === 0 ? (
          <div className="liquid-glass rounded-2xl p-6 text-center text-sm text-white/55 font-body font-light">{ta("Aucune News.")}</div>
        ) : (
          <ul className="space-y-2">
            {items.map((n) => (
              <li key={n.externalId}>
                <button type="button" onClick={() => open(n)} aria-pressed={cur?.externalId === n.externalId} className={cn("w-full text-left liquid-glass liquid-glass--vivid rounded-2xl p-3.5", cur?.externalId === n.externalId && "ring-1 ring-white/50")}>
                  <p className="font-body font-medium text-sm text-white truncate">{n.titre}</p>
                  <p className="mt-0.5 text-xs text-white/45 font-body">{statutLabel(n.statut)} · {catLabel(n.categorie)} · {syncLabel(n.discord.status)}</p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={save} className="liquid-glass liquid-glass--vision rounded-2xl p-5 md:p-6 self-start min-w-0 space-y-3">
        <h2 className="font-heading italic text-2xl text-white leading-none">{cur ? ta("Modifier la News") : ta("Nouvelle News")}</h2>
        {preview ? (
          <article className="rounded-2xl border border-white/15 bg-black/40 p-4" aria-label={ta("Aperçu public")}>
            {/^https:\/\//.test(form.imageUrl) && <img src={form.imageUrl} alt="" className="w-full max-h-56 object-cover rounded-xl mb-3" referrerPolicy="no-referrer" />}
            <p className="text-[11px] text-white/45 font-body">{catLabel(form.categorie)}</p>
            <h3 className="font-heading italic text-2xl text-white leading-tight">{form.titre || "—"}</h3>
            <p className="mt-3 text-sm text-white/60 font-body font-light whitespace-pre-wrap">{form.contenu}</p>
          </article>
        ) : (
          <div className="grid gap-3">
            <label className={lab}>{ta("Titre *")}<input className="glass-field mt-1" value={form.titre} onChange={(e) => set("titre", e.target.value)} minLength={3} maxLength={150} required /></label>
            <label className={lab}>{ta("Contenu * (mise en forme Discord acceptée)")}<textarea className="glass-field mt-1 min-h-40" value={form.contenu} onChange={(e) => set("contenu", e.target.value)} maxLength={4000} required /></label>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className={lab}>{ta("Catégorie")}<select className="glass-field mt-1" value={form.categorie} onChange={(e) => set("categorie", e.target.value as NewsInput["categorie"])}>{CATS.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}</select></label>
              <label className={lab}>{ta("Image ou bannière (https)")}<input className="glass-field mt-1" type="url" value={form.imageUrl} onChange={(e) => set("imageUrl", e.target.value)} /></label>
              <label className={lab}>{ta("Lien (facultatif, https)")}<input className="glass-field mt-1" type="url" value={form.lien} onChange={(e) => set("lien", e.target.value)} /></label>
              <label className="inline-flex items-center gap-2 text-sm text-white/80 font-body self-end pb-2"><input type="checkbox" checked={form.pinned} onChange={(e) => set("pinned", e.target.checked)} />{ta("Épingler")}</label>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="submit" disabled={busy || !dirty} className="bg-white text-black rounded-full px-5 py-2 text-sm font-medium font-body hover:bg-white/90 disabled:opacity-50">{cur ? ta("Enregistrer") : ta("Enregistrer le brouillon")}</button>
          <button type="button" className={btn} onClick={() => setPreview((v) => !v)} aria-pressed={preview}>{preview ? ta("Retour à l'édition") : ta("Prévisualiser")}</button>
          {cur && (st === "brouillon" || st === "depublie") && <button type="button" disabled={busy} className={btn} onClick={() => void act("publish")}>{ta("Publier")}</button>}
          {cur && st === "publie" && <button type="button" disabled={busy} className={btn} onClick={() => void act("unpublish")}>{ta("Dépublier")}</button>}
          {cur && st !== "archive" && <button type="button" disabled={busy} className={btn} onClick={() => void act("archive")}>{ta("Archiver")}</button>}
          {cur && st === "archive" && <button type="button" disabled={busy} className={btn} onClick={() => void act("restore")}>{ta("Restaurer")}</button>}
        </div>
        <div aria-live="polite">{msg && <p className="text-xs text-emerald-300/90 font-body">{msg}</p>}{err && <p role="alert" className="text-xs text-red-300 font-body">{err}</p>}</div>
        {cur && (
          <div className="pt-2 border-t border-white/10 space-y-1 text-xs text-white/60 font-body">
            <h3 className={lab}>{ta("Discord")}</h3>
            <p>{syncLabel(cur.discord.status)} · {ta("tentatives")} : {cur.discord.attempts}</p>
            {cur.discord.lastError && <p className="text-red-300/90">{cur.discord.lastError}</p>}
            {cur.discord.messageUrl && <p><a className="underline" href={cur.discord.messageUrl} target="_blank" rel="noopener noreferrer">{ta("Voir le message")}</a></p>}
            {(cur.discord.status === "failed" || cur.discord.status === "pending") && cur.statut !== "brouillon" && <button type="button" className={btn} disabled={busy} onClick={() => void act("retry")}>{ta("Relancer la diffusion")}</button>}
            <p className="text-white/40">v{cur.version}{cur.publieLe ? ` · ${ta("publiée le")} ${new Date(cur.publieLe).toLocaleString()}` : ""}</p>
          </div>
        )}
      </form>
    </div>
  );
}
