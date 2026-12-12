// ═══════════════════════════════════════════════════════════════════════════════
// studio/catalogue.ts — CATALOGUE CENTRAL des services et des formules (source unique du site ET du bot)
//
//  • SERVICE : ce que le studio vend (montage vidéo, création de serveurs Discord) + ses questions de formulaire.
//  • FORMULE : ce que le client commande = 1 à 3 services (aujourd'hui : montage ou Discord).
//    Une formule combinée = UNE demande = UN ticket.
//  • Stockage : ligne « catalogue » de la table StudioSetting (JSON) — aucune migration. Absent ou illisible → valeurs par défaut.
//  • HISTORIQUE : à la création, la demande enregistre un instantané (libellés, réponses, formule). Modifier, désactiver ou
//    supprimer ensuite un service ou une formule ne change JAMAIS le contenu des anciennes demandes.
//  • Ce module est PUR (ni Prisma, ni Express) pour être testé ; l'accès base est dans catalogueStore.ts.
// ═══════════════════════════════════════════════════════════════════════════════

export interface L { fr: string; en?: string }
export type QKind = "text" | "long" | "select" | "slider";
/** Rôle d'une question dans la demande : alimente les colonnes « durée » et « format » (ex. durée d'une pub, résolution, format). */
export type QRole = "duree" | "resolution" | "format";
export interface QOption { value: string; label: L }
export interface SliderCfg { min: number; max: number; step: number; default: number }
export interface QuestionCfg {
  name: string; label: L; placeholder?: L; kind: QKind; required: boolean;
  options?: QOption[]; slider?: SliderCfg; default?: string; role?: QRole;
  /** question masquée quand la formule contient l'un de ces services (évite de demander deux fois la même chose) */
  skipIfServices?: string[];
}
export const ICONS = ["video", "scissors", "pen", "discord", "sparkles", "star", "camera", "music"] as const;
export type IconKey = (typeof ICONS)[number];
/** Catégories de ticket d'origine. Depuis la PHASE 5 la liste complète est en base (TicketCategorie) : un service peut référencer n'importe quelle catégorie ACTIVE. */
export const TICKET_CATS = ["pub", "montage", "logo", "discord", "devis"] as const;
export type TicketCat = string;
const TICKET_KEY = /^[a-z][a-z0-9_-]{1,29}$/;

export interface ServiceCfg {
  key: string; nom: L; description: L; points: L[]; icon: IconKey; actif: boolean; ordre: number;
  /** archivé : n'est plus proposé, reste consultable et restaurable (jamais supprimé) */
  archived?: boolean;
  /** le nom de la marque / du projet est obligatoire (ex. logo) */
  requiresBrand: boolean;
  /** catégorie de ticket Discord utilisée pour ce service */
  ticketCategory: TicketCat;
  /** affiche la mention « plans générés par IA, montés par notre équipe » */
  aiNotice: boolean;
  questions: QuestionCfg[];
  /** champs de suivi de projet propres à ce service (absent : valeurs par défaut du service d'origine, sinon aucun) */
  projectFields?: ProjectField[];
  /** catégories de l'ancien catalogue (table ServiceCategorie) rattachées à ce service ; vide = rattachement automatique par le nom */
  categorieIds?: string[];
}
/** Champ de suivi de projet propre à un service (PHASE 5) : n'est proposé que pour les projets de CE service. */
export interface ProjectField { name: string; label: L; kind: "text" | "long" }
export const PROJECT_FIELD_KINDS = ["text", "long"] as const;
const pf = (name: string, fr: string, en: string, kind: "text" | "long" = "text"): ProjectField => ({ name, label: { fr, en }, kind });
/** Champs de suivi proposés par défaut (modifiables dans l'administration) : de simples intitulés à renseigner, aucune promesse commerciale. */
export const DEFAULT_PROJECT_FIELDS: Record<string, ProjectField[]> = {
  pub: [pf("duree", "Durée souhaitée", "Desired length"), pf("resolution", "Résolution", "Resolution"), pf("format", "Format", "Format")],
  montage: [pf("type_contenu", "Type de contenu / plateforme", "Content type / platform"), pf("materiel", "Matériel source reçu", "Source footage received", "long"), pf("formats_livraison", "Formats de livraison", "Delivery formats")],
  logo: [pf("formats_livres", "Formats livrés", "Delivered formats"), pf("declinaisons", "Déclinaisons", "Variants"), pf("charte", "Charte / couleurs", "Brand guide / colours", "long")],
  discord: [pf("configuration", "Configuration du serveur", "Server configuration", "long"), pf("avancement", "Avancement", "Progress", "long"), pf("acces", "Accès transmis", "Access handed over")],
};
export const projectFieldsOf = (s: Pick<ServiceCfg, "key" | "projectFields">): ProjectField[] => s.projectFields ?? DEFAULT_PROJECT_FIELDS[s.key] ?? [];

export interface FormuleCfg { key: string; nom: L; description: L; services: string[]; actif: boolean; ordre: number; archived?: boolean }
export interface Catalogue {
  services: ServiceCfg[]; formules: FormuleCfg[];
  /** catégories de l'ancien catalogue volontairement laissées SANS service (pas de rattachement automatique par le nom) */
  categoriesLibres?: string[];
}

/** Note ajoutée à toute demande qui contient une durée / résolution / format : rien n'est promis. */
export const PREFERENCES_NOTE = "Durée, résolution et format sont des préférences du client, à confirmer par AdVision Studio (la faisabilité dépend du projet et de la quantité de rushes à monter).";

// ───────────────────────────── Valeurs par défaut (= ce que le site proposait avant le catalogue) ─────────────────────────────
const q = (name: string, fr: string, en: string, kind: QKind, extra: Partial<QuestionCfg> & { pfr?: string; pen?: string } = {}): QuestionCfg => {
  const { pfr, pen, ...rest } = extra;
  return { name, label: { fr, en }, kind, required: false, ...(pfr ? { placeholder: { fr: pfr, en: pen } } : {}), ...rest };
};
const opt = (value: string, fr: string, en: string): QOption => ({ value, label: { fr, en } });
const FORMATS: QOption[] = [opt("horizontal", "16:9 (paysage)", "16:9 (landscape)"), opt("vertical", "9:16 (portrait)", "9:16 (portrait)")];

export const DEFAULT_CATALOGUE: Catalogue = {
  services: [
    { key: "montage", nom: { fr: "Montage vidéo", en: "Video editing" }, icon: "scissors", actif: true, ordre: 0, requiresBrand: false, ticketCategory: "montage", aiNotice: false,
      description: { fr: "Montage et finalisation de vos vidéos, adaptés à vos besoins et aux formats des réseaux sociaux.", en: "Editing and finishing of your videos, tailored to your needs and to social media formats." },
      points: [
        { fr: "Montage et assemblage, transitions et effets visuels", en: "Editing and assembly, transitions and visual effects" },
        { fr: "Étalonnage et correction des couleurs", en: "Colour grading and colour correction" },
        { fr: "Sound design et synchronisation audio", en: "Sound design and audio sync" },
        { fr: "Adaptation aux formats des réseaux sociaux, finalisation et exportation", en: "Social media format adaptation, finishing and export" },
      ],
      questions: [
        q("usage", "Type de montage", "Type of editing", "select", { required: true, options: [opt("social", "Réseaux sociaux", "Social media"), opt("ad", "Vidéo promotionnelle", "Promotional video"), opt("other", "Autre", "Other")] }),
        q("videos", "Vidéos déjà disponibles", "Footage you already have", "text", { pfr: "Lien (Drive, WeTransfer…) ou courte description", pen: "Link (Drive, WeTransfer…) or short description" }),
        q("format", "Format souhaité", "Preferred format", "select", { options: [...FORMATS, opt("square", "Carré (1:1)", "Square (1:1)")], role: "format" }),
        q("resultat", "Résultat attendu", "Expected result", "long", { required: true, pfr: "Ex : Reel dynamique avec sous-titres, vidéo étalonnée avec musique synchronisée…", pen: "e.g. dynamic Reel with subtitles, colour-graded video with synced music…" }),
      ] },
    { key: "discord", nom: { fr: "Création de serveurs Discord", en: "Discord server creation" }, icon: "discord", actif: true, ordre: 1, requiresBrand: false, ticketCategory: "discord", aiNotice: false,
      description: { fr: "Un serveur prêt à accueillir votre communauté : salons, rôles et organisation pensés pour votre projet.", en: "A server ready to welcome your community: channels, roles and organisation designed for your project." },
      points: [
        { fr: "Salons, catégories et rôles structurés, permissions configurées", en: "Structured channels, categories and roles, permissions set up" },
        { fr: "Installation et configuration de bots, tickets et panels", en: "Bot installation and configuration, tickets and panels" },
        { fr: "Règlement et système de modération", en: "Rules and moderation system" },
      ],
      questions: [
        q("type_serveur", "Type de serveur", "Type of server", "text", { required: true, pfr: "Ex : gaming, entreprise, créateur de contenu, RP…", pen: "e.g. gaming, business, content creator, roleplay…" }),
        q("objectif_serveur", "Objectif du serveur", "Purpose of the server", "long", { required: true, pfr: "À quoi doit servir ce serveur ?", pen: "What will this server be used for?" }),
        q("organisation", "Organisation souhaitée", "Preferred organisation", "long", { pfr: "Salons, catégories, rôles, règles…", pen: "Channels, categories, roles, rules…" }),
        q("bots_tickets", "Besoins en bots et tickets", "Bots and tickets needed", "text", { pfr: "Ex : tickets, bienvenue, modération…", pen: "e.g. tickets, welcome, moderation…" }),
      ] },
  ],
  formules: [
    { key: "montage", nom: { fr: "Montage vidéo", en: "Video editing" }, description: { fr: "Le montage de vos vidéos.", en: "Editing of your footage." }, services: ["montage"], actif: true, ordre: 0 },
    { key: "discord", nom: { fr: "Création de serveur Discord", en: "Discord server creation" }, description: { fr: "La création de votre serveur Discord.", en: "Your Discord server creation." }, services: ["discord"], actif: true, ordre: 1 },
  ],
};

// ───────────────────────────── Archivage des anciens services (pub IA, logo) ─────────────────────────────
/** Services et formules abandonnés : ARCHIVÉS (jamais supprimés), pour que les anciennes demandes restent lisibles. */
export const LEGACY_SERVICE_KEYS = ["pub", "logo"] as const;
export const LEGACY_FORMULE_KEYS = ["pub", "logo", "pub_logo", "discord_logo"] as const;
/** Pur : renvoie un catalogue où les anciens services et formules sont archivés + inactifs. Ne supprime rien, idempotent. */
export function archiveLegacyEntries(c: Catalogue): { catalogue: Catalogue; archivedServices: string[]; archivedFormules: string[] } {
  const archivedServices: string[] = [], archivedFormules: string[] = [];
  const services = c.services.map(s => {
    if (!(LEGACY_SERVICE_KEYS as readonly string[]).includes(s.key) || (s.archived && !s.actif)) return s;
    archivedServices.push(s.key); return { ...s, actif: false, archived: true };
  });
  const formules = c.formules.map(f => {
    const legacy = (LEGACY_FORMULE_KEYS as readonly string[]).includes(f.key) || f.services.some(k => (LEGACY_SERVICE_KEYS as readonly string[]).includes(k));
    if (!legacy || (f.archived && !f.actif)) return f;
    archivedFormules.push(f.key); return { ...f, actif: false, archived: true };
  });
  return { catalogue: { ...c, services, formules }, archivedServices, archivedFormules };
}

// ───────────────────────────── Validation (tout ce que l'administration envoie passe ici) ─────────────────────────────
const SLUG = /^[a-z][a-z0-9_]{1,29}$/;
const OPT_VALUE = /^[a-z0-9][a-z0-9_.:-]{0,29}$/i;
const RESERVED = new Set(["marque", "message", "formule", "budget", "website", "name", "email", "lang", "details", "service", "withLogo", "_proto_"]);
const ROLE_KIND: Record<QRole, QKind> = { duree: "slider", resolution: "select", format: "select" };

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
function lt(v: unknown, max: number, path: string, errors: string[], required = true): L | null {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const fr = str(o["fr"], max), en = str(o["en"], max);
  if (!fr) { if (required) errors.push(`${path} : le texte français est obligatoire.`); return null; }
  return en ? { fr, en } : { fr };
}

export type CatalogueResult = { ok: true; catalogue: Catalogue } | { ok: false; errors: string[] };

export function sanitizeCatalogue(raw: unknown): CatalogueResult {
  const errors: string[] = [];
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawServices = Array.isArray(r["services"]) ? r["services"] : [];
  const rawFormules = Array.isArray(r["formules"]) ? r["formules"] : [];
  if (!rawServices.length) errors.push("Le catalogue doit contenir au moins un service.");
  if (rawServices.length > 12) errors.push("12 services maximum.");
  if (rawFormules.length > 20) errors.push("20 formules maximum.");

  const services: ServiceCfg[] = [];
  const seenS = new Set<string>();
  rawServices.slice(0, 12).forEach((sv, i) => {
    const o = (sv && typeof sv === "object" ? sv : {}) as Record<string, unknown>;
    const key = typeof o["key"] === "string" ? o["key"] : "";
    const at = `Service #${i + 1}${key ? ` (${key})` : ""}`;
    if (!SLUG.test(key)) { errors.push(`${at} : identifiant invalide (lettres minuscules, chiffres et _ ; 2 à 30 caractères, commence par une lettre).`); return; }
    if (seenS.has(key)) { errors.push(`${at} : identifiant en double.`); return; }
    seenS.add(key);
    const nom = lt(o["nom"], 60, `${at} nom`, errors);
    const description = lt(o["description"], 400, `${at} description`, errors, false) ?? { fr: "" };
    const points = (Array.isArray(o["points"]) ? o["points"] : []).slice(0, 6).map((p, j) => lt(p, 140, `${at} point ${j + 1}`, errors, false)).filter((x): x is L => !!x);
    const icon = (ICONS as readonly string[]).includes(String(o["icon"])) ? (o["icon"] as IconKey) : "sparkles";
    const ticketCategory = TICKET_KEY.test(String(o["ticketCategory"])) ? String(o["ticketCategory"]) : "devis";

    const questions: QuestionCfg[] = [];
    const seenQ = new Set<string>(), seenRole = new Set<string>();
    (Array.isArray(o["questions"]) ? o["questions"] : []).slice(0, 15).forEach((qq, j) => {
      const qo = (qq && typeof qq === "object" ? qq : {}) as Record<string, unknown>;
      const name = typeof qo["name"] === "string" ? qo["name"] : "";
      const qat = `${at}, question #${j + 1}${name ? ` (${name})` : ""}`;
      if (!SLUG.test(name) || RESERVED.has(name)) { errors.push(`${qat} : identifiant invalide ou réservé.`); return; }
      if (seenQ.has(name)) { errors.push(`${qat} : identifiant en double.`); return; }
      seenQ.add(name);
      const kind = (["text", "long", "select", "slider"] as const).find(k => k === qo["kind"]);
      if (!kind) { errors.push(`${qat} : type inconnu.`); return; }
      const label = lt(qo["label"], 80, `${qat} libellé`, errors);
      if (!label) return;
      const placeholder = lt(qo["placeholder"], 120, `${qat} aide`, errors, false) ?? undefined;
      const qc: QuestionCfg = { name, label, kind, required: qo["required"] === true, ...(placeholder ? { placeholder } : {}) };
      if (kind === "select") {
        const opts = (Array.isArray(qo["options"]) ? qo["options"] : []).slice(0, 12);
        const seenO = new Set<string>(); const options: QOption[] = [];
        opts.forEach((oo, k) => {
          const oc = (oo && typeof oo === "object" ? oo : {}) as Record<string, unknown>;
          const v = typeof oc["value"] === "string" ? oc["value"] : "";
          if (!OPT_VALUE.test(v) || seenO.has(v)) { errors.push(`${qat} : option ${k + 1} invalide ou en double.`); return; }
          const l = lt(oc["label"], 60, `${qat} option ${k + 1}`, errors); if (!l) return;
          seenO.add(v); options.push({ value: v, label: l });
        });
        if (options.length < 2) errors.push(`${qat} : une liste doit proposer au moins 2 options.`);
        qc.options = options;
        const d = str(qo["default"], 30); if (d && seenO.has(d)) qc.default = d;
      }
      if (kind === "slider") {
        const s = (qo["slider"] && typeof qo["slider"] === "object" ? qo["slider"] : {}) as Record<string, unknown>;
        const min = Number(s["min"]), max = Number(s["max"]), step = Number(s["step"]), def = Number(s["default"]);
        const ok = [min, max, step, def].every(Number.isInteger) && min >= 0 && max <= 999 && max > min && step > 0 && (max - min) % step === 0 && def >= min && def <= max && (def - min) % step === 0;
        if (!ok) { errors.push(`${qat} : curseur invalide (min < max, pas > 0, valeur de départ sur un cran).`); return; }
        qc.slider = { min, max, step, default: def }; qc.default = String(def);
      }
      const role = (["duree", "resolution", "format"] as const).find(x => x === qo["role"]);
      if (role) {
        if (ROLE_KIND[role] !== kind) errors.push(`${qat} : le rôle « ${role} » exige une question de type ${ROLE_KIND[role] === "slider" ? "curseur" : "liste"}.`);
        else if (seenRole.has(role)) errors.push(`${at} : un seul rôle « ${role} » par service.`);
        else { seenRole.add(role); qc.role = role; }
      }
      const skip = (Array.isArray(qo["skipIfServices"]) ? qo["skipIfServices"] : []).filter((x): x is string => typeof x === "string" && SLUG.test(x)).slice(0, 5);
      if (skip.length) qc.skipIfServices = skip;
      questions.push(qc);
    });
    const projectFields: ProjectField[] | undefined = Array.isArray(o["projectFields"]) ? (() => {
      const seen = new Set<string>(); const out: ProjectField[] = [];
      (o["projectFields"] as unknown[]).slice(0, 12).forEach((x, j) => {
        const po = (x && typeof x === "object" ? x : {}) as Record<string, unknown>; const name = typeof po["name"] === "string" ? po["name"] : "";
        const pat = `${at}, champ de projet #${j + 1}${name ? ` (${name})` : ""}`;
        if (!SLUG.test(name) || seen.has(name)) { errors.push(`${pat} : identifiant invalide ou en double.`); return; }
        const label = lt(po["label"], 60, `${pat} libellé`, errors); if (!label) return;
        seen.add(name); out.push({ name, label, kind: po["kind"] === "long" ? "long" : "text" });
      });
      return out;
    })() : undefined;
    const categorieIds = [...new Set((Array.isArray(o["categorieIds"]) ? o["categorieIds"] : []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 40))].slice(0, 30);
    if (!nom) return;
    services.push({ key, nom, description, points, icon, actif: o["actif"] !== false, ...(o["archived"] === true ? { archived: true } : {}), ordre: i, requiresBrand: o["requiresBrand"] === true, ticketCategory, aiNotice: o["aiNotice"] === true, questions, ...(projectFields ? { projectFields } : {}), ...(categorieIds.length ? { categorieIds } : {}) });
  });

  const formules: FormuleCfg[] = [];
  const seenF = new Set<string>();
  rawFormules.slice(0, 20).forEach((fv, i) => {
    const o = (fv && typeof fv === "object" ? fv : {}) as Record<string, unknown>;
    const key = typeof o["key"] === "string" ? o["key"] : "";
    const at = `Formule #${i + 1}${key ? ` (${key})` : ""}`;
    if (!SLUG.test(key)) { errors.push(`${at} : identifiant invalide.`); return; }
    if (seenF.has(key)) { errors.push(`${at} : identifiant en double.`); return; }
    seenF.add(key);
    const nom = lt(o["nom"], 60, `${at} nom`, errors);
    const description = lt(o["description"], 300, `${at} description`, errors, false) ?? { fr: "" };
    const svc = [...new Set((Array.isArray(o["services"]) ? o["services"] : []).filter((x): x is string => typeof x === "string"))];
    if (svc.length < 1 || svc.length > 3) errors.push(`${at} : une formule regroupe 1 à 3 services.`);
    for (const s of svc) if (!seenS.has(s)) errors.push(`${at} : le service « ${s} » n'existe pas.`);
    if (nom) formules.push({ key, nom, description, services: svc.slice(0, 3), actif: o["actif"] !== false, ...(o["archived"] === true ? { archived: true } : {}), ordre: i });
  });

  // une catégorie de l'ancien catalogue ne peut être rattachée qu'à UN service
  const owner = new Map<string, string>();
  for (const s of services) for (const id of s.categorieIds ?? []) {
    if (owner.has(id)) errors.push(`La catégorie « ${id} » est rattachée aux services « ${owner.get(id)} » et « ${s.key} » : un seul service par catégorie.`);
    else owner.set(id, s.key);
  }
  if (!errors.length) {
    if (!services.some(s => s.actif && !s.archived)) errors.push("Au moins un service doit rester actif (non archivé).");
    const cat = { services, formules };
    if (!availableFormules(cat).length) errors.push("Au moins une formule active, composée uniquement de services actifs, doit rester disponible.");
  }
  const categoriesLibres = [...new Set((Array.isArray(r["categoriesLibres"]) ? r["categoriesLibres"] : []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 40))].slice(0, 60);
  return errors.length ? { ok: false, errors } : { ok: true, catalogue: { services, formules, ...(categoriesLibres.length ? { categoriesLibres } : {}) } };
}

// ───────────────────────────── Lecture : services et formules disponibles ─────────────────────────────
export const activeServices = (c: Catalogue): ServiceCfg[] => c.services.filter(s => s.actif && !s.archived).sort((a, b) => a.ordre - b.ordre);

/** Formule disponible = active ET tous ses services existent et sont actifs. */
export function availableFormules(c: Catalogue): FormuleCfg[] {
  const active = new Set(c.services.filter(s => s.actif && !s.archived).map(s => s.key));
  return c.formules.filter(f => f.actif && !f.archived && f.services.length > 0 && f.services.every(s => active.has(s))).sort((a, b) => a.ordre - b.ordre);
}

/** Questions d'une formule : celles de ses services, sans doublon (même identifiant = une seule fois), moins celles masquées par un autre service. */
export function questionsFor(c: Catalogue, f: FormuleCfg): QuestionCfg[] {
  const seen = new Set<string>(), out: QuestionCfg[] = [];
  for (const sk of f.services) {
    const sv = c.services.find(s => s.key === sk); if (!sv) continue;
    for (const qq of sv.questions) {
      if (qq.skipIfServices?.some(x => f.services.includes(x))) continue;
      if (!seen.has(qq.name)) { seen.add(qq.name); out.push(qq); }
    }
  }
  return out;
}
export const formuleRequiresBrand = (c: Catalogue, f: FormuleCfg): boolean => f.services.some(s => c.services.find(x => x.key === s)?.requiresBrand);
export const formuleTicketCategory = (c: Catalogue, f: FormuleCfg): TicketCat => c.services.find(s => s.key === f.services[0])?.ticketCategory ?? "devis";

/** Valeurs de départ d'une formule (curseur, listes avec valeur par défaut). */
export function defaultDetails(c: Catalogue, f: FormuleCfg): Record<string, string> {
  const out: Record<string, string> = {};
  for (const qq of questionsFor(c, f)) if (qq.default) out[qq.name] = qq.default;
  return out;
}

/** Anciens clients du site (avant le catalogue) : service + case « avec logo ». */
export function legacyFormuleKey(service: unknown, withLogo: unknown): string {
  const logo = withLogo === true || withLogo === "true";
  if (service === "montage") return "montage";
  if (service === "logo") return "logo";
  if (service === "discord") return logo ? "discord_logo" : "discord";
  return logo ? "pub_logo" : "pub";
}

// ───────────────────────────── Demande : validation côté serveur + instantané ─────────────────────────────
export interface RequestLine { label: string; value: string }
export interface SiteRequest {
  formule: string; label: string; services: string[]; serviceLabels: string[]; ticketCategory: TicketCat;
  marque: string | null; details: Record<string, string>;
  /** réponses lisibles (libellés FR figés au moment de la demande : l'historique ne dépend plus du catalogue) */
  lines: RequestLine[];
  message: string | null; budget: string | null;
  /** résolution + format, ex. « 720p · 16:9 (paysage) » */
  format: string | null;
  /** durée souhaitée, ex. « 20 s » — préférence, jamais une promesse */
  duree: string | null;
  /** true = ancien formulaire (sans questions détaillées) */
  legacy: boolean;
  /** prestation détaillée du catalogue choisie par le client (facultatif) : instantané du nom au moment de la demande */
  prestation?: { id: string; nom: string; nomEn?: string; tarif?: { fr: string; en?: string } | null; delai?: string | null; options?: { id: string; nom: string; nomEn?: string; prix?: string }[] } | null;
}
export type ParseResult =
  | { ok: true; req: SiteRequest }
  | { ok: false; code: "invalid_formule" | "missing_fields"; missing: string[] };

const clean = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export function normalizeSiteRequest(b: Record<string, unknown>, c: Catalogue = DEFAULT_CATALOGUE): ParseResult {
  const key = b["formule"] !== undefined ? b["formule"] : legacyFormuleKey(b["service"], b["withLogo"]);
  const f = typeof key === "string" ? availableFormules(c).find(x => x.key === key) : undefined;
  if (!f) return { ok: false, code: "invalid_formule", missing: ["formule"] };

  const legacy = b["details"] === undefined || b["details"] === null || typeof b["details"] !== "object";
  const raw = (legacy ? {} : b["details"]) as Record<string, unknown>;
  const qs = questionsFor(c, f);
  const details: Record<string, string> = {}, lines: RequestLine[] = [], missing: string[] = [];
  const labelOf = (qq: QuestionCfg, v: string): string => (qq.kind === "select" ? qq.options?.find(o => o.value === v)?.label.fr ?? v : qq.kind === "slider" ? `${v} secondes` : v);

  for (const qq of qs) {
    let v = clean(raw[qq.name], qq.kind === "long" ? 1000 : 200);
    if (v && qq.kind === "select" && !qq.options?.some(o => o.value === v)) v = null;     // valeur inconnue → ignorée
    if (v && qq.kind === "slider") {                                                      // curseur : entier canonique, dans les bornes, sur un cran
      const n = Number(v), s = qq.slider!;
      v = String(n) === v && n >= s.min && n <= s.max && (n - s.min) % s.step === 0 ? v : null;
    }
    if (v) { details[qq.name] = v; lines.push({ label: qq.label.fr, value: labelOf(qq, v) }); }
    else if (qq.required && !legacy) missing.push(qq.name);
  }
  const marque = clean(b["marque"], 120);
  if (!legacy && formuleRequiresBrand(c, f) && !marque) missing.push("marque");
  const message = clean(b["message"], 3000);
  if (legacy && (!message || message.length < 10)) missing.push("message");
  if (missing.length) return { ok: false, code: "missing_fields", missing };

  const byRole = (role: QRole) => { const qq = qs.find(x => x.role === role); const v = qq && details[qq.name]; return qq && v ? { qq, v } : null; };
  const dur = byRole("duree"), res = byRole("resolution"), fmt = byRole("format");
  const format = [res && labelOf(res.qq, res.v), fmt && labelOf(fmt.qq, fmt.v)].filter(Boolean).join(" · ") || null;
  return {
    ok: true,
    req: {
      formule: f.key, label: f.nom.fr, services: f.services, serviceLabels: f.services.map(s => c.services.find(x => x.key === s)?.nom.fr ?? s),
      ticketCategory: formuleTicketCategory(c, f), marque, details, lines, message, budget: clean(b["budget"], 80),
      format, duree: dur ? `${dur.v} s` : null, legacy,
    },
  };
}

/** Texte lisible (français) d'une demande : description en base, notification Discord et e-mail du studio. */
/** Lignes « Prestation » / « Options choisies » ajoutées à l'instantané (ticket Discord, e-mails, administration). */
export function prestationLines(r: Pick<SiteRequest, "prestation">): RequestLine[] {
  if (!r.prestation) return [];
  const o = r.prestation.options ?? [];
  return [{ label: "Prestation", value: r.prestation.nom }, ...(r.prestation.tarif ? [{ label: "Tarif indicatif", value: r.prestation.tarif.fr }] : []), ...(o.length ? [{ label: "Options choisies", value: o.map(x => `${x.nom}${x.prix ? ` (${x.prix})` : ""}`).join(", ") }] : [])];
}
export function describeRequest(r: SiteRequest): string {
  const out: string[] = [`Formule : ${r.label}`];
  if (r.prestation) out.push(`Prestation : ${r.prestation.nom}`);
  if (r.prestation?.options?.length) out.push(`Options choisies : ${r.prestation.options.map(o => `${o.nom}${o.prix ? ` (${o.prix})` : ""}`).join(", ")}`);
  if (r.marque) out.push(`Marque / projet : ${r.marque}`);
  for (const l of r.lines) out.push(`${l.label} : ${l.value}`);
  if (r.duree || r.format) out.push(`Note : ${PREFERENCES_NOTE}`);
  if (r.message) out.push(`${r.legacy ? "Message" : "Précisions"} : ${r.message}`);
  return out.join("\n").slice(0, 3000);
}

/**
 * Champs du ticket Discord depuis l'INSTANTANÉ d'une demande (indépendant du catalogue actuel) :
 * formule, pseudo, projet, durée · résolution · format souhaités, et le détail de toutes les réponses.
 */
export function ticketDataFromSnapshot(s: { label?: string | null; marque?: string | null; demandeur?: string | null; duree?: string | null; format?: string | null; lines?: RequestLine[] | null; fallbackText?: string | null }): Record<string, string> {
  const out: Record<string, string> = {};
  const set = (k: string, v: string | null | undefined) => { if (v && v.trim()) out[k] = v.trim().slice(0, 1000); };
  set("formule", s.label); set("pseudo", s.demandeur); set("nom_projet", s.marque);
  set("format_duree", [s.duree, s.format].filter(Boolean).join(" · "));
  set("description", s.lines?.length ? s.lines.map(l => `${l.label} : ${l.value}`).join("\n") : s.fallbackText);
  return out;
}

// ───────────────────────────── Rattachement de l'ancien catalogue (catégories de prestations) aux services ─────────────────────────────
// Ancien système : ServiceCategorie → Prestation (tarif, options, conditions…). Nouveau : Service → (catégories) → prestations.
// AUCUNE donnée n'est modifiée ni supprimée : le rattachement est calculé (nom) ou enregistré dans le catalogue (categorieIds).
export interface CatLite { id: string; nom: string }
/** Catégories créées d'office par l'ancienne version du bot : toutes concernaient la publicité vidéo. */
export const LEGACY_PUB_CATEGORY_NAMES = [
  "Publicités vidéo pour produits", "Publicités de marque", "Vidéos promotionnelles", "Concepts publicitaires créatifs", "Formats publicitaires réseaux sociaux",
];
const norm = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export interface CategoryAssignment {
  /** clé du service → catégories qui lui appartiennent (rattachement enregistré + automatique) */
  byService: Record<string, string[]>;
  /** catégorie → service (null = non rattachée) */
  serviceOf: Record<string, string | null>;
  /** catégories sans service : restent visibles (compatibilité), à rattacher depuis l'administration */
  orphans: string[];
  /** rattachements déduits du nom (non enregistrés) : catégorie → service */
  auto: Record<string, string>;
}
export function assignCategories(c: Catalogue, cats: readonly CatLite[]): CategoryAssignment {
  const byService: Record<string, string[]> = Object.fromEntries(c.services.map(s => [s.key, [] as string[]]));
  const serviceOf: Record<string, string | null> = {};
  const auto: Record<string, string> = {};
  const known = new Set(cats.map(x => x.id));
  for (const s of c.services) for (const id of s.categorieIds ?? []) {
    if (!known.has(id) || id in serviceOf) continue;          // catégorie supprimée depuis : ignorée
    serviceOf[id] = s.key; byService[s.key]!.push(id);
  }
  const legacy = new Set(LEGACY_PUB_CATEGORY_NAMES.map(norm));
  const libres = new Set(c.categoriesLibres ?? []);
  for (const cat of cats) {
    if (cat.id in serviceOf) continue;
    if (libres.has(cat.id)) { serviceOf[cat.id] = null; continue; }      // laissée sans service volontairement
    const n = norm(cat.nom);
    const byName = c.services.find(s => norm(s.nom.fr) === n || (s.nom.en && norm(s.nom.en) === n));
    const key = byName?.key ?? (legacy.has(n) && c.services.some(s => s.key === "pub") ? "pub" : null);
    serviceOf[cat.id] = key;
    if (key) { byService[key]!.push(cat.id); auto[cat.id] = key; }
  }
  return { byService, serviceOf, orphans: cats.filter(x => !serviceOf[x.id]).map(x => x.id), auto };
}
/** Une catégorie est proposée seulement si son service est actif ; une catégorie sans service reste visible (compatibilité). */
export function categoryAvailable(c: Catalogue, a: CategoryAssignment, catId: string | null): boolean {
  if (!catId) return true;
  const key = a.serviceOf[catId];
  if (!key) return true;
  const sv = c.services.find(s => s.key === key); return sv?.actif === true && !sv.archived;
}

/** Rattache une catégorie à un service, ou la laisse sans service (null). Une catégorie n'appartient qu'à UN service. Ne modifie pas l'original. */
export function setCategoryService(c: Catalogue, catId: string, serviceKey: string | null): Catalogue {
  const libres = new Set(c.categoriesLibres ?? []);
  libres.delete(catId);
  if (!serviceKey) libres.add(catId);
  return {
    ...c,
    services: c.services.map(s => {
      const rest = (s.categorieIds ?? []).filter(x => x !== catId);
      const ids = s.key === serviceKey ? [...rest, catId] : rest;
      const { categorieIds: _old, ...base } = s;
      return ids.length ? { ...base, categorieIds: ids } : base;
    }),
    ...(libres.size ? { categoriesLibres: [...libres] } : { categoriesLibres: undefined }),
  };
}
/** Enregistre dans le catalogue les rattachements déduits du nom (idempotent ; ne retire jamais rien). */
export function persistAutoAssignments(c: Catalogue, auto: Record<string, string>): Catalogue {
  let out = c;
  for (const [catId, key] of Object.entries(auto)) if (!out.services.some(s => s.categorieIds?.includes(catId))) out = setCategoryService(out, catId, key);
  return out;
}
