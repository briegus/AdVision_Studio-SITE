// ═══════════════════════════════════════════════════════════════════════════════
// studio/annonceTemplates.ts — Bibliothèque de modèles d'annonces (module PUR : aucune dépendance Discord/Prisma → testable)
//
// Un modèle = textes rédigés + champs à personnaliser. Les valeurs d'exemple sont des DONNÉES DE DÉMONSTRATION (jamais des faits réels).
// Syntaxe : {champ} dans le titre ou le corps. Une ligne contenant un champ FACULTATIF vide est supprimée ; un champ OBLIGATOIRE vide
// fait échouer le rendu (rien ne part avec un trou). Aucun emoji : la mise en forme reste sobre (noir / blanc / argent).
// Statut : bibliothèque PRÊTE, non branchée sur /annonce tant que le compte central n'a pas validé le schéma (voir AUDIT-…md).
// ═══════════════════════════════════════════════════════════════════════════════


// ═════ fusionné depuis src/studio/diffusionPlan.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/diffusionPlan.ts — PROTOTYPE ISOLÉ (module pur) : planification de la diffusion Discord des annonces et, plus tard, des News
//
// État : NON BRANCHÉ. Aucune table, aucun appel Discord, aucun accès base. Il décrit la logique qui sera utilisée quand le compte central
// aura validé le schéma (voir DOCS-NEWS-ET-CHANGEMENTS-A-VALIDER.md). Tant que NEWS_SYNC_ENABLED est faux, rien ne l'appelle.
// Règles : jamais deux messages pour le même (contenu, salon) ; une modification met à jour le message existant ; un contenu archivé ou
// retiré est retiré de Discord ; un échec est retenté avec délai croissant puis abandonné ; un brouillon ou une publication future n'est jamais diffusé.
// ═══════════════════════════════════════════════════════════════════════════════
export const NEWS_SYNC_ENABLED = false as const;

export type SourceKind = "annonce" | "news";
export type SourceStatut = "brouillon" | "programmee" | "publiee" | "archivee";
export interface SourceItem {
  id: string; kind: SourceKind; statut: SourceStatut; categorie: string;
  titre: string; contenu: string; lien: string | null; imageUrl: string | null; publieLe: Date | null;
}
export interface DiffusionRecord {
  itemId: string; salonId: string; messageId: string | null;
  statut: "ok" | "echec" | "retire"; contentHash: string; tentatives: number; prochaineTentative: Date | null;
}
export type Routing = (item: SourceItem) => string[];     // salons cibles d'un contenu (selon sa catégorie) : issu des réglages administrables depuis le site
export type PlanAction =
  | { type: "create"; itemId: string; salonId: string; hash: string }
  | { type: "update"; itemId: string; salonId: string; messageId: string; hash: string }
  | { type: "retire"; itemId: string; salonId: string; messageId: string }
  | { type: "skip"; itemId: string; salonId: string | null; reason: string };

export const MAX_TENTATIVES = 5;
/** Délai avant la nouvelle tentative n (1 = première reprise) : 5 min, 10, 20, 40… plafonné à 6 h. */
export const backoffMs = (n: number): number => Math.min(5 * 60_000 * 2 ** Math.max(0, n - 1), 6 * 3_600_000);

/** Empreinte stable (FNV-1a 32 bits) du contenu diffusé : change si et seulement si le message Discord doit changer. */
export function contentHash(i: Pick<SourceItem, "titre" | "contenu" | "lien" | "imageUrl" | "categorie">): string {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify([i.titre, i.contenu, i.lien, i.imageUrl, i.categorie])) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

export function planDiffusion(items: SourceItem[], records: DiffusionRecord[], routing: Routing, now: Date, maxTentatives = MAX_TENTATIVES): PlanAction[] {
  const out: PlanAction[] = [];
  const rec = new Map(records.map(r => [`${r.itemId}|${r.salonId}`, r]));
  const handled = new Set<string>();
  for (const it of items) {
    const hash = contentHash(it);
    const visible = it.statut === "publiee" && (!it.publieLe || it.publieLe.getTime() <= now.getTime());
    const salons = [...new Set(routing(it))];
    const targets = new Set(salons);
    // retrait : contenu archivé / dépublié → retirer des salons où il a été diffusé (même si le routage a changé depuis)
    for (const r of records.filter(x => x.itemId === it.id)) targets.add(r.salonId);
    for (const salonId of targets) {
      const key = `${it.id}|${salonId}`; handled.add(key);
      const r = rec.get(key);
      if (!visible) {
        if (r?.statut === "ok" && r.messageId && (it.statut === "archivee" || it.statut === "brouillon")) out.push({ type: "retire", itemId: it.id, salonId, messageId: r.messageId });
        else out.push({ type: "skip", itemId: it.id, salonId, reason: it.statut === "programmee" || it.statut === "publiee" ? "publication future" : r?.statut === "retire" ? "déjà retiré" : "non publié" });
        continue;
      }
      if (!salons.includes(salonId)) {   // le routage ne vise plus ce salon
        out.push(r?.statut === "ok" && r.messageId ? { type: "retire", itemId: it.id, salonId, messageId: r.messageId } : { type: "skip", itemId: it.id, salonId, reason: "salon non ciblé" });
        continue;
      }
      if (!r || r.statut === "retire") { out.push({ type: "create", itemId: it.id, salonId, hash }); continue; }
      if (r.statut === "ok") {
        out.push(r.contentHash !== hash && r.messageId ? { type: "update", itemId: it.id, salonId, messageId: r.messageId, hash } : { type: "skip", itemId: it.id, salonId, reason: "à jour" });
        continue;
      }
      // échec : reprise si le délai est écoulé et si le plafond n'est pas atteint
      if (r.tentatives >= maxTentatives) out.push({ type: "skip", itemId: it.id, salonId, reason: "abandonné après trop d'échecs" });
      else if (r.prochaineTentative && r.prochaineTentative.getTime() > now.getTime()) out.push({ type: "skip", itemId: it.id, salonId, reason: "reprise différée" });
      else out.push(r.messageId ? { type: "update", itemId: it.id, salonId, messageId: r.messageId, hash } : { type: "create", itemId: it.id, salonId, hash });
    }
  }
  // enregistrements dont le contenu source a disparu (supprimé côté site) : retrait Discord
  const ids = new Set(items.map(i => i.id));
  for (const r of records) if (!ids.has(r.itemId) && r.statut === "ok" && r.messageId && !handled.has(`${r.itemId}|${r.salonId}`)) out.push({ type: "retire", itemId: r.itemId, salonId: r.salonId, messageId: r.messageId });
  return out;
}
// ═════ fin de la fusion ═════

export type Portee = "discord" | "site" | "studio_ai" | "bot";
export interface TemplateField { key: string; label: string; required: boolean; example: string; help?: string }
export interface AnnonceTemplate {
  key: string; categorie: string; portee: Portee; recommended: boolean; archived: boolean;
  usage: string; titre: string; corps: string; fields: TemplateField[]; lienLabel: string;
}

export const SIGNATURE = "L'équipe AdVision Studio";
const sig: TemplateField = { key: "signature", label: "Signature", required: false, example: SIGNATURE };
const f = (key: string, label: string, example: string, required = true, help?: string): TemplateField => ({ key, label, required, example, ...(help ? { help } : {}) });
const T = (t: Omit<AnnonceTemplate, "archived" | "lienLabel"> & { lienLabel?: string }): AnnonceTemplate => ({ archived: false, lienLabel: "En savoir plus", ...t, fields: [...t.fields, sig] });

export const TEMPLATES: AnnonceTemplate[] = [
  T({ key: "officielle", categorie: "Annonce officielle", portee: "discord", recommended: true,
    usage: "Communication générale de l'équipe : décision, changement d'organisation, message de direction.",
    titre: "{sujet}",
    corps: "{message}\n\n{details}\n\nPour toute question, ouvrez un ticket depuis le panel du serveur.\n\n{signature}",
    fields: [f("sujet", "Sujet", "Nouvelle organisation du support"), f("message", "Message principal", "À partir de lundi, les demandes sont traitées dans l'ordre d'arrivée, avec un accusé de réception sous 24 h ouvrées."), f("details", "Précisions", "", false)] }),

  T({ key: "nouveaute", categorie: "Nouveauté", portee: "discord", recommended: true,
    usage: "Présenter une nouvelle prestation, une nouvelle option ou une nouvelle fonctionnalité.",
    titre: "Nouveau : {nom}",
    corps: "{nom} est désormais disponible.\n\n{description}\n\nCe que cela change pour vous : {benefice}\n\n{conditions}\n\n{signature}",
    fields: [f("nom", "Nom", "Option sous-titres multilingues"), f("description", "Description", "Vos vidéos peuvent être livrées avec des sous-titres en plusieurs langues."), f("benefice", "Bénéfice concret", "une diffusion plus large sans second montage."), f("conditions", "Conditions ou limites", "Tarif et délai confirmés sur devis.", false)] }),

  T({ key: "mise_a_jour", categorie: "Mise à jour", portee: "discord", recommended: false,
    usage: "Informer d'une évolution d'un service existant (changement d'une formule, d'un délai, d'une procédure).",
    titre: "Mise à jour : {sujet}",
    corps: "{sujet} évolue.\n\nAvant : {avant}\nMaintenant : {apres}\n\n{impact}\n\n{signature}",
    fields: [f("sujet", "Sujet", "Procédure de validation des maquettes"), f("avant", "Avant", "Validation par message privé."), f("apres", "Maintenant", "Validation directement dans le ticket du projet."), f("impact", "Impact pour les clients en cours", "Les projets déjà ouverts ne sont pas concernés.", false)] }),

  T({ key: "maintenance", categorie: "Maintenance", portee: "discord", recommended: true,
    usage: "Interruption planifiée d'un service (site, bot, panels).",
    titre: "Maintenance programmée : {service}",
    corps: "{service} sera indisponible ou ralenti le {date}, de {debut} à {fin} (heure de Paris).\n\nPendant ce créneau : {impact}\n\n{alternative}\n\nNous vous tiendrons informés de la fin de l'intervention.\n\n{signature}",
    fields: [f("service", "Service concerné", "Le site AdVision Studio"), f("date", "Date", "samedi 12 décembre"), f("debut", "Début", "02 h 00"), f("fin", "Fin estimée", "04 h 00"), f("impact", "Impact", "les demandes de devis ne pourront pas être envoyées."), f("alternative", "Alternative", "Vous pouvez ouvrir un ticket sur Discord.", false)] }),

  T({ key: "information_importante", categorie: "Information importante", portee: "discord", recommended: true,
    usage: "Information devant être lue par tous (changement de règles, sécurité, échéance). À utiliser avec parcimonie.",
    titre: "Information importante : {sujet}",
    corps: "{message}\n\nAction attendue de votre part : {action}\n\nÉchéance : {echeance}\n\n{signature}",
    fields: [f("sujet", "Sujet", "Vérification des comptes"), f("message", "Message", "Nous renforçons la vérification des demandes pour protéger nos clients."), f("action", "Action attendue", "aucune pour la plupart des membres."), f("echeance", "Échéance", "", false)] }),

  T({ key: "disponibilite", categorie: "Disponibilité des services", portee: "discord", recommended: true,
    usage: "Indiquer l'ouverture, la pause ou la reprise des prises de commandes, ou une capacité limitée.",
    titre: "Disponibilité : {etat}",
    corps: "{etat}.\n\n{detail}\n\nPériode concernée : {periode}\n\nLes demandes envoyées pendant cette période sont conservées et traitées dès que possible.\n\n{signature}",
    fields: [f("etat", "État", "Prise de commandes en pause pour le montage vidéo"), f("detail", "Détail", "L'équipe termine les projets en cours avant d'en accepter de nouveaux."), f("periode", "Période", "du 14 au 21 décembre")] }),

  T({ key: "promotion", categorie: "Promotion", portee: "discord", recommended: false,
    usage: "Offre commerciale RÉELLE et validée. Ne jamais publier sans tarif, conditions et dates confirmés.",
    titre: "Offre : {offre}",
    corps: "{offre}\n\n{description}\n\nConditions : {conditions}\nValable : {validite}\n\nPour en profiter, ouvrez un ticket en mentionnant l'offre.\n\n{signature}",
    fields: [f("offre", "Intitulé de l'offre", "[DÉMO] Offre à définir"), f("description", "Description", "[DÉMO] Décrire précisément ce qui est inclus."), f("conditions", "Conditions", "[DÉMO] À compléter avec les conditions validées."), f("validite", "Période de validité", "[DÉMO] du JJ/MM au JJ/MM")] }),

  T({ key: "evenement", categorie: "Événement", portee: "discord", recommended: false,
    usage: "Annoncer un événement communautaire ou professionnel (live, atelier, questions-réponses).",
    titre: "{nom}",
    corps: "{description}\n\nDate : {date}\nHeure : {heure} (heure de Paris)\nLieu : {lieu}\n\n{inscription}\n\n{signature}",
    fields: [f("nom", "Nom de l'événement", "Questions-réponses avec l'équipe"), f("description", "Description", "Posez vos questions sur le montage vidéo et la création de serveurs Discord."), f("date", "Date", "vendredi 18 décembre"), f("heure", "Heure", "19 h 00"), f("lieu", "Lieu", "salon vocal Événements"), f("inscription", "Modalités d'inscription", "Aucune inscription nécessaire.", false)] }),

  T({ key: "recrutement", categorie: "Recrutement", portee: "discord", recommended: false,
    usage: "Ouvrir un recrutement. Ne pas promettre de rémunération ou de délai de réponse non confirmés.",
    titre: "Recrutement : {poste}",
    corps: "AdVision Studio recherche : {poste}.\n\nMissions : {missions}\nProfil : {profil}\n\n{conditions}\n\nPour candidater, ouvrez un ticket Recrutement et présentez votre expérience.\n\n{signature}",
    fields: [f("poste", "Poste", "Monteur vidéo"), f("missions", "Missions", "réalisation de montages pour des marques et des créateurs."), f("profil", "Profil recherché", "maîtrise d'un logiciel de montage, portfolio, disponibilité régulière."), f("conditions", "Conditions", "", false)] }),

  T({ key: "incident", categorie: "Incident technique", portee: "discord", recommended: true,
    usage: "Signaler un dysfonctionnement en cours. Ne pas donner de cause ni d'heure de résolution non confirmées.",
    titre: "Incident en cours : {service}",
    corps: "Nous rencontrons un problème sur {service}.\n\nConstat : {constat}\nImpact : {impact}\nDepuis : {depuis}\n\nL'équipe technique analyse la situation. Prochaine information : {prochain_point}\n\n{signature}",
    fields: [f("service", "Service", "le panel de commande"), f("constat", "Constat", "les boutons ne répondent pas."), f("impact", "Impact", "les commandes doivent passer par un ticket."), f("depuis", "Depuis", "14 h 30"), f("prochain_point", "Prochaine information", "d'ici 1 heure.")] }),

  T({ key: "retablissement", categorie: "Rétablissement d'un service", portee: "discord", recommended: true,
    usage: "Clore un incident ou une maintenance une fois le service réellement revenu à la normale.",
    titre: "Service rétabli : {service}",
    corps: "{service} fonctionne de nouveau normalement depuis {heure}.\n\nRésumé : {resume}\n\n{suites}\n\nMerci de votre patience.\n\n{signature}",
    fields: [f("service", "Service", "le panel de commande"), f("heure", "Heure de rétablissement", "16 h 10"), f("resume", "Résumé", "le problème est corrigé."), f("suites", "Suites éventuelles", "Si vous avez fait une demande pendant l'incident, vérifiez qu'elle apparaît dans votre ticket.", false)] }),

  T({ key: "partenariat", categorie: "Partenariat", portee: "discord", recommended: false,
    usage: "Annoncer un partenariat CONFIRMÉ avec l'accord écrit du partenaire.",
    titre: "Partenariat : {partenaire}",
    corps: "AdVision Studio s'associe à {partenaire}.\n\n{presentation}\n\nCe partenariat permet : {apport}\n\n{signature}",
    lienLabel: "Découvrir le partenaire",
    fields: [f("partenaire", "Partenaire", "[DÉMO] Nom du partenaire"), f("presentation", "Présentation", "[DÉMO] Présentation validée par le partenaire."), f("apport", "Ce que cela apporte", "[DÉMO] Bénéfice concret et confirmé.")] }),

  T({ key: "bilan", categorie: "Bilan et récapitulatif", portee: "discord", recommended: false,
    usage: "Récapitulatif d'une période (mois, trimestre). N'inclure que des chiffres vérifiés.",
    titre: "Bilan : {periode}",
    corps: "Voici le récapitulatif de {periode}.\n\n{points}\n\nProchaines étapes : {suite}\n\n{signature}",
    fields: [f("periode", "Période", "[DÉMO] novembre"), f("points", "Points clés (une ligne par point)", "[DÉMO] Point 1\n[DÉMO] Point 2"), f("suite", "Prochaines étapes", "[DÉMO] À compléter", false)] }),

  T({ key: "communautaire", categorie: "Communication communautaire", portee: "discord", recommended: false,
    usage: "Remerciements, règles de bonne conduite, mise en avant de membres ou de projets de la communauté.",
    titre: "{sujet}",
    corps: "{message}\n\n{rappel}\n\n{signature}",
    fields: [f("sujet", "Sujet", "Merci à la communauté"), f("message", "Message", "Merci pour vos retours et vos idées : ils guident nos priorités."), f("rappel", "Rappel éventuel", "Le règlement du serveur reste la référence pour tous les échanges.", false)] }),

  T({ key: "site_principal", categorie: "Site principal", portee: "site", recommended: true,
    usage: "Relayer sur Discord une annonce publiée sur le site principal (le site reste la référence ; lien vers la page d'origine).",
    titre: "{titre_site}",
    corps: "{resume}\n\n{details}\n\nRetrouvez l'annonce complète sur le site.\n\n{signature}",
    lienLabel: "Lire sur le site",
    fields: [f("titre_site", "Titre (identique au site)", "Nouvelle page Réalisations"), f("resume", "Résumé", "Une sélection de projets récents est désormais en ligne."), f("details", "Détails", "", false)] }),

  T({ key: "studio_ai", categorie: "AdVision Studio AI", portee: "studio_ai", recommended: true,
    usage: "Relayer une annonce du site AdVision Studio AI. Ne décrire que les fonctions réellement disponibles.",
    titre: "{titre_site}",
    corps: "{resume}\n\n{details}\n\nDisponibilité : {disponibilite}\n\n{signature}",
    lienLabel: "Voir sur AdVision Studio AI",
    fields: [f("titre_site", "Titre (identique au site)", "[DÉMO] Titre de l'annonce AdVision Studio AI"), f("resume", "Résumé", "[DÉMO] Résumé confirmé par l'équipe."), f("disponibilite", "Disponibilité", "[DÉMO] disponible / progressive / à venir"), f("details", "Détails", "", false)] }),

  T({ key: "bot_discord", categorie: "Bot Discord", portee: "bot", recommended: false,
    usage: "Informer d'une nouvelle commande, d'un nouveau panel ou d'un changement de fonctionnement du bot.",
    titre: "Bot : {sujet}",
    corps: "{description}\n\nComment l'utiliser : {usage}\n\n{remarque}\n\n{signature}",
    fields: [f("sujet", "Sujet", "prise de service plus claire"), f("description", "Description", "Le panel de prise de service affiche maintenant votre statut et l'équipe en service."), f("usage", "Utilisation", "boutons Commencer, Terminer et En service."), f("remarque", "Remarque", "", false)] }),
];

// ─────────────────────────────── RENDU ───────────────────────────────
export interface Rendered { titre: string; description: string; lien: string | null; lienLabel: string }
export class TemplateError extends Error { constructor(public missing: string[]) { super(`Champs obligatoires manquants : ${missing.join(", ")}`); } }
export const LIMITS = { titre: 256, description: 4000 } as const;
const PH = /\{([a-z_]+)\}/g;

function fill(text: string, fields: TemplateField[], v: Record<string, string>, missing: Set<string>): string {
  const byKey = new Map(fields.map(x => [x.key, x]));
  const val = (k: string): string => (v[k] ?? "").trim();
  const lines = text.split("\n").flatMap((line): string[] => {
    const keys = [...line.matchAll(PH)].map(m => m[1]!);
    if (!keys.length) return [line];
    let drop = false;
    for (const k of keys) if (!val(k)) { if (byKey.get(k)?.required) missing.add(k); else drop = true; }
    return drop ? [] : [line.replace(PH, (_m, k: string) => val(k))];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Rend un modèle. Lève TemplateError si un champ obligatoire est vide ; tronque proprement aux limites d'un embed Discord. */
export function renderTemplate(t: AnnonceTemplate, values: Record<string, string>, lien: string | null = null): Rendered {
  const v = { signature: SIGNATURE, ...values };
  if (!(values["signature"] ?? "").trim()) v.signature = SIGNATURE;
  const missing = new Set<string>();
  const titre = fill(t.titre, t.fields, v, missing).replace(/\s+/g, " ");
  const description = fill(t.corps, t.fields, v, missing);
  if (missing.size) throw new TemplateError([...missing]);
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
  return { titre: clip(titre, LIMITS.titre), description: clip(description, LIMITS.description), lien: lien && /^https:\/\/\S+$/i.test(lien) ? lien : null, lienLabel: t.lienLabel };
}

/** Valeurs d'exemple (démonstration) d'un modèle. */
export const exampleValues = (t: AnnonceTemplate): Record<string, string> => Object.fromEntries(t.fields.map(x => [x.key, x.example]));
export const getTemplate = (key: string): AnnonceTemplate | undefined => TEMPLATES.find(t => t.key === key);
/** Modèles proposés à la création : les archivés restent lisibles pour l'historique mais ne sont plus proposés. */
export const activeTemplates = (): AnnonceTemplate[] => TEMPLATES.filter(t => !t.archived).sort((a, b) => Number(b.recommended) - Number(a.recommended));
