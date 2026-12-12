// ═══════════════════════════════════════════════════════════════════════════════
// studio/demandes.ts — Création des demandes clients et des projets (références D-0001 / P-0001)
// ═══════════════════════════════════════════════════════════════════════════════
import { armRetries } from "./mailRetry.js";
import { db } from "../services/database.js";
import { logAudit } from "./notify.js";
import { describeRequest, prestationLines, type SiteRequest, projectFieldsOf, type Catalogue } from "./catalogue.js";

const pad = (n: number) => String(n).padStart(4, "0");

// Prochain numéro = plus grand numéro existant + 1 (et non count()+1, qui produisait des doublons
// dès qu'une demande était supprimée). `offset` décale la tentative en cas de collision concurrente.
async function nextRef(kind: "demande" | "projet", offset = 0): Promise<string> {
  const rows = kind === "demande"
    ? await db.demande.findMany({ select: { ref: true } })
    : await db.projet.findMany({ select: { ref: true } });
  let max = 0;
  for (const r of rows) { const n = parseInt(r.ref.slice(2), 10); if (Number.isFinite(n) && n > max) max = n; }
  return `${kind === "demande" ? "D" : "P"}-${pad(max + 1 + offset)}`;
}

export interface DemandeInput {
  source: "ticket" | "site" | "manuel" | "formulaire";
  type?: "commande" | "devis"; prestationId?: string | null; prestationNom?: string | null; donnees?: Record<string, unknown>;
  devisStatut?: string | null; ticketChannelId?: string | null;
  discordId?: string | null; demandeur?: string | null; marque?: string | null; typePub?: string | null;
  description?: string | null; format?: string | null; duree?: string | null; budget?: string | null;
  contact?: string | null; references?: string | null; ticketId?: string | null;
}
const cut = (v: string | null | undefined, n: number) => (v && v.trim() ? v.trim().slice(0, n) : null);

/** Crée une demande. Lève une erreur si la sauvegarde échoue (l'appelant ne doit PAS prétendre qu'elle existe). */
export async function createDemande(i: DemandeInput, auteur: string) {
  for (let attempt = 0; attempt < 3; attempt++) {          // collision de ref improbable mais gérée
    try {
      const d = await db.demande.create({ data: {
        ref: await nextRef("demande", attempt), source: i.source, discordId: cut(i.discordId, 30), demandeur: cut(i.demandeur, 120),
        marque: cut(i.marque, 120), typePub: cut(i.typePub, 80), description: cut(i.description, 3000), format: cut(i.format, 80),
        duree: cut(i.duree, 80), budget: cut(i.budget, 80), contact: cut(i.contact, 200), references: cut(i.references, 1500),
        ticketId: i.ticketId ?? null, ticketChannelId: i.ticketChannelId ?? null,
        type: i.type ?? "commande", prestationId: i.prestationId ?? null, prestationNom: cut(i.prestationNom, 140),
        donnees: JSON.stringify(i.donnees ?? {}).slice(0, 20000), devisStatut: i.type === "devis" ? (i.devisStatut ?? "nouvelle") : null,
      } });
      armRetries();   // relances d'e-mail / de notification : actives tant qu'une demande est en attente
      await logAudit({ action: "demande.creee", objetType: "demande", objetId: d.id, auteur, details: `${d.ref} (${d.type}) via ${i.source}` });
      return d;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
  throw new Error("unreachable");
}

export async function createProjet(i: {
  titre: string; statut?: string; clientNom?: string | null; clientDiscordId?: string | null; marque?: string | null;
  typePub?: string | null; description?: string | null; format?: string | null; duree?: string | null;
  datePrevue?: Date | null; demandeId?: string | null;
  serviceKey?: string | null; prestationId?: string | null; formuleKey?: string | null; dateDebut?: Date | null; dateLivraisonReelle?: Date | null; details?: Record<string, Record<string, string>>;
}, auteur: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const p = await db.projet.create({ data: {
        ref: await nextRef("projet", attempt), titre: i.titre.trim().slice(0, 140), statut: i.statut ?? "nouvelle_demande",
        clientNom: cut(i.clientNom, 120), clientDiscordId: cut(i.clientDiscordId, 30), marque: cut(i.marque, 120),
        typePub: cut(i.typePub, 80), description: cut(i.description, 3000), format: cut(i.format, 80), duree: cut(i.duree, 80),
        datePrevue: i.datePrevue ?? null, demandeId: i.demandeId ?? null,
        serviceKey: cut(i.serviceKey, 30), prestationId: cut(i.prestationId, 40), formuleKey: cut(i.formuleKey, 30), dateDebut: i.dateDebut ?? null, dateLivraisonReelle: i.dateLivraisonReelle ?? null,
        details: JSON.stringify(i.details ?? {}),
        historique: JSON.stringify([{ at: new Date().toISOString(), by: auteur, champ: "création", avant: "—", apres: i.titre.trim().slice(0, 140) }]),
      } });
      await logAudit({ action: "projet.cree", objetType: "projet", objetId: p.id, auteur, details: `${p.ref} « ${p.titre} »` });
      return p;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
  throw new Error("unreachable");
}

// ───────── (ex src/studio/requests.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// ═══════════════════════════════════════════════════════════════════════════════
// studio/requests.ts — Création d'UNE demande (site OU Discord) : même enregistrement, même instantané, même anti-doublon.
// Une formule combinée = une seule demande ; un envoi répété (même contact, même contenu, < 2 min) renvoie la demande existante.
// ═══════════════════════════════════════════════════════════════════════════════

export interface Requester {
  source: "site" | "formulaire";
  name: string | null;
  /** adresse e-mail (site) ou contact Discord : sert aussi de clé anti-doublon */
  contact: string;
  lang: "fr" | "en";
  discordId?: string | null;
  /** e-mail vérifié : active l'envoi des e-mails de la demande */
  email?: string | null;
  siteUserId?: string | null;
}
export const DUPLICATE_WINDOW_MS = 120_000;

export async function createRequestDemande(r: SiteRequest, who: Requester, extra: { type?: "commande" | "devis"; references?: string | null } = {}): Promise<{ demande: { id: string; ref: string }; duplicate: boolean }> {
  const description = describeRequest(r);
  const dup = await db.demande.findFirst({ where: { source: who.source, contact: who.contact, description, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } } });
  if (dup) return { demande: { id: dup.id, ref: dup.ref }, duplicate: true };
  const d = await createDemande({
    source: who.source, type: extra.type ?? "commande", discordId: who.discordId ?? null, demandeur: who.name, marque: r.marque, typePub: r.label,
    prestationId: r.prestation?.id ?? null, prestationNom: r.prestation?.nom ?? null, description, format: r.format, duree: r.duree, budget: r.budget,
    contact: who.contact, references: extra.references ?? null,
    donnees: {
      lang: who.lang, formule: r.formule, label: r.label, services: r.services, serviceLabels: r.serviceLabels, ticketCategory: r.ticketCategory,
      details: r.details, lines: [...prestationLines(r), ...r.lines], marque: r.marque, duree: r.duree, format: r.format, prestation: r.prestation?.nom ?? "",    // instantané : l'historique ne dépend pas du catalogue actuel
      ...(r.prestation ? { prestationDetails: r.prestation } : {}),
      ...(who.email ? { _email: who.email, _mailPending: true, _mailTries: 0 } : {}),
    },
  }, who.discordId ?? "site");
  if (who.siteUserId) await db.demande.update({ where: { id: d.id }, data: { siteUserId: who.siteUserId } });
  return { demande: { id: d.id, ref: d.ref }, duplicate: false };
}

// ───────── (ex src/studio/projets.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// studio/projets.ts — Suivi UNIVERSEL des projets (PHASE 5) : champs communs + champs propres au service, historique des modifications.
// `details` = { "<clé du service>": { "<champ>": "valeur" } } : un service n'impose jamais ses champs aux autres. Les anciens projets (typePub/format/duree) restent intacts.

export type ProjectDetails = Record<string, Record<string, string>>;
export interface HistoryEntry { at: string; by: string; champ: string; avant: string; apres: string }
const SLUG = /^[a-z][a-z0-9_]{1,29}$/;

/** Valide les champs spécifiques : services connus (non obligatoirement actifs : un projet ancien garde ses champs), noms de champ, tailles. */
export function sanitizeDetails(raw: unknown, c: Catalogue): { ok: true; details: ProjectDetails } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, details: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Champs spécifiques invalides." };
  const out: ProjectDetails = {}; const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 6) return { ok: false, error: "6 services maximum dans les champs spécifiques." };
  for (const [svc, fields] of entries) {
    if (!c.services.some(s => s.key === svc)) return { ok: false, error: `Service inconnu dans les champs spécifiques : « ${svc.slice(0, 30)} ».` };
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return { ok: false, error: "Champs spécifiques invalides." };
    const f = Object.entries(fields as Record<string, unknown>);
    if (f.length > 30) return { ok: false, error: "30 champs maximum par service." };
    const clean: Record<string, string> = {};
    for (const [k, v] of f) {
      if (!SLUG.test(k)) return { ok: false, error: `Nom de champ invalide : « ${k.slice(0, 30)} ».` };
      if (typeof v !== "string" && typeof v !== "number") return { ok: false, error: `Valeur invalide pour « ${k} ».` };
      const t = String(v).trim().slice(0, 1000); if (t) clean[k] = t;
    }
    if (Object.keys(clean).length) out[svc] = clean;
  }
  return { ok: true, details: out };
}

/** Champs de suivi proposés pour un projet : ceux de son service principal et des services de sa formule. */
export function projectFieldSections(c: Catalogue, serviceKey: string | null, formuleKey: string | null) {
  const keys = new Set<string>(); if (serviceKey) keys.add(serviceKey);
  const f = formuleKey ? c.formules.find(x => x.key === formuleKey) : undefined; for (const s of f?.services ?? []) keys.add(s);
  return [...keys].map(k => c.services.find(s => s.key === k)).filter((s): s is NonNullable<typeof s> => !!s).map(s => ({ service: s.key, nom: s.nom, fields: projectFieldsOf(s) }));
}

const show = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).slice(0, 200);
const TRACKED = ["titre", "statut", "clientNom", "marque", "description", "datePrevue", "dateDebut", "dateLivraisonReelle", "serviceKey", "prestationId", "formuleKey", "archived"] as const;

/** Différences entre deux états d'un projet → entrées d'historique (valeurs tronquées). */
export function diffProjet(before: Record<string, unknown>, after: Record<string, unknown>, by: string, now = new Date()): HistoryEntry[] {
  const out: HistoryEntry[] = []; const at = now.toISOString();
  for (const k of TRACKED) {
    if (!(k in after)) continue;
    const a = show(before[k]), b = show(after[k]);
    if (a !== b) out.push({ at, by, champ: k, avant: a, apres: b });
  }
  if ("details" in after) {
    const o = parseJson<ProjectDetails>(before["details"]), n = parseJson<ProjectDetails>(after["details"]);
    for (const svc of new Set([...Object.keys(o), ...Object.keys(n)])) for (const f of new Set([...Object.keys(o[svc] ?? {}), ...Object.keys(n[svc] ?? {})])) {
      const a = show(o[svc]?.[f]), b = show(n[svc]?.[f]); if (a !== b) out.push({ at, by, champ: `${svc}.${f}`, avant: a, apres: b });
    }
  }
  return out;
}
export function parseJson<T>(v: unknown): T { try { const x = JSON.parse(typeof v === "string" ? v : "{}"); return (x && typeof x === "object" ? x : {}) as T; } catch { return {} as T; } }
export const appendHistory = (current: unknown, entries: HistoryEntry[]): string => {
  let list: HistoryEntry[] = []; try { const x = JSON.parse(typeof current === "string" ? current : "[]"); if (Array.isArray(x)) list = x; } catch { /* repart de zéro */ }
  return JSON.stringify([...entries, ...list].slice(0, 300));
};
