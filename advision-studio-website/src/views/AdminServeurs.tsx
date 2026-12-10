import { useCallback, useEffect, useState, type FormEvent } from "react";
import LoadState from "@/components/LoadState";
import { ApiError } from "@/lib/api";
import {
  listServers, getServer, createServer, updateServer, addServerNote, checkServerInvite, listRequests, listProjets,
  type AdminServer, type ServerInput, type AdminRequest, type AProjet,
} from "@/lib/admin";
import { cn } from "@/utils/cn";
import { ta, taServer } from "@/lib/adminI18n";

/**
 * Onglet « Serveurs Discord » — suivi des serveurs créés pour les clients : fiche, liens, client/demande/projet, avancement, statuts de création et de livraison,
 * historique des modifications. Aucune suppression définitive (archivage réversible).
 */
const btn = "rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-body text-white/80 hover:bg-white/10 transition-colors disabled:opacity-40";
const lab = "block text-xs font-medium tracking-wide text-white/75 font-body";
const BUILD = ["a_creer", "en_creation", "cree"] as const; const DELIV = ["non_livre", "en_livraison", "livre"] as const;
const buildLabel = (s: string) => ({ a_creer: ta("À créer"), en_creation: ta("En création"), cree: ta("Créé") } as Record<string, string>)[s] ?? s;
const delivLabel = (s: string) => ({ non_livre: ta("Non livré"), en_livraison: ta("En livraison"), livre: ta("Livré") } as Record<string, string>)[s] ?? s;
const EMPTY: ServerInput = { nom: "", description: "", logoUrl: "", inviteUrl: "", channelLinks: [], clientNom: "", clientDiscordId: "", demandeId: "", projetId: "", buildStatus: "a_creer", deliveryStatus: "non_livre", progress: 0, prestations: [] };
const arr = <T,>(json: string): T[] => { try { const a = JSON.parse(json); return Array.isArray(a) ? a : []; } catch { return []; } };
const draftOf = (s: AdminServer): ServerInput => ({
  nom: s.nom, description: s.description ?? "", logoUrl: s.logoUrl ?? "", inviteUrl: s.inviteUrl ?? "", channelLinks: arr(s.channelLinks), clientNom: s.clientNom ?? "", clientDiscordId: s.clientDiscordId ?? "",
  demandeId: s.demandeId ?? "", projetId: s.projetId ?? "", buildStatus: s.buildStatus, deliveryStatus: s.deliveryStatus, progress: s.progress, prestations: arr(s.prestations),
});

export default function ServeursTab({ onExpired }: { onExpired: () => void }) {
  const [vue, setVue] = useState<"en_cours" | "livres" | "archives" | "tous">("en_cours"); const [q, setQ] = useState("");
  const [items, setItems] = useState<AdminServer[]>([]); const [load, setLoad] = useState<"loading" | "ok" | "error">("loading");
  const [form, setForm] = useState<ServerInput>(EMPTY); const [cur, setCur] = useState<AdminServer | null>(null);
  const [demandes, setDemandes] = useState<AdminRequest[]>([]); const [projets, setProjets] = useState<AProjet[]>([]);
  const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { onExpired(); return; }
    setErr(e instanceof ApiError && e.status ? taServer(e.message) : ta("Serveur injoignable, réessayez."));
  }, [onExpired]);

  const refresh = useCallback(() => { setLoad("loading"); listServers(vue, q).then((r) => { setItems(r); setLoad("ok"); }).catch((e) => { fail(e); setLoad("error"); }); }, [vue, q, fail]);
  useEffect(() => { const id = setTimeout(refresh, q ? 300 : 0); return () => clearTimeout(id); }, [refresh, q]);
  useEffect(() => { listRequests({}).then(setDemandes).catch(() => undefined); listProjets({}).then((r) => setProjets(r.projets)).catch(() => undefined); }, []);

  const set = <K extends keyof ServerInput>(k: K, v: ServerInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const open = (s: AdminServer | null) => { setMsg(""); setErr(""); setCur(s); setForm(s ? draftOf(s) : EMPTY); if (s) getServer(s.id).then((r) => { setCur(r.serveur); }).catch(fail); };

  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(""); setErr("");
    try {
      const r = cur ? await updateServer(cur.id, form) : await createServer(form);
      setMsg(cur ? ta("Modifications enregistrées.") : ta("Serveur enregistré ({0}).", [r.serveur.ref])); open(r.serveur); refresh();
    } catch (x) { fail(x); } finally { setBusy(false); }
  };
  const archive = async (v: boolean) => { if (!cur) return; setBusy(true); try { const r = await updateServer(cur.id, { archived: v }); open(r.serveur); refresh(); } catch (x) { fail(x); } finally { setBusy(false); } };
  const addNote = async () => { if (!cur || !note.trim()) return; try { const r = await addServerNote(cur.id, note); setNote(""); setCur(r.serveur); } catch (x) { fail(x); } };
  const check = async () => {
    if (!cur) return; setMsg(""); setErr("");
    try { const r = await checkServerInvite(cur.id); setMsg(r.valide ? ta("Invitation valide : {0} ({1} membres).", [r.nom ?? "—", r.membres ?? "—"]) : ta("Invitation invalide ou expirée.")); } catch (x) { fail(x); }
  };
  const hist = cur ? arr<{ at: string; by: string; champ: string; avant: string; apres: string }>(cur.historique).slice(-30).reverse() : [];
  const notes = cur ? arr<{ at: string; by: string; text: string }>(cur.notes).slice(-20).reverse() : [];

  return (
    <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 md:gap-6 min-h-0">
      <section className="space-y-3 min-w-0">
        <div className="flex flex-wrap gap-2">
          <input className="glass-field flex-1 min-w-32" placeholder={ta("Nom, référence ou client")} aria-label={ta("Nom, référence ou client")} value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className={btn} onClick={() => open(null)}>{ta("Nouveau serveur")}</button>
        </div>
        <div className="flex gap-1 flex-wrap" role="group" aria-label={ta("Vue")}>
          {(["en_cours", "livres", "archives", "tous"] as const).map((v) => <button key={v} type="button" aria-pressed={vue === v} onClick={() => setVue(v)} className={cn(btn, vue === v && "bg-white text-black")}>{({ en_cours: ta("En cours"), livres: ta("Livrés"), archives: ta("Archives"), tous: ta("Tous") })[v]}</button>)}
        </div>
        {load !== "ok" ? <LoadState state={load} onRetry={refresh} /> : items.length === 0 ? (
          <div className="liquid-glass rounded-2xl p-6 text-center text-sm text-white/55 font-body font-light">{ta("Aucun serveur.")}</div>
        ) : (
          <ul className="space-y-2">
            {items.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => open(s)} aria-pressed={cur?.id === s.id} className={cn("w-full text-left liquid-glass liquid-glass--vivid rounded-2xl p-3.5", cur?.id === s.id && "ring-1 ring-white/50")}>
                  <p className="font-body font-medium text-sm text-white truncate">{s.ref} · {s.nom}</p>
                  <p className="mt-0.5 text-xs text-white/45 font-body">{s.clientNom ?? "—"} · {buildLabel(s.buildStatus)} · {delivLabel(s.deliveryStatus)}</p>
                  <div className="mt-2 h-1 rounded-full bg-white/10" role="progressbar" aria-valuenow={s.progress} aria-valuemin={0} aria-valuemax={100}><div className="h-1 rounded-full bg-white/70" style={{ width: `${s.progress}%` }} /></div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={save} className="liquid-glass liquid-glass--vision rounded-2xl p-5 md:p-6 self-start min-w-0 space-y-3">
        <h2 className="font-heading italic text-2xl text-white leading-none">{cur ? `${cur.ref} · ${ta("Modifier le serveur")}` : ta("Nouveau serveur")}</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className={cn(lab, "sm:col-span-2")}>{ta("Nom du serveur *")}<input className="glass-field mt-1" value={form.nom} onChange={(e) => set("nom", e.target.value)} maxLength={100} required /></label>
          <label className={cn(lab, "sm:col-span-2")}>{ta("Description")}<textarea className="glass-field mt-1 min-h-16 resize-none" value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={1000} /></label>
          <label className={lab}>{ta("Logo (https)")}<input className="glass-field mt-1" type="url" value={form.logoUrl} onChange={(e) => set("logoUrl", e.target.value)} /></label>
          <label className={lab}>{ta("Lien d'invitation")}<input className="glass-field mt-1" type="url" placeholder="https://discord.gg/…" value={form.inviteUrl} onChange={(e) => set("inviteUrl", e.target.value)} /></label>
          <label className={lab}>{ta("Client")}<input className="glass-field mt-1" value={form.clientNom} onChange={(e) => set("clientNom", e.target.value)} maxLength={120} /></label>
          <label className={lab}>{ta("Identifiant Discord du client")}<input className="glass-field mt-1" inputMode="numeric" value={form.clientDiscordId} onChange={(e) => set("clientDiscordId", e.target.value.trim())} /></label>
          <label className={lab}>{ta("Demande liée")}<select className="glass-field mt-1" value={form.demandeId} onChange={(e) => set("demandeId", e.target.value)}><option value="">—</option>{demandes.map((d) => <option key={d.id} value={d.id}>{d.ref} · {d.demandeur ?? ""}</option>)}</select></label>
          <label className={lab}>{ta("Projet lié")}<select className="glass-field mt-1" value={form.projetId} onChange={(e) => set("projetId", e.target.value)}><option value="">—</option>{projets.map((p) => <option key={p.id} value={p.id}>{p.ref} · {p.titre}</option>)}</select></label>
          <label className={lab}>{ta("Création")}<select className="glass-field mt-1" value={form.buildStatus} onChange={(e) => set("buildStatus", e.target.value as ServerInput["buildStatus"])}>{BUILD.map((b) => <option key={b} value={b}>{buildLabel(b)}</option>)}</select></label>
          <label className={lab}>{ta("Livraison")}<select className="glass-field mt-1" value={form.deliveryStatus} onChange={(e) => set("deliveryStatus", e.target.value as ServerInput["deliveryStatus"])}>{DELIV.map((b) => <option key={b} value={b}>{delivLabel(b)}</option>)}</select></label>
          <label className={cn(lab, "sm:col-span-2")}>{ta("Avancement : {0} %", [form.progress])}<input type="range" min={0} max={100} step={5} className="mt-1 w-full" value={form.progress} onChange={(e) => set("progress", Number(e.target.value))} /></label>
          <label className={cn(lab, "sm:col-span-2")}>{ta("Prestations réalisées (une par ligne)")}<textarea className="glass-field mt-1 min-h-16 resize-none" value={form.prestations.join("\n")} onChange={(e) => set("prestations", e.target.value.split("\n"))} /></label>
        </div>
        <div className="space-y-2">
          <h3 className={lab}>{ta("Salons importants")}</h3>
          {form.channelLinks.map((l, i) => (
            <div key={i} className="flex gap-2">
              <input className="glass-field w-32" aria-label={ta("Nom du salon")} placeholder={ta("Nom du salon")} value={l.label} onChange={(e) => set("channelLinks", form.channelLinks.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <input className="glass-field flex-1 min-w-0" type="url" aria-label={ta("Lien du salon")} placeholder="https://discord.com/channels/…" value={l.url} onChange={(e) => set("channelLinks", form.channelLinks.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
              <button type="button" className={btn} onClick={() => set("channelLinks", form.channelLinks.filter((_, j) => j !== i))}>{ta("Retirer")}</button>
            </div>
          ))}
          <button type="button" className={btn} disabled={form.channelLinks.length >= 20} onClick={() => set("channelLinks", [...form.channelLinks, { label: "", url: "" }])}>{ta("Ajouter un salon")}</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className="bg-white text-black rounded-full px-5 py-2 text-sm font-medium font-body hover:bg-white/90 disabled:opacity-50">{ta("Enregistrer")}</button>
          {cur && <button type="button" className={btn} onClick={() => void check()}>{ta("Vérifier l'invitation")}</button>}
          {cur && <button type="button" className={btn} disabled={busy} onClick={() => void archive(!cur.archived)}>{cur.archived ? ta("Désarchiver") : ta("Archiver")}</button>}
        </div>
        <div aria-live="polite">{msg && <p className="text-xs text-emerald-300/90 font-body">{msg}</p>}{err && <p role="alert" className="text-xs text-red-300 font-body">{err}</p>}</div>
        {cur && (
          <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-white/10">
            <div>
              <h3 className={lab}>{ta("Notes internes")}</h3>
              <div className="mt-1 flex gap-2"><input className="glass-field flex-1 min-w-0" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} aria-label={ta("Nouvelle note")} /><button type="button" className={btn} onClick={() => void addNote()}>{ta("Ajouter")}</button></div>
              <ul className="mt-2 space-y-1 text-xs text-white/60 font-body max-h-32 overflow-y-auto scrollbar-slim">{notes.map((n, i) => <li key={i}>{new Date(n.at).toLocaleDateString()} · {n.text}</li>)}</ul>
            </div>
            <div>
              <h3 className={lab}>{ta("Historique")}</h3>
              <ul className="mt-1 space-y-1 text-xs text-white/60 font-body max-h-40 overflow-y-auto scrollbar-slim">{hist.map((h, i) => <li key={i}>{new Date(h.at).toLocaleDateString()} · {h.champ} : {h.avant || "—"} → {h.apres || "—"}</li>)}</ul>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
