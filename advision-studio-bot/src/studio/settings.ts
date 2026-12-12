// ═══════════════════════════════════════════════════════════════════════════════
// studio/settings.ts — Réglages AdVision Studio (statuts de projet, notifications, liens)
// Stockés en base (StudioSetting "main"), validés côté serveur. Aucun secret ici.
// ═══════════════════════════════════════════════════════════════════════════════
import { db } from "../services/database.js";
import { setTicketFormOverrides } from "../tickets/ticketConstants.js";

export interface ProjectStatus { key: string; label: string; color?: string }

export const NOTIFY_EVENTS = {
  demande:        "Nouvelle demande client",
  ticket_ouvert:  "Ouverture d'un ticket",
  devis:          "Nouvelle demande de devis",
  statut_projet:  "Changement important du statut d'un projet",
  ticket_ferme:   "Fermeture d'un ticket",
  avis:           "Nouvel avis à modérer",
  absence:        "Nouvelle déclaration d'absence du staff",
  erreur:         "Erreur technique importante",
  recap:          "Récapitulatif hebdomadaire (lundi, 8 h)",
} as const;
export type NotifyEvent = keyof typeof NOTIFY_EVENTS;

export interface StudioSettings {
  statuts:        ProjectStatus[];
  notifyChannelId: string | null;                 // salon des notifications (sinon salon de logs configuré)
  notifyEvents:   Record<NotifyEvent, boolean>;
  realisationsChannelId: string | null;
  annoncesChannelId: string | null;               // salon des annonces officielles (sinon : détection par le nom « annonces »)
  absencesChannelId: string | null;               // forum (ou salon) où chaque absence devient un post étiqueté           // forum (ou salon) où sont publiées les réalisations
  notifyRoleId:   string | null;                  // rôle mentionné uniquement pour les nouvelles demandes (optionnel)
  contactUrl:     string | null;                  // https:// ou mailto:
  discordInviteUrl: string | null;
  siteUrl:        string | null;
  servicesCatalogV3: boolean;                    // marqueur historique (ancien ajout de catégorie) : conservé pour compatibilité, plus utilisé
  servicesCatalogV2: boolean;                    // catégories « Montage vidéo » et « Création de serveurs Discord » déjà créées (une seule fois)
  catalogSeeded:  boolean;                        // catégories de base déjà créées (n'est jamais recréé après suppression)
  absenceManagerRoleIds: string[];                // rôles autorisés à gérer les absences (en plus des administrateurs)
  ticketDestinations: Record<string, string>;     // catégorie de ticket -> ID de la catégorie Discord de destination
  ticketDuplicateRule: "per_category" | "per_user" | "none"; // règle anti-doublon
  autoTicketForForms: boolean;                    // créer un ticket privé relié après une commande/un devis
  ticketForms: Record<string, TicketFormField[]>; // questions personnalisées par catégorie de ticket (étape 1)
}
export interface TicketFormField { name: string; label: string; placeholder?: string; required: boolean; long: boolean }

export const DEFAULT_STATUTS: ProjectStatus[] = [
  { key: "nouvelle_demande",     label: "Nouvelle demande" },
  { key: "a_etudier",            label: "À étudier" },
  { key: "devis_a_preparer",     label: "Devis à préparer" },
  { key: "attente_validation",   label: "En attente de validation" },
  { key: "en_production",        label: "En production" },
  { key: "en_revision",          label: "En révision" },
  { key: "termine",              label: "Terminé" },
  { key: "annule",               label: "Annulé" },
];

export function defaultSettings(): StudioSettings {
  return {
    statuts: DEFAULT_STATUTS.map(s => ({ ...s })),
    notifyChannelId: null,
    notifyEvents: Object.fromEntries(Object.keys(NOTIFY_EVENTS).map(k => [k, true])) as Record<NotifyEvent, boolean>,
    realisationsChannelId: null,
    annoncesChannelId: null,
    absencesChannelId: null,
    notifyRoleId: null,
    contactUrl: null, discordInviteUrl: null, siteUrl: null,
    servicesCatalogV3: false, servicesCatalogV2: false, catalogSeeded: false, absenceManagerRoleIds: [], ticketDestinations: {}, ticketDuplicateRule: "per_category",
    autoTicketForForms: true, ticketForms: {},
  };
}

const okUrl  = (v: unknown, allowMail = false): string | null =>
  typeof v === "string" && (/^https:\/\/\S{3,300}$/i.test(v.trim()) || (allowMail && /^mailto:\S{3,200}$/i.test(v.trim()))) ? v.trim() : null;
const okId   = (v: unknown): string | null => (typeof v === "string" && /^\d{15,25}$/.test(v.trim()) ? v.trim() : null);

/** Valide et normalise une entrée (utilisée à la lecture ET à l'écriture). */
export function sanitizeSettings(raw: unknown): StudioSettings {
  const d = defaultSettings();
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  if (Array.isArray(r["statuts"])) {
    const seen = new Set<string>();
    const out: ProjectStatus[] = [];
    for (const it of r["statuts"].slice(0, 20)) {
      const o = it as Record<string, unknown>;
      const key = typeof o?.["key"] === "string" ? o["key"].trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40) : "";
      const label = typeof o?.["label"] === "string" ? o["label"].trim().slice(0, 40) : "";
      if (!key || !label || seen.has(key)) continue;
      seen.add(key); out.push({ key, label });
    }
    // Les statuts "terminé" et "annulé" sont requis pour les statistiques ; "nouvelle_demande" sert de statut initial.
    for (const req of ["nouvelle_demande", "termine", "annule"]) {
      if (!seen.has(req)) { const def = DEFAULT_STATUTS.find(s => s.key === req)!; out.push({ ...def }); }
    }
    d.statuts = out;
  }
  d.notifyChannelId = okId(r["notifyChannelId"]);
  d.notifyRoleId    = okId(r["notifyRoleId"]);
  d.realisationsChannelId = okId(r["realisationsChannelId"]);
  d.absencesChannelId = okId(r["absencesChannelId"]);
  d.annoncesChannelId = okId(r["annoncesChannelId"]);
  const ev = (r["notifyEvents"] && typeof r["notifyEvents"] === "object" ? r["notifyEvents"] : {}) as Record<string, unknown>;
  for (const k of Object.keys(NOTIFY_EVENTS) as NotifyEvent[]) if (k in ev) d.notifyEvents[k] = !!ev[k];
  d.contactUrl       = okUrl(r["contactUrl"], true);
  d.discordInviteUrl = okUrl(r["discordInviteUrl"]);
  d.siteUrl          = okUrl(r["siteUrl"]);
  d.catalogSeeded    = !!r["catalogSeeded"];
  d.servicesCatalogV2 = !!r["servicesCatalogV2"];
  d.servicesCatalogV3 = !!r["servicesCatalogV3"];
  d.autoTicketForForms = r["autoTicketForForms"] === undefined ? true : !!r["autoTicketForForms"];
  if (Array.isArray(r["absenceManagerRoleIds"])) d.absenceManagerRoleIds = r["absenceManagerRoleIds"].map(okId).filter((x): x is string => !!x).slice(0, 10);
  if (r["ticketDestinations"] && typeof r["ticketDestinations"] === "object")
    for (const [k, v] of Object.entries(r["ticketDestinations"] as Record<string, unknown>)) { const id = okId(v); if (id && /^[a-z_]{2,20}$/.test(k)) d.ticketDestinations[k] = id; }
  if (["per_category", "per_user", "none"].includes(String(r["ticketDuplicateRule"]))) d.ticketDuplicateRule = r["ticketDuplicateRule"] as StudioSettings["ticketDuplicateRule"];
  if (r["ticketForms"] && typeof r["ticketForms"] === "object") {
    for (const [cat, arr] of Object.entries(r["ticketForms"] as Record<string, unknown>)) {
      if (!/^[a-z_]{2,20}$/.test(cat) || !Array.isArray(arr)) continue;
      const fields: TicketFormField[] = []; const seen = new Set<string>();
      for (const it of arr.slice(0, 5)) {
        const o = it as Record<string, unknown>;
        const label = typeof o?.["label"] === "string" ? o["label"].trim().slice(0, 45) : "";
        if (!label) continue;
        let name = typeof o?.["name"] === "string" ? o["name"].trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 30) : "";
        if (!name || seen.has(name)) name = `q${fields.length + 1}`;
        seen.add(name);
        fields.push({ name, label, placeholder: typeof o?.["placeholder"] === "string" ? o["placeholder"].trim().slice(0, 100) : undefined, required: !!o?.["required"], long: !!o?.["long"] });
      }
      if (fields.length) d.ticketForms[cat] = fields;
    }
  }
  return d;
}

export async function getSettings(): Promise<StudioSettings> {
  const row = await db.studioSetting.findUnique({ where: { id: "main" } }).catch(() => null);
  if (!row) return defaultSettings();
  try { return sanitizeSettings(JSON.parse(row.data)); } catch { return defaultSettings(); }
}

/** À appeler au démarrage : charge en mémoire les formulaires de tickets personnalisés. */
export async function loadTicketFormOverrides(): Promise<void> {
  setTicketFormOverrides((await getSettings()).ticketForms);
}

export async function saveSettings(raw: unknown): Promise<StudioSettings> {
  const clean = sanitizeSettings(raw);
  await db.studioSetting.upsert({
    where:  { id: "main" },
    create: { id: "main", data: JSON.stringify(clean) },
    update: { data: JSON.stringify(clean) },
  });
  setTicketFormOverrides(clean.ticketForms);
  return clean;
}
