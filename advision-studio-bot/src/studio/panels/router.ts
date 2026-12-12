// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/router.ts — Point d'entrée unique des interactions « adv: »
// Chaque clic relit la base : les panels publiés restent valides après redémarrage.
// ═══════════════════════════════════════════════════════════════════════════════
import { EmbedBuilder, MessageFlags, type Interaction, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type InteractionReplyOptions, type MessageComponentInteraction, type StringSelectMenuInteraction, type GuildMember, LabelBuilder, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import type { BotClient } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { COLORS, BOT_LOGO, em, isStaffMember, rateLimit } from "../../utils/helpers.js";
import { getSettings } from "../settings.js";
import { asEphemeral, buildPanel } from "./build.js";
import { activePrestations, getActivePrestation, prestationEmbed, prixLabel, getCatalogue, selectableOptions, resolveChosenOptions, prestationSnapshot, categoryContext } from "../catalog.js";
import { availableFormules, ticketDataFromSnapshot, type RequestLine, normalizeSiteRequest, questionsFor, type QuestionCfg, type SiteRequest, type Catalogue, type FormuleCfg } from "../catalogue.js";
import { isTicketCategoryAvailable } from "../../tickets/ticketConstants.js";
import { logAudit, notifyStudio } from "../notify.js";
import { moderateAvis } from "../../tickets/avis.js";
import { syncAbsencePost } from "../absences.js";
import { createRequestDemande, createDemande } from "../demandes.js";
import { channelNameMatches } from "../../utils/channelName.js";

// ═════ fusionné depuis src/studio/panels/form.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/form.ts — Formulaire détaillé « Commander » / « Demander un devis »
//
// Parcours : prestation (ou projet personnalisé) → 4 étapes (modals) → récapitulatif →
// confirmation → enregistrement en base → ticket privé relié (optionnel) → notification staff.
//  • Seuls marque, pseudo, produit/service et objectif sont obligatoires.
//  • La confirmation n'est envoyée au client QUE si la demande est réellement enregistrée.
//  • Une demande n'est ni une commande acceptée, ni un devis validé, ni un paiement.
//  • Les brouillons vivent en mémoire (30 min) : après un redémarrage, le client recommence
//    simplement depuis le panel (les boutons du panel, eux, restent actifs).
// ═══════════════════════════════════════════════════════════════════════════════










// ═════ fusionné depuis src/studio/discordForm.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/discordForm.ts — Le formulaire de commande Discord est CONSTRUIT depuis le catalogue (PUR : testé)
//
// Les mêmes questions que sur le site : une modale Discord ne propose que des champs texte, donc
//  • liste de choix → champ texte avec les choix en aide (« Choix : 360p / 720p ») ; la réponse est reconnue par sa valeur OU son libellé ;
//  • curseur → champ texte avec les bornes (« De 10 à 30, par pas de 5 ») ;
// puis TOUTE la demande repasse par la même validation que le site (normalizeSiteRequest) : mêmes règles, mêmes bornes, même instantané.
// ═══════════════════════════════════════════════════════════════════════════════
export interface DField { name: string; label: string; placeholder: string; required: boolean; long?: boolean; max: number }
export interface DStep { title: string; fields: DField[] }

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export const Q_PREFIX = "q_";

export function questionField(q: QuestionCfg): DField {
  let placeholder = q.placeholder?.fr ?? "";
  if (q.kind === "select") placeholder = `Choix : ${(q.options ?? []).map(o => o.label.fr).join(" / ")}`;
  if (q.kind === "slider" && q.slider) placeholder = `De ${q.slider.min} à ${q.slider.max}, par pas de ${q.slider.step} (ex : ${q.slider.default})`;
  return {
    name: `${Q_PREFIX}${q.name}`, label: clip(q.label.fr + (q.required ? "" : " (facultatif)"), 45), placeholder: clip(placeholder, 100),
    required: q.required, ...(q.kind === "long" ? { long: true } : {}), max: q.kind === "long" ? 1000 : q.kind === "slider" ? 6 : q.kind === "select" ? 60 : 200,
  };
}

/** Valeur de départ affichée dans la modale (curseur : valeur de départ ; liste : libellé de l'option par défaut). */
export function prefill(q: QuestionCfg): string {
  if (q.kind === "slider") return q.slider ? String(q.slider.default) : "";
  if (q.kind === "select") return q.options?.find(o => o.value === q.default)?.label.fr ?? "";
  return "";
}

export const CLIENT_STEP: DStep = {
  title: "Client et formule",
  fields: [
    { name: "prestation", label: "Prestation sélectionnée", placeholder: "Laissez vide si aucune prestation précise", required: false, max: 140 },
    { name: "marque", label: "Marque, projet ou entreprise", placeholder: "Nom de votre marque, projet ou entreprise", required: true, max: 120 },
    { name: "pseudo", label: "Votre nom ou pseudonyme", placeholder: "Comment vous appeler ?", required: true, max: 80 },
    { name: "contact", label: "Moyen de contact (facultatif)", placeholder: "E-mail, Discord, téléphone…", required: false, max: 150 },
    { name: "lien", label: "Site ou réseaux sociaux (facultatif)", placeholder: "https://…", required: false, max: 200 },
  ],
};
export const FINAL_STEP: DStep = {
  title: "Compléments",
  fields: [
    { name: "budget", label: "Budget envisagé (facultatif)", placeholder: "À indiquer seulement si vous le souhaitez", required: false, max: 80 },
    { name: "echeance", label: "Échéance souhaitée (facultatif)", placeholder: "Date ou période", required: false, max: 80 },
    { name: "infos", label: "Informations complémentaires (facultatif)", placeholder: "Tout ce qui peut nous aider", required: false, long: true, max: 1000 },
  ],
};

/** Étapes d'une formule : client → questions de la formule (5 par modale) → compléments. */
export function buildSteps(qs: readonly QuestionCfg[]): DStep[] {
  const chunks: QuestionCfg[][] = [];
  for (let i = 0; i < qs.length; i += 5) chunks.push(qs.slice(i, i + 5) as QuestionCfg[]);
  const mid: DStep[] = chunks.map((ch, i) => ({ title: chunks.length > 1 ? `Le projet (${i + 1}/${chunks.length})` : "Le projet", fields: ch.map(questionField) }));
  return [CLIENT_STEP, ...mid, FINAL_STEP];
}

export type AnswerResult = { ok: true; value: string } | { ok: false; hint: string };

/** Transforme ce que le client a tapé en valeur du catalogue (ou explique ce qui est attendu). */
export function resolveAnswer(q: QuestionCfg, raw: string): AnswerResult {
  const t = raw.trim();
  if (q.kind === "slider" && q.slider) {
    const m = /^(\d{1,3})\s*(s|sec|secondes?)?$/i.exec(t);
    const n = m ? Number(m[1]) : NaN, s = q.slider;
    if (m && n >= s.min && n <= s.max && (n - s.min) % s.step === 0) return { ok: true, value: String(n) };
    return { ok: false, hint: `un nombre de ${s.min} à ${s.max}, par pas de ${s.step}` };
  }
  if (q.kind === "select") {
    const n = norm(t), opts = q.options ?? [];
    const exact = opts.filter(o => [o.value, o.label.fr, o.label.en ?? ""].some(x => x && norm(x) === n));
    if (exact.length === 1) return { ok: true, value: exact[0]!.value };
    const part = n.length >= 2 ? opts.filter(o => [o.label.fr, o.label.en ?? ""].some(x => x && norm(x).startsWith(n))) : [];
    if (part.length === 1) return { ok: true, value: part[0]!.value };
    return { ok: false, hint: `l'un de ces choix : ${opts.map(o => o.label.fr).join(" / ")}` };
  }
  return { ok: true, value: t };
}

export interface BuiltBody { body: Record<string, unknown>; problems: { label: string; hint: string }[] }
/** Corps de demande (même forme que celui du site) depuis les réponses de la modale. */
export function buildRequestBody(formule: string, qs: readonly QuestionCfg[], data: Record<string, string>): BuiltBody {
  const details: Record<string, string> = {}, problems: { label: string; hint: string }[] = [];
  for (const q of qs) {
    const raw = (data[`${Q_PREFIX}${q.name}`] ?? "").trim();
    if (!raw) continue;
    const r = resolveAnswer(q, raw);
    if (r.ok) details[q.name] = r.value; else problems.push({ label: q.label.fr, hint: r.hint });
  }
  return { body: { formule, marque: data["marque"], details, message: data["infos"], budget: data["budget"] }, problems };
}

/** Formules proposées pour un service. `direct` = la formule qui ne contient QUE ce service (démarrage sans choix). */
export function formulasForService(c: Catalogue, key: string): { direct: FormuleCfg | null; choices: FormuleCfg[] } {
  const choices = availableFormules(c).filter(f => f.services.includes(key));
  return { direct: choices.find(f => f.services.length === 1) ?? null, choices };
}
export const formulaQuestions = (c: Catalogue, f: FormuleCfg): QuestionCfg[] => questionsFor(c, f);
// ═════ fin de la fusion ═════

















export type FormKind = "commande" | "devis";

// ── Options de prestation (PHASE 5) : choix AVANT les modales, mémorisé 30 min par client et par prestation ──
const pendingOptions = new Map<string, { ids: string[]; at: number }>();
const optKey = (userId: string, prestationId: string) => `${userId}:${prestationId}`;
function takePending(userId: string, prestationId: string): string[] {
  for (const [k, v] of pendingOptions) if (Date.now() - v.at > 30 * 60_000) pendingOptions.delete(k);
  return pendingOptions.get(optKey(userId, prestationId))?.ids ?? [];
}
/** Étape « Options » : menu à choix multiple (aucune option obligatoire) puis « Continuer » vers les modales du catalogue. */
async function showOptionStep(i: ButtonInteraction | StringSelectMenuInteraction, kind: FormKind, p: { id: string; nom: string; options: string }): Promise<void> {
  const opts = selectableOptions(p).slice(0, 25);
  const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio  |  Options", iconURL: BOT_LOGO }).setTitle(p.nom)
    .setDescription("Cette prestation propose des **options au choix**. Sélectionnez celles qui vous intéressent (aucune n'est obligatoire), puis cliquez sur **Continuer**. Les tarifs d'options sont indicatifs et confirmés par le studio.");
  const menu = new StringSelectMenuBuilder().setCustomId(`adv:f:opt:${p.id}`).setPlaceholder("Choisir des options (facultatif)").setMinValues(0).setMaxValues(opts.length)
    .addOptions(opts.map(o => ({ label: `${o.nom}${o.prix ? ` (${o.prix})` : ""}`.slice(0, 100), value: o.id, ...(o.description ? { description: o.description.slice(0, 100) } : {}) })));
  const go = new ButtonBuilder().setCustomId(`adv:f:${kind}:~${p.id}`).setLabel("Continuer").setStyle(ButtonStyle.Primary);
  await i.reply({ embeds: [e], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu), new ActionRowBuilder<ButtonBuilder>().addComponents(go)], flags: MessageFlags.Ephemeral });
}
/** Mémorise le choix (valeurs vérifiées : options ACTIVES et sélectionnables de cette prestation). */
export async function chooseOptions(i: StringSelectMenuInteraction, prestationId: string): Promise<void> {
  const p = await getActivePrestation(prestationId);
  const ok = p ? new Set(selectableOptions(p).map(o => o.id)) : new Set<string>();
  pendingOptions.set(optKey(i.user.id, prestationId), { ids: i.values.filter(v => ok.has(v)), at: Date.now() });
  await i.deferUpdate();
}
/** Recopie le choix d'options dans le brouillon (identifiants + noms pour le récapitulatif). */
function applyOptions(userId: string, d: Draft, p: { options: string } | null): void {
  if (!d.prestationId || !p) return;
  const r = resolveChosenOptions(p, takePending(userId, d.prestationId));
  if (r.ok) { d.optionIds = r.chosen.map(o => o.id); d.optionNoms = r.chosen.map(o => `${o.nom}${o.prix ? ` (${o.prix})` : ""}`); }
}
interface Field { name: string; label: string; placeholder: string; required: boolean; long?: boolean; max: number }
export interface Draft {
  kind: FormKind; prestationId: string | null; prestationNom: string | null; data: Record<string, string>; at: number;
  /** options sélectionnables choisies (identifiants) pour la prestation — PHASE 5 */
  optionIds?: string[]; optionNoms?: string[];
  /** formule du catalogue choisie (null = projet personnalisé / devis : formulaire générique) et instantané de ses questions pendant la saisie */
  formule: string | null; formuleNom: string | null; qs: QuestionCfg[]; steps: DStep[];
}

/** Formulaire générique (projet personnalisé et demande de devis) : inchangé. */
const CUSTOM_STEPS: { title: string; fields: Field[] }[] = [
  { title: "Client et prestation", fields: [
    { name: "prestation", label: "Prestation sélectionnée", placeholder: "Laissez vide pour un projet personnalisé", required: false, max: 140 },
    { name: "marque",     label: "Marque ou entreprise",    placeholder: "Nom de votre marque ou entreprise", required: true, max: 120 },
    { name: "pseudo",     label: "Votre nom ou pseudonyme", placeholder: "Comment vous appeler ?", required: true, max: 80 },
    { name: "contact",    label: "Moyen de contact (facultatif)", placeholder: "E-mail, Discord, téléphone…", required: false, max: 150 },
    { name: "lien",       label: "Site ou réseaux sociaux (facultatif)", placeholder: "https://…", required: false, max: 200 },
  ] },
  { title: "Le projet", fields: [
    { name: "produit",  label: "Sujet de votre projet", placeholder: "Ex : montage d'une vidéo YouTube, serveur Discord pour une communauté…", required: true, max: 200 },
    { name: "objectif", label: "Objectif du projet", placeholder: "Ce que vous attendez de ce montage ou de ce serveur…", required: true, long: true, max: 800 },
    { name: "public",   label: "Public visé (facultatif)", placeholder: "Qui doit être touché par ce projet ?", required: false, max: 200 },
    { name: "style",    label: "Style souhaité (facultatif)", placeholder: "Premium, minimaliste, dynamique, cinématographique…", required: false, max: 200 },
    { name: "ambiance", label: "Ambiance et références (facultatif)", placeholder: "Liens vers des vidéos, serveurs ou visuels qui vous inspirent", required: false, long: true, max: 800 },
  ] },
  { title: "Diffusion et contenus", fields: [
    { name: "format",     label: "Format (facultatif)", placeholder: "Vertical, horizontal ou autre", required: false, max: 80 },
    { name: "duree",      label: "Durée souhaitée (facultatif)", placeholder: "Ex : environ 15 secondes", required: false, max: 80 },
    { name: "plateforme", label: "Plateforme de diffusion (facultatif)", placeholder: "Instagram, TikTok, YouTube, Discord…", required: false, max: 120 },
    { name: "textes",     label: "Textes ou slogans (facultatif)", placeholder: "Messages à intégrer dans la vidéo", required: false, long: true, max: 800 },
    { name: "ressources", label: "Ressources (facultatif)", placeholder: "Liens de téléchargement — ou envoyez-les ensuite dans le ticket", required: false, long: true, max: 600 },
  ] },
  { title: "Compléments", fields: [
    { name: "budget",    label: "Budget envisagé (facultatif)", placeholder: "À indiquer seulement si vous le souhaitez", required: false, max: 80 },
    { name: "echeance",  label: "Échéance souhaitée (facultatif)", placeholder: "Date ou période", required: false, max: 80 },
    { name: "infos",     label: "Informations complémentaires (facultatif)", placeholder: "Tout ce qui peut nous aider", required: false, long: true, max: 1000 },
  ] },
];

const drafts = new Map<string, Draft>();
const TTL = 30 * 60_000;
const key = (uid: string, kind: FormKind) => `${uid}:${kind}`;
function getDraft(uid: string, kind: FormKind): Draft | null {
  const d = drafts.get(key(uid, kind));
  if (!d) return null;
  if (Date.now() - d.at > TTL) { drafts.delete(key(uid, kind)); return null; }
  return d;
}
const expired = () => ({ embeds: [em.warn("Votre session de formulaire a expiré. Relancez-la depuis le panel : vos réponses n'ont pas été envoyées.")], flags: MessageFlags.Ephemeral as const });
const KIND_LABEL: Record<FormKind, string> = { commande: "Commande", devis: "Demande de devis" };

export function buildModal(kind: FormKind, step: number, d: Draft): ModalBuilder {
  const def = d.steps[step - 1]!;
  const m = new ModalBuilder().setCustomId(`adv:fm:${kind}:${step}`).setTitle(`${def.title} (${step}/${d.steps.length})`.slice(0, 45));
  for (const f of def.fields) {
    const t = new TextInputBuilder().setCustomId(f.name).setLabel(f.label.slice(0, 45)).setPlaceholder(f.placeholder.slice(0, 100))
      .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(f.required).setMaxLength(f.max);
    const qq = f.name.startsWith(Q_PREFIX) ? d.qs.find(x => `${Q_PREFIX}${x.name}` === f.name) : undefined;
    const v = d.data[f.name] ?? (f.name === "prestation" ? d.prestationNom ?? "" : qq ? prefill(qq) : "");
    if (v) t.setValue(v.slice(0, f.max));
    m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(t));
  }
  return m;
}

const blankDraft = (kind: FormKind): Draft => ({ kind, prestationId: null, prestationNom: null, data: {}, at: Date.now(), formule: null, formuleNom: null, qs: [], steps: CUSTOM_STEPS });

/** Ouvre la 1re modale avec le brouillon donné. */
async function openDraft(i: ButtonInteraction | StringSelectMenuInteraction, d: Draft): Promise<void> {
  drafts.set(key(i.user.id, d.kind), d);
  await i.showModal(buildModal(d.kind, 1, d));
}

/** Brouillon d'une formule du catalogue : questions figées pendant la saisie (le catalogue peut changer sans casser une saisie en cours). */
async function formuleDraft(formuleKey: string, prestationId: string | null, prestationNom: string | null): Promise<Draft | null> {
  const c = await getCatalogue();
  const f = availableFormules(c).find(x => x.key === formuleKey);
  if (!f) return null;
  const qs = questionsFor(c, f);
  return { ...blankDraft("commande"), prestationId, prestationNom, formule: f.key, formuleNom: f.nom.fr, qs, steps: buildSteps(qs) };
}

/** Menu des formules disponibles (service désactivé → formules absentes). */
async function showFormulaSelect(i: ButtonInteraction | StringSelectMenuInteraction, only: string[] | null, prestationId: string | null): Promise<void> {
  const c = await getCatalogue();
  const list = availableFormules(c).filter(f => !only || only.includes(f.key)).slice(0, 25);
  if (!list.length) { await i.reply({ embeds: [em.warn("Aucune formule n'est disponible pour le moment. Vous pouvez demander un devis ou démarrer un projet personnalisé depuis le panel.")], flags: MessageFlags.Ephemeral }); return; }
  await i.reply({
    embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("Passer une commande").setDescription("Choisissez ce que vous souhaitez commander. Les questions s'adaptent à votre choix ; une formule combinée donne une seule demande et un seul ticket.")],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(`adv:f:fpick:${prestationId ?? "-"}`).setPlaceholder("Choisir une formule")
        .addOptions(list.map(f => ({ label: f.nom.fr.slice(0, 100), value: f.key, ...(f.description.fr ? { description: f.description.fr.slice(0, 100) } : {}) }))))],
    flags: MessageFlags.Ephemeral,
  });
}

/** Menu « formule » : le client a choisi → première modale. */
export async function formulaPicked(i: StringSelectMenuInteraction, prestationId: string | null): Promise<void> {
  let prestationNom: string | null = null;
  if (prestationId) {
    const p = await getActivePrestation(prestationId);
    if (p) prestationNom = p.nom; else prestationId = null;
  }
  const d = await formuleDraft(i.values[0] ?? "", prestationId, prestationNom);
  if (d && prestationId) applyOptions(i.user.id, d, await getActivePrestation(prestationId));
  if (!d) { await i.reply({ embeds: [em.warn("Cette formule n'est plus disponible. Relancez la commande depuis le panel.")], flags: MessageFlags.Ephemeral }); return; }
  await openDraft(i, d);
}

/**
 * Démarre le formulaire (bouton ou menu).
 *  • devis : formulaire générique ;
 *  • commande + « custom » : projet personnalisé (formulaire générique) ;
 *  • commande + « s_<service> » : formules de ce service ;
 *  • commande + identifiant de prestation : formule de son service (la prestation reste enregistrée) ;
 *  • commande sans argument : choix de la formule.
 */
export async function startForm(i: ButtonInteraction | StringSelectMenuInteraction, kind: FormKind, rawArg: string | null): Promise<void> {
  const optsDone = !!rawArg?.startsWith("~");               // « ~<id> » : l'étape Options vient d'être faite
  const arg = optsDone ? rawArg!.slice(1) : rawArg;
  if (kind === "devis" || arg === "custom") {
    let prestationId: string | null = null, prestationNom: string | null = null;
    if (arg && arg !== "custom") {
      const p = await getActivePrestation(arg);
      if (!p) { await i.reply({ embeds: [em.warn("Cette prestation n'est plus disponible. Vous pouvez démarrer un projet personnalisé depuis le panel.")], flags: MessageFlags.Ephemeral }); return; }
      prestationId = p.id; prestationNom = p.nom;
    }
    await openDraft(i, { ...blankDraft(kind), prestationId, prestationNom });
    return;
  }
  const c = await getCatalogue();
  if (arg && arg.startsWith("s_")) {
    const { direct, choices } = formulasForService(c, arg.slice(2));
    if (direct) { const d = await formuleDraft(direct.key, null, null); if (d) { await openDraft(i, d); return; } }
    await showFormulaSelect(i, choices.map(f => f.key), null);
    return;
  }
  if (arg) {
    const p = await getActivePrestation(arg);
    if (!p) { await i.reply({ embeds: [em.warn("Cette prestation n'est plus disponible. Vous pouvez choisir une formule ou démarrer un projet personnalisé depuis le panel.")], flags: MessageFlags.Ephemeral }); return; }
    if (!optsDone && selectableOptions(p).length) { await showOptionStep(i, kind, p); return; }
    const svc = p.categorieId ? (await categoryContext()).assignment.serviceOf[p.categorieId] : null;
    if (svc) {
      const { direct, choices } = formulasForService(c, svc);
      if (direct) { const d = await formuleDraft(direct.key, p.id, p.nom); if (d) { applyOptions(i.user.id, d, p); await openDraft(i, d); return; } }
      if (choices.length) { await showFormulaSelect(i, choices.map(f => f.key), p.id); return; }
    }
    await showFormulaSelect(i, null, p.id);
    return;
  }
  await showFormulaSelect(i, null, null);
}

export async function formNext(i: ButtonInteraction, kind: FormKind, step: number): Promise<void> {
  const d = getDraft(i.user.id, kind);
  if (!d || step < 1 || step > d.steps.length) { await i.reply(expired()); return; }
  await i.showModal(buildModal(kind, step, d));
}

function recapEmbed(d: Draft): EmbedBuilder {
  const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: `AdVision Studio  |  ${KIND_LABEL[d.kind]}`, iconURL: BOT_LOGO })
    .setTitle("Vérifiez votre demande").setFooter({ text: "Rien n'est envoyé tant que vous n'avez pas confirmé." });
  const labels: Record<string, string> = { formule: "Formule", options: "Options choisies", ...Object.fromEntries(d.steps.flatMap(s => s.fields).map(f => [f.name, f.label.replace(/ \(facultatif\)/, "")])) };
  const rows = [...(d.formuleNom ? [["formule", d.formuleNom]] : []), ["prestation", d.prestationNom ?? (d.formule ? "Aucune prestation précise" : "Projet personnalisé")], ...(d.optionNoms?.length ? [["options", d.optionNoms.join(", ")]] : []), ...Object.entries(d.data).filter(([k]) => k !== "prestation")] as [string, string][];
  for (const [k, v] of rows) if (v) e.addFields({ name: labels[k] ?? k, value: v.slice(0, 900), inline: v.length < 60 });
  return e;
}
const recapButtons = (kind: FormKind) => new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder().setCustomId(`adv:fm:ok:${kind}`).setLabel("Confirmer et envoyer").setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId(`adv:fm:next:${kind}:1`).setLabel("Modifier mes réponses").setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId(`adv:fm:cancel:${kind}`).setLabel("Annuler").setStyle(ButtonStyle.Danger),
);

export async function formModal(i: ModalSubmitInteraction, kind: FormKind, step: number): Promise<void> {
  const d = getDraft(i.user.id, kind);
  const def = d?.steps[step - 1];
  if (!d || !def) { await i.reply(expired()); return; }
  for (const f of def.fields) {
    const v = i.fields.getTextInputValue(f.name).trim();
    if (f.required && !v) { await i.reply({ embeds: [em.warn(`Le champ « ${f.label} » est obligatoire.`)], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`adv:fm:next:${kind}:${step}`).setLabel("Reprendre cette étape").setStyle(ButtonStyle.Primary))], flags: MessageFlags.Ephemeral }); return; }
    if (f.name === "prestation") {
      // Le client peut effacer la prestation (projet personnalisé) mais pas en inventer une qui n'est pas au catalogue.
      if (!v) { d.prestationId = null; d.prestationNom = null; }
      else if (d.prestationNom && v !== d.prestationNom) { d.prestationId = null; d.prestationNom = v.slice(0, 140); }
      else if (!d.prestationNom) d.prestationNom = v.slice(0, 140);
      continue;
    }
    const qq = f.name.startsWith(Q_PREFIX) ? d.qs.find(x => `${Q_PREFIX}${x.name}` === f.name) : undefined;
    if (v && qq) {
      const r = resolveAnswer(qq, v);
      if (!r.ok) { await i.reply({ embeds: [em.warn(`« ${qq.label.fr} » : merci d'indiquer ${r.hint}.`)], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`adv:fm:next:${kind}:${step}`).setLabel("Reprendre cette étape").setStyle(ButtonStyle.Primary))], flags: MessageFlags.Ephemeral }); return; }
    }
    if (v) d.data[f.name] = v; else delete d.data[f.name];
  }
  d.at = Date.now();
  if (step < d.steps.length) {
    await i.reply({
      embeds: [new EmbedBuilder().setColor(COLORS.green).setDescription(`Étape ${step}/${d.steps.length} enregistrée. Prochaine étape : **${d.steps[step]!.title}**.`)],
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`adv:fm:next:${kind}:${step + 1}`).setLabel("Continuer").setStyle(ButtonStyle.Primary))],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await i.reply({ embeds: [recapEmbed(d)], components: [recapButtons(kind)], flags: MessageFlags.Ephemeral });
}

export async function formCancel(i: ButtonInteraction, kind: FormKind): Promise<void> {
  drafts.delete(key(i.user.id, kind));
  await i.update({ embeds: [em.info("Demande annulée", "Rien n'a été envoyé.")], components: [] });
}

/** Valide, enregistre, relie un ticket, notifie. Le client n'est informé du succès qu'après sauvegarde réelle. */
export async function formConfirm(i: ButtonInteraction, kind: FormKind, client: BotClient): Promise<void> {
  const d = getDraft(i.user.id, kind);
  if (!d) { await i.reply(expired()); return; }
  if (rateLimit(`advform:${i.user.id}`, 20_000)) { await i.reply({ embeds: [em.warn("Patientez quelques secondes avant de renvoyer.")], flags: MessageFlags.Ephemeral }); return; }
  await i.deferReply({ flags: MessageFlags.Ephemeral });

  // Limite quotidienne (anti-abus) : 5 demandes / 24 h / utilisateur
  const recent = await db.demande.count({ where: { discordId: i.user.id, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }).catch(() => 0);
  if (recent >= 5) { await i.editReply({ embeds: [em.warn("Vous avez déjà envoyé plusieurs demandes aujourd'hui. Merci de patienter ou de poursuivre dans votre ticket existant.")] }); return; }

  // Prestation toujours disponible ? (elle a pu être désactivée entre-temps)
  const presta = d.prestationId ? await getActivePrestation(d.prestationId) : null;
  if (d.prestationId && !presta) {
    d.prestationId = null; d.optionIds = []; d.optionNoms = [];
    await i.editReply({ embeds: [em.warn(`La prestation « ${d.prestationNom ?? ""} » n'est plus disponible : votre demande sera traitée comme un projet personnalisé. Confirmez à nouveau pour envoyer.`)], components: [recapButtons(kind)] });
    return;
  }

  // Formule du catalogue : MÊME validation que sur le site (bornes du curseur, listes, champs obligatoires, formule encore disponible)
  let dynReq: SiteRequest | null = null;
  if (d.formule) {
    const built = buildRequestBody(d.formule, d.qs, d.data);
    if (built.problems.length) {
      await i.editReply({ embeds: [em.warn(`Merci de corriger : ${built.problems.map(p => `« ${p.label} » (${p.hint})`).join(" ; ")}.`)], components: [recapButtons(kind)] });
      return;
    }
    const parsed = normalizeSiteRequest(built.body, await getCatalogue());
    if (!parsed.ok) {
      if (parsed.code === "invalid_formule") {
        drafts.delete(key(i.user.id, kind));
        await i.editReply({ embeds: [em.warn("Cette formule n'est plus disponible (le catalogue a été modifié). Relancez une commande depuis le panel.")], components: [] });
      } else {
        await i.editReply({ embeds: [em.warn("Il manque des informations obligatoires : modifiez vos réponses avant d'envoyer.")], components: [recapButtons(kind)] });
      }
      return;
    }
    // instantané de la prestation : nom, tarif et options choisies (revalidées : une option désactivée entre-temps est refusée)
    let prestation: SiteRequest["prestation"] = null;
    if (presta) {
      const chosen = resolveChosenOptions(presta, d.optionIds ?? []);
      if (!chosen.ok) { d.optionIds = []; d.optionNoms = []; await i.editReply({ embeds: [em.warn("Une des options choisies n'est plus disponible : elle a été retirée de votre demande. Vérifiez le récapitulatif puis confirmez à nouveau.")], components: [recapButtons(kind)] }); return; }
      prestation = prestationSnapshot(presta, chosen.chosen);
    }
    dynReq = { ...parsed.req, prestation };
  }

  const data = d.data;
  const description = [
    data["produit"] && `Produit / service : ${data["produit"]}`, data["objectif"] && `Objectif : ${data["objectif"]}`, data["public"] && `Public visé : ${data["public"]}`,
    data["plateforme"] && `Diffusion : ${data["plateforme"]}`, data["textes"] && `Textes / slogans : ${data["textes"]}`, data["infos"] && `Compléments : ${data["infos"]}`,
  ].filter(Boolean).join("\n");

  let demande;
  try {
    if (dynReq) {
      const r = await createRequestDemande(dynReq, { source: "formulaire", name: data["pseudo"] ?? null, contact: data["contact"] ?? i.user.tag, lang: "fr", discordId: i.user.id },
        { type: kind, references: [data["lien"] && `Site / réseaux : ${data["lien"]}`, data["echeance"] && `Échéance : ${data["echeance"]}`].filter(Boolean).join("\n") || null });
      if (r.duplicate) {
        drafts.delete(key(i.user.id, kind));
        await i.editReply({ embeds: [em.ok(`Votre demande **${r.demande.ref}** est déjà enregistrée : aucun doublon n'a été créé.`)], components: [] });
        return;
      }
      demande = r.demande;
    } else
    demande = await createDemande({
      source: "formulaire", type: kind, discordId: i.user.id, demandeur: data["pseudo"] ?? null, marque: data["marque"] ?? null,
      typePub: d.prestationNom ?? "Projet personnalisé", prestationId: d.prestationId, prestationNom: d.prestationNom, description,
      format: data["format"] ?? null, duree: data["duree"] ?? null, budget: data["budget"] ?? null, contact: data["contact"] ?? i.user.tag,
      references: [data["style"] && `Style : ${data["style"]}`, data["ambiance"], data["ressources"] && `Ressources : ${data["ressources"]}`, data["lien"] && `Site / réseaux : ${data["lien"]}`, data["echeance"] && `Échéance : ${data["echeance"]}`].filter(Boolean).join("\n") || null,
      donnees: { ...data, prestation: d.prestationNom ?? "" },
    }, i.user.id);
  } catch (e) {
    console.error("[FORM] sauvegarde échouée", e);
    await notifyStudio(client, "erreur", { title: "Demande non enregistrée", description: `Le formulaire de ${i.user} n'a pas pu être sauvegardé (erreur base de données). Consultez les logs.`, dedupeKey: `form:${i.user.id}:${Date.now() >> 16}`, color: COLORS.red as number });
    await i.editReply({ embeds: [em.err("Votre demande n'a pas pu être enregistrée : rien n'a été envoyé. Vos réponses sont conservées quelques minutes, vous pouvez réessayer ou ouvrir un ticket.")], components: [recapButtons(kind)] });
    return;
  }
  drafts.delete(key(i.user.id, kind));

  // Ticket privé relié (selon réglage)
  let ticketMention = "";
  let ticketOk = false;
  try {
    const st = await getSettings();
    if (st.autoTicketForForms && i.guild) {
      const panel = await db.ticketPanel.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
      if (panel) {
        const { createTicket } = await import("../../tickets/ticketManager.js");
        const catNom = d.prestationId ? ((await db.prestation.findUnique({ where: { id: d.prestationId }, include: { categorie: true } }).catch(() => null))?.categorie?.nom ?? "") : "";
        const tcat = dynReq ? dynReq.ticketCategory : kind === "devis" ? "devis" : channelNameMatches(catNom, "montage") ? "montage" : channelNameMatches(catNom, "discord") ? "discord" : "devis";
        const tdata: Record<string, string> = { _demandeId: demande.id };
        const map: [string, string | undefined][] = [["pseudo", data["pseudo"]], ["nom_projet", data["marque"]], ["prestation", d.prestationNom ?? "Projet personnalisé"], ["produit", data["produit"]], ["objectif", data["objectif"]],
          ["public", data["public"]], ["style", data["style"]], ["ambiance", data["ambiance"]], ["format_duree", [data["format"], data["duree"]].filter(Boolean).join(" — ") || undefined], ["plateforme", data["plateforme"]],
          ["textes", data["textes"]], ["ressources", data["ressources"]], ["budget", data["budget"]], ["echeance", data["echeance"]], ["contact", data["contact"]], ["lien", data["lien"]], ["infos", data["infos"]]];
        for (const [k, v] of map) if (v) tdata[k] = v.slice(0, 1000);
        if (dynReq) {   // formule du catalogue : le ticket reprend la formule, TOUTES les réponses et la durée / résolution / format souhaités
          for (const k of Object.keys(tdata)) if (k !== "_demandeId") delete tdata[k];
          Object.assign(tdata, ticketDataFromSnapshot({ label: dynReq.label, marque: dynReq.marque, demandeur: data["pseudo"], duree: dynReq.duree, format: dynReq.format, lines: dynReq.lines }));
          for (const [k, v] of [["budget", data["budget"]], ["echeance", data["echeance"]], ["contact", data["contact"]], ["lien", data["lien"]], ["infos", data["infos"]], ["prestation", d.prestationNom ?? undefined]] as [string, string | undefined][]) if (v) tdata[k] = v.slice(0, 1000);
        }
        const t = await createTicket({ guild: i.guild, userId: i.user.id, panelId: panel.id, category: tcat, data: tdata, botId: client.user!.id });
        ticketMention = `\nVotre ticket privé : <#${t.channelId}>`; ticketOk = true;
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    ticketMention = msg.startsWith("MAX_TICKETS") ? "\nVous avez déjà un ticket ouvert : l'équipe y retrouvera votre demande." : "\nLe ticket privé n'a pas pu être créé automatiquement ; l'équipe vous contactera.";
    console.error("[FORM] ticket non créé :", msg);
  }
  if (!ticketOk) {
    await notifyStudio(client, kind === "devis" ? "devis" : "demande", {
      title: kind === "devis" ? "Nouvelle demande de devis" : "Nouvelle demande de projet", description: `**${demande.ref}** — <@${i.user.id}> (sans ticket relié)`,
      fields: [{ name: "Marque", value: data["marque"] ?? "—" }, { name: dynReq ? "Formule" : "Prestation", value: dynReq?.label ?? d.prestationNom ?? "Projet personnalisé" }], dedupeKey: demande.id,
    });
  }
  await logAudit({ action: "formulaire.confirme", objetType: "demande", objetId: demande.id, auteur: i.user.id, details: `${demande.ref} ${kind}` });
  await i.editReply({
    embeds: [em.ok(`Votre demande **${demande.ref}** a bien été enregistrée.${ticketMention}\n\nIl s'agit d'une demande à étudier : ce n'est ni une commande acceptée, ni un devis validé. L'équipe reviendra vers vous.`)],
    components: [],
  });
}
// ═════ fin de la fusion ═════

// ═════ fusionné depuis src/studio/panels/avisAbsence.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/avisAbsence.ts — Avis clients (soumission + modération) et absences du staff
// Règles : un avis n'est publié qu'après approbation ; la mention « client vérifié » n'existe
// QUE si la référence de projet correspond à une demande de cet utilisateur ; le motif d'une
// absence n'est jamais publié (ni dans une notification) — réservé aux responsables autorisés.
// ═══════════════════════════════════════════════════════════════════════════════
const eph = MessageFlags.Ephemeral;

// ───────────────────────────── AVIS : soumission ─────────────────────────────
export async function avisOpen(i: ButtonInteraction): Promise<void> {
  // Un seul formulaire (note + avis + référence) au lieu de deux étapes : le bouton ouvre directement la fenêtre.
  const m = new ModalBuilder().setCustomId("adv:avis:modal:0").setTitle("Votre avis sur AdVision Studio");
  m.addLabelComponents(
    new LabelBuilder().setLabel("Votre note").setDescription("De 1 (décevant) à 5 (excellent)")
      .setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId("note").setPlaceholder("Choisissez une note").setRequired(true).addOptions(
        { label: "★★★★★  Excellent", value: "5" }, { label: "★★★★☆  Très bien", value: "4" }, { label: "★★★☆☆  Bien", value: "3" },
        { label: "★★☆☆☆  Moyen", value: "2" }, { label: "★☆☆☆☆  Décevant", value: "1" })),
    new LabelBuilder().setLabel("Votre avis").setDescription("Quelques phrases suffisent. Il est vérifié par l'équipe avant publication.")
      .setTextInputComponent(new TextInputBuilder().setCustomId("commentaire").setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(1000).setPlaceholder("Racontez votre expérience avec AdVision Studio")),
    new LabelBuilder().setLabel("Référence du projet (facultatif)").setDescription("Ex. D-0042 : l'avis affichera « client vérifié » si le projet est bien le vôtre.")
      .setTextInputComponent(new TextInputBuilder().setCustomId("ref").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12).setPlaceholder("D-0042")),
  );
  await i.showModal(m);
}
export async function avisStar(i: ButtonInteraction, n: number): Promise<void> {
  if (!(n >= 1 && n <= 5)) { await i.reply({ embeds: [em.err("Note invalide.")], flags: eph }); return; }
  const m = new ModalBuilder().setCustomId(`adv:avis:modal:${n}`).setTitle(`Votre avis — ${n}/5`);
  m.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("commentaire").setLabel("Votre commentaire").setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(1000).setPlaceholder("Racontez votre expérience avec AdVision Studio")),
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("ref").setLabel("Référence du projet (facultatif)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12).setPlaceholder("Ex : D-0001")),
  );
  await i.showModal(m);
}
export async function avisModal(i: ModalSubmitInteraction, nFromId: number, client: BotClient): Promise<void> {
  const n = nFromId >= 1 && nFromId <= 5 ? nFromId : Number(i.fields.getStringSelectValues("note")[0]);
  if (!Number.isInteger(n) || n < 1 || n > 5) { await i.reply({ embeds: [em.warn("Choisissez une note de 1 à 5.")], flags: eph }); return; }
  const commentaire = i.fields.getTextInputValue("commentaire").trim();
  const refRaw = i.fields.getTextInputValue("ref").trim().toUpperCase();
  if (commentaire.length < 10) { await i.reply({ embeds: [em.warn("Votre commentaire est trop court.")], flags: eph }); return; }
  if (await db.avis.count({ where: { userId: i.user.id, status: "pending" } }) >= 1) { await i.reply({ embeds: [em.warn("Vous avez déjà un avis en attente de validation. Merci de patienter.")], flags: eph }); return; }
  // Association au projet : uniquement si la demande appartient bien à cet utilisateur Discord.
  let demandeRef: string | null = null, verified = false;
  if (/^[DP]-\d{4}$/.test(refRaw)) {
    if (refRaw.startsWith("D")) {
      const d = await db.demande.findFirst({ where: { ref: refRaw, discordId: i.user.id }, select: { ref: true } }).catch(() => null);
      if (d) { demandeRef = d.ref; verified = true; }
    } else {
      const p = await db.projet.findFirst({ where: { ref: refRaw }, select: { ref: true, clientDiscordId: true, demandeId: true } }).catch(() => null);
      const dem = p?.demandeId ? await db.demande.findUnique({ where: { id: p.demandeId }, select: { discordId: true } }).catch(() => null) : null;
      if (p && (p.clientDiscordId === i.user.id || dem?.discordId === i.user.id)) { demandeRef = p.ref; verified = true; }
    }
  }
  try {
    const a = await db.avis.create({ data: { ticketId: `panel-${i.user.id}-${Date.now()}`, userId: i.user.id, note: n, commentaire, status: "pending", demandeRef, verified } });
    await logAudit({ action: "avis.soumis", objetType: "avis", objetId: a.id, auteur: i.user.id, details: `${n}/5 via panel${verified ? " (projet vérifié)" : ""}` });
    await notifyStudio(client, "avis", { title: `Nouvel avis à modérer — ${n}/5`, description: `Par <@${i.user.id}>${verified ? ` · projet ${demandeRef} (vérifié)` : ""}`, fields: [{ name: "Commentaire", value: commentaire.slice(0, 900), inline: false }], dedupeKey: a.id });
    await i.reply({ embeds: [em.ok(`Merci ! Votre avis est **en attente de validation** : il sera publié après vérification par l'équipe.${refRaw && !verified ? "\nLa référence indiquée n'a pas pu être associée à l'une de vos demandes ; l'avis est enregistré sans projet associé." : ""}`)], flags: eph });
  } catch (e) {
    console.error("[AVIS panel]", e);
    await i.reply({ embeds: [em.err("Votre avis n'a pas pu être enregistré. Réessayez plus tard.")], flags: eph });
  }
}

// ───────────────────────────── AVIS : modération (staff) ─────────────────────────────
async function requireStaff(i: ButtonInteraction | ChatInputCommandInteraction | StringSelectMenuInteraction): Promise<boolean> {
  const ok = await isStaffMember(i.member as GuildMember | null, i.memberPermissions);
  if (!ok) await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: eph });
  return ok;
}
async function modCard(avisId?: string) {
  const a = avisId ? await db.avis.findUnique({ where: { id: avisId } })
    : await db.avis.findFirst({ where: { status: "pending" }, orderBy: { createdAt: "asc" } });
  const pending = await db.avis.count({ where: { status: "pending" } });
  if (!a) return { embeds: [em.info("Modération des avis", pending ? "Avis introuvable." : "Aucun avis en attente de validation.")], components: [] };
  const hist = await db.auditLog.findMany({ where: { objetType: "avis", objetId: a.id }, orderBy: { createdAt: "desc" }, take: 4 });
  const e = new EmbedBuilder().setColor(COLORS.green).setTitle(`Avis — ${a.note}/5`).setDescription(a.commentaire ?? "(sans commentaire)")
    .addFields({ name: "Statut", value: { pending: "En attente", approved: "Approuvé", rejected: "Refusé" }[a.status] ?? a.status, inline: true },
      { name: "Auteur", value: a.source === "site" ? `🌐 ${a.auteurNom ?? "Visiteur du site"}` : `<@${a.userId}>`, inline: true },
      { name: "Projet", value: a.verified ? `${a.demandeRef} (vérifié)` : "Non associé", inline: true })
    .setFooter({ text: `${pending} avis en attente` }).setTimestamp(a.createdAt);
  if (hist.length) e.addFields({ name: "Historique", value: hist.map(h => `${h.action} — ${h.auteur ?? "système"} — <t:${Math.floor(h.createdAt.getTime() / 1000)}:R>`).join("\n").slice(0, 1000) });
  const r1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn(`adv:avmod:approve:${a.id}`, "Approuver", ButtonStyle.Success).setDisabled(a.status === "approved"),
    btn(`adv:avmod:reject:${a.id}`, "Refuser", ButtonStyle.Danger).setDisabled(a.status === "rejected"),
    btn(`adv:avmod:${a.hidden ? "show" : "hide"}:${a.id}`, a.hidden ? "Réafficher" : "Masquer"),
    btn(`adv:avmod:${a.featured ? "unfeature" : "feature"}:${a.id}`, a.featured ? "Retirer la mise en avant" : "Mettre en avant").setDisabled(a.status !== "approved"),
    btn(`adv:avmod:del:${a.id}`, "Supprimer", ButtonStyle.Danger),
  );
  const r2 = new ActionRowBuilder<ButtonBuilder>().addComponents(btn("adv:avmod:next:-", "Avis suivant en attente"));
  return { embeds: [e], components: [r1, r2] };
}
export async function avisModerate(i: ChatInputCommandInteraction): Promise<void> {
  if (!(await requireStaff(i))) return;
  await i.reply({ ...(await modCard()), flags: eph });
}
export async function avisModAction(i: ButtonInteraction, action: string, id: string, client: BotClient): Promise<void> {
  if (!(await requireStaff(i))) return;
  try {
    if (action === "next") { await i.update(await modCard()); return; }
    if (action === "del") {
      await i.update({ embeds: [em.warn("Supprimer définitivement cet avis ? Cette action est irréversible.")], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(btn(`adv:avmod:delok:${id}`, "Confirmer la suppression", ButtonStyle.Danger), btn(`adv:avmod:show-card:${id}`, "Annuler"))] });
      return;
    }
    if (action === "delok") {
      await db.avis.delete({ where: { id } });
      await logAudit({ action: "avis.supprime", objetType: "avis", objetId: id, auteur: i.user.id });
      await i.update(await modCard()); return;
    }
    if (action === "show-card") { await i.update(await modCard(id)); return; }
    const r = await moderateAvis(client, id, action as Parameters<typeof moderateAvis>[2], i.user.id);
    const card = await modCard(id);
    await i.update(r.publishedOnDiscord === false ? { ...card, content: "Avis approuvé, mais Discord a refusé la publication dans le salon (permissions du bot ?)." } : { ...card, content: "" });
  } catch (e) {
    await i.reply({ embeds: [em.err(e instanceof Error ? e.message : "Action impossible.")], flags: eph }).catch(() => {});
  }
}

// ───────────────────────────── ABSENCES ─────────────────────────────
export async function isAbsenceManager(member: GuildMember | null, perms: Readonly<import("discord.js").PermissionsBitField> | null): Promise<boolean> {
  if (perms?.has(PermissionFlagsBits.Administrator) || perms?.has(PermissionFlagsBits.ManageGuild)) return true;
  const st = await getSettings();
  return !!member && st.absenceManagerRoleIds.some(r => member.roles.cache.has(r));
}
const STATUT: Record<string, string> = { en_attente: "En attente", acceptee: "Acceptée", refusee: "Refusée", prise_en_compte: "Prise en compte" };

/** Date JJ/MM/AAAA stricte (refuse 31/02, etc.). Retourne minuit local ou null. */
export function parseFrDate(raw: string): Date | null {
  const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return d.getFullYear() === Number(m[3]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[1]) ? d : null;
}

export async function absDeclare(i: ButtonInteraction): Promise<void> {
  if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Cette action est réservée au staff autorisé.")], flags: eph }); return; }
  const m = new ModalBuilder().setCustomId("adv:abs:modal").setTitle("Déclarer une absence");
  const f = (id: string, label: string, ph: string, req: boolean, long = false, max = 100) => new ActionRowBuilder<TextInputBuilder>().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(ph).setRequired(req).setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(max));
  m.addComponents(f("debut", "Date de début (JJ/MM/AAAA)", "Ex : 01/12/2026", true, false, 10), f("fin", "Date de fin prévue (JJ/MM/AAAA)", "Ex : 15/12/2026", true, false, 10),
    f("motif", "Motif (facultatif — jamais publié)", "Visible uniquement des responsables", false, false, 200), f("commentaire", "Commentaire (facultatif)", "", false, true, 500), f("dispo", "Disponibilité pendant l'absence (facultatif)", "Ex : joignable en cas d'urgence", false, false, 200));
  await i.showModal(m);
}
export async function absModal(i: ModalSubmitInteraction, client: BotClient): Promise<void> {
  if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé au staff autorisé.")], flags: eph }); return; }
  const debut = parseFrDate(i.fields.getTextInputValue("debut")), fin = parseFrDate(i.fields.getTextInputValue("fin"));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (!debut || !fin) { await i.reply({ embeds: [em.err("Dates invalides. Utilisez le format JJ/MM/AAAA avec des dates réelles.")], flags: eph }); return; }
  if (debut < today) { await i.reply({ embeds: [em.err("La date de début ne peut pas être dans le passé.")], flags: eph }); return; }
  if (fin < debut) { await i.reply({ embeds: [em.err("La date de fin doit être postérieure ou égale à la date de début.")], flags: eph }); return; }
  if ((fin.getTime() - debut.getTime()) / 86_400_000 > 366) { await i.reply({ embeds: [em.err("Une absence ne peut pas dépasser un an. Contactez un responsable.")], flags: eph }); return; }
  const dup = await db.absence.findFirst({ where: { userId: i.user.id, terminee: false, dateDebut: debut, dateRetourPrevue: fin } });
  if (dup) { await i.reply({ embeds: [em.warn("Cette absence est déjà déclarée.")], flags: eph }); return; }
  const motif = i.fields.getTextInputValue("motif").trim(), commentaire = i.fields.getTextInputValue("commentaire").trim(), dispo = i.fields.getTextInputValue("dispo").trim();
  try {
    const a = await db.absence.create({ data: { userId: i.user.id, motif: motif || "Non précisé", dateDebut: debut, dateRetourPrevue: fin, commentaire: commentaire || null, disponibilite: dispo || null, statut: "en_attente" } });
    await syncAbsencePost(client, a.id);   // post étiqueté dans le forum des absences
    await logAudit({ action: "absence.declaree", objetType: "config", objetId: a.id, auteur: i.user.id, details: `${i.fields.getTextInputValue("debut")} → ${i.fields.getTextInputValue("fin")}` });   // sans motif
    await notifyStudio(client, "absence", { title: "Nouvelle déclaration d'absence", description: `<@${i.user.id}> — du <t:${Math.floor(debut.getTime() / 1000)}:D> au <t:${Math.floor(fin.getTime() / 1000)}:D>\nStatut : en attente. Le détail est consultable par les responsables (panel Absences ou dashboard).`, dedupeKey: a.id });
    await i.reply({ embeds: [em.ok("Votre absence a bien été enregistrée (statut : en attente). Les responsables ont été prévenus.")], flags: eph });
  } catch (e) {
    console.error("[ABSENCE]", e);
    await i.reply({ embeds: [em.err("Votre absence n'a pas pu être enregistrée. Réessayez plus tard.")], flags: eph });
  }
}

async function absList(page = 0) {
  const now = new Date();
  const rows = await db.absence.findMany({ where: { terminee: false, dateRetourPrevue: { gte: new Date(now.getTime() - 86_400_000) } }, orderBy: { dateDebut: "asc" }, take: 25 });
  const embed = new EmbedBuilder().setColor(COLORS.green).setTitle("Gestion des absences").setFooter({ text: "Visible uniquement par vous" });
  if (!rows.length) return { embeds: [embed.setDescription("Aucune absence à venir ou en cours.")], components: [] };
  const line = (a: typeof rows[number]) => `<@${a.userId}> — <t:${Math.floor(a.dateDebut.getTime() / 1000)}:d> → <t:${Math.floor(a.dateRetourPrevue.getTime() / 1000)}:d> — **${STATUT[a.statut] ?? a.statut}**${a.dateDebut <= now ? " (en cours)" : ""}`;
  embed.setDescription(rows.map(line).join("\n").slice(0, 3900));
  void page;
  return { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId("adv:abs:pick").setPlaceholder("Ouvrir une absence").addOptions(rows.map(a => ({ label: `${new Date(a.dateDebut).toLocaleDateString("fr-FR")} → ${a.dateRetourPrevue.toLocaleDateString("fr-FR")} — ${STATUT[a.statut] ?? a.statut}`.slice(0, 100), value: a.id }))))] };
}
export async function absManage(i: ButtonInteraction): Promise<void> {
  if (!(await isAbsenceManager(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé aux responsables autorisés.")], flags: eph }); return; }
  await i.reply({ ...(await absList()), flags: eph });
}
async function absCard(id: string) {
  const a = await db.absence.findUnique({ where: { id } });
  if (!a) return { embeds: [em.err("Absence introuvable.")], components: [] };
  const e = new EmbedBuilder().setColor(COLORS.green).setTitle("Absence").addFields(
    { name: "Membre", value: `<@${a.userId}>`, inline: true }, { name: "Statut", value: STATUT[a.statut] ?? a.statut, inline: true },
    { name: "Période", value: `<t:${Math.floor(a.dateDebut.getTime() / 1000)}:D> → <t:${Math.floor(a.dateRetourPrevue.getTime() / 1000)}:D>`, inline: false },
    { name: "Motif", value: a.motif.slice(0, 500) }, ...(a.commentaire ? [{ name: "Commentaire", value: a.commentaire.slice(0, 500) }] : []),
    ...(a.disponibilite ? [{ name: "Disponibilité", value: a.disponibilite.slice(0, 300) }] : []), ...(a.noteAdmin ? [{ name: "Note administrative", value: a.noteAdmin.slice(0, 500) }] : []));
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn(`adv:abs:set:acceptee:${id}`, "Accepter", ButtonStyle.Success), btn(`adv:abs:set:refusee:${id}`, "Refuser", ButtonStyle.Danger),
    btn(`adv:abs:set:prise_en_compte:${id}`, "Prise en compte"), btn(`adv:abs:note:${id}`, "Ajouter une note"), btn("adv:abs:manage", "Retour à la liste"));
  return { embeds: [e], components: [row] };
}
export async function absPick(i: StringSelectMenuInteraction): Promise<void> {
  if (!(await isAbsenceManager(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé aux responsables autorisés.")], flags: eph }); return; }
  await i.update(await absCard(i.values[0]!));
}
export async function absSet(i: ButtonInteraction, statut: string, id: string, client: BotClient): Promise<void> {
  if (!(await isAbsenceManager(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé aux responsables autorisés.")], flags: eph }); return; }
  if (!STATUT[statut]) { await i.reply({ embeds: [em.err("Statut invalide.")], flags: eph }); return; }
  try {
    const a = await db.absence.update({ where: { id }, data: { statut, traitePar: i.user.id, traiteAt: new Date() } });
    await syncAbsencePost(client, id);     // étiquette de statut mise à jour
    await logAudit({ action: `absence.${statut}`, objetType: "config", objetId: id, auteur: i.user.id });
    const user = await client.users.fetch(a.userId).catch(() => null);
    await user?.send({ embeds: [em.info("Votre absence", `Votre déclaration d'absence a été marquée : **${STATUT[statut]}**.`)] }).catch(() => {});   // sans motif, best-effort
    await i.update(await absCard(id));
  } catch (e) { await i.reply({ embeds: [em.err("Mise à jour impossible.")], flags: eph }).catch(() => {}); console.error("[ABSENCE set]", e); }
}
export async function absNoteOpen(i: ButtonInteraction, id: string): Promise<void> {
  if (!(await isAbsenceManager(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé aux responsables autorisés.")], flags: eph }); return; }
  const m = new ModalBuilder().setCustomId(`adv:abs:notem:${id}`).setTitle("Note administrative");
  m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("note").setLabel("Note (visible des responsables)").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)));
  await i.showModal(m);
}
export async function absNoteSave(i: ModalSubmitInteraction, id: string): Promise<void> {
  if (!(await isAbsenceManager(i.member as GuildMember | null, i.memberPermissions))) { await i.reply({ embeds: [em.err("Réservé aux responsables autorisés.")], flags: eph }); return; }
  try {
    await db.absence.update({ where: { id }, data: { noteAdmin: i.fields.getTextInputValue("note").trim(), traitePar: i.user.id, traiteAt: new Date() } });
    await logAudit({ action: "absence.note", objetType: "config", objetId: id, auteur: i.user.id });
    await i.reply({ ...(await absCard(id)), flags: eph });
  } catch { await i.reply({ embeds: [em.err("Note non enregistrée.")], flags: eph }); }
}
// ═════ fin de la fusion ═════

// ═════ fusionné depuis src/studio/panels/demandeTicket.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/demandeTicket.ts — Relie une demande du site à UN ticket Discord (jamais deux)
//  • bouton « 🎫 Ouvrir le ticket » sur la notification de chaque demande du site (adv:dt:<id>)
//  • commande /demande <référence> : retrouver une demande depuis Discord (même bouton)
// Le ticket reprend la formule, les réponses et la durée / résolution / format souhaités (préférences à confirmer).
// Réservé au staff (vérifié côté serveur à chaque clic).
// ═══════════════════════════════════════════════════════════════════════════════
export const demandeTicketRow = (demandeId: string, hasTicket = false) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`adv:dt:${demandeId}`).setStyle(hasTicket ? ButtonStyle.Secondary : ButtonStyle.Success).setLabel(hasTicket ? "Voir le ticket" : "🎫 Ouvrir le ticket"),
  );

const opening = new Set<string>();   // anti double-clic : un seul ticket même si deux membres du staff cliquent en même temps
const parse = (s: string | null | undefined): Record<string, unknown> => { try { const v = JSON.parse(s ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };

export async function openDemandeTicket(i: ButtonInteraction, demandeId: string, client: BotClient): Promise<void> {
  if (!i.guild) { await i.reply({ embeds: [em.err("À utiliser sur le serveur.")], flags: MessageFlags.Ephemeral }); return; }
  if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
    await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral }); return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (opening.has(demandeId)) { await i.editReply({ embeds: [em.info("Ticket en cours de création", "Un autre membre de l'équipe est déjà en train de l'ouvrir.")] }); return; }
  opening.add(demandeId);
  try {
    const d = await db.demande.findUnique({ where: { id: demandeId } });
    if (!d) { await i.editReply({ embeds: [em.err("Cette demande n'existe plus.")] }); return; }

    // Un seul ticket par demande
    if (d.ticketChannelId) {
      const ch = await i.guild.channels.fetch(d.ticketChannelId).catch(() => null);
      if (ch) { await i.editReply({ embeds: [em.info("Ticket déjà ouvert", `La demande **${d.ref}** a déjà son ticket : <#${ch.id}>`)] }); return; }
    }
    const panel = await db.ticketPanel.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
    if (!panel) { await i.editReply({ embeds: [em.err("Le système de tickets n'est pas encore configuré : publiez le panel de tickets (/setup).")] }); return; }

    const meta = parse(d.donnees);
    // Le ticket est construit depuis l'INSTANTANÉ enregistré avec la demande (indépendant du catalogue actuel) ; anciennes demandes : texte de la demande.
    const lines = Array.isArray(meta["lines"]) ? (meta["lines"] as RequestLine[]).filter(l => l && typeof l.label === "string" && typeof l.value === "string") : null;
    const data: Record<string, string> = ticketDataFromSnapshot({
      label: typeof meta["label"] === "string" ? meta["label"] : d.typePub, marque: d.marque, demandeur: d.demandeur, duree: d.duree, format: d.format,
      lines, fallbackText: d.description,
    });
    data["_demandeId"] = d.id;
    const email = (d.contact ?? "").split(" (")[0]?.trim();
    if (email) data["contact"] = email;

    const wanted = typeof meta["ticketCategory"] === "string" ? meta["ticketCategory"] : "devis";
    // catégorie du service : une des cinq d'origine OU une catégorie dynamique ACTIVE (base) ; sinon « devis »
    const category = (await isTicketCategoryAvailable(wanted)) ? wanted : "devis";

    // Propriétaire du ticket : le client s'il a lié Discord à son compte et s'il est sur le serveur ; sinon le membre du staff (le client est joint par e-mail)
    let ownerId = i.user.id, clientIn = false;
    if (d.siteUserId) {
      const u = await db.siteUser.findUnique({ where: { id: d.siteUserId } }).catch(() => null);
      const m = u?.discordId ? await i.guild.members.fetch(u.discordId).catch(() => null) : null;
      if (m) { ownerId = m.id; clientIn = true; }
    }
    const { createTicket } = await import("../../tickets/ticketManager.js");
    const t = await createTicket({ guild: i.guild, userId: ownerId, panelId: panel.id, category, data, botId: client.user!.id, skipDuplicateRule: true });
    await i.editReply({ embeds: [em.info("Ticket créé", `Demande **${d.ref}** → <#${t.channelId}>\n${clientIn ? "Le client a accès à ce salon." : "Le client n'est pas sur ce salon (demande sans Discord lié) : répondez-lui par e-mail ; ce salon est l'espace de travail de l'équipe."}`)] });
  } catch (e) {
    console.error("[DEMANDE→TICKET]", e instanceof Error ? e.message : e);
    await i.editReply({ embeds: [em.err("Le ticket n'a pas pu être créé. Réessayez ou ouvrez-le manuellement.")] }).catch(() => {});
  } finally { opening.delete(demandeId); }
}

/** Embed de synthèse d'une demande (commande /demande). */
export function demandeEmbed(d: { ref: string; prestationNom?: string | null; typePub: string | null; statut: string; contact: string | null; marque: string | null; duree: string | null; format: string | null; description: string | null; ticketChannelId: string | null; demandeur: string | null; source: string | null }): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.green).setTitle(`Demande ${d.ref}`).setDescription((d.description ?? "—").slice(0, 3000))
    .addFields(
      { name: "Formule", value: d.typePub ?? "—", inline: true }, { name: "Statut", value: d.statut, inline: true }, { name: "Origine", value: d.source ?? "—", inline: true },
      ...(d.prestationNom ? [{ name: "Prestation", value: d.prestationNom, inline: true }] : []),
      { name: "Client", value: `${d.demandeur ?? "—"}\n${d.contact ?? "—"}`, inline: true }, { name: "Marque / projet", value: d.marque ?? "—", inline: true },
      ...((d.duree || d.format) ? [{ name: "Préférences vidéo (à confirmer)", value: [d.duree, d.format].filter(Boolean).join(" · "), inline: true }] : []),
      { name: "Ticket", value: d.ticketChannelId ? `<#${d.ticketChannelId}>` : "Aucun ticket ouvert", inline: false },
    );
}
// ═════ fin de la fusion ═════

// ═════ fusionné depuis src/studio/panels/browse.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/panels/browse.ts — Navigation dans les services et prestations (lecture en base à chaque clic)
// Pagination : 5 prestations par page, menu de sélection limité à la page courante
// (respecte les limites Discord : 25 options par menu, 5 rangées de composants).
// ═══════════════════════════════════════════════════════════════════════════════
const PER_PAGE = 5;

/** Répond en éphémère depuis un panel public, ou met à jour le message éphémère en cours de navigation. */
export async function respond(i: MessageComponentInteraction, payload: Omit<InteractionReplyOptions, "flags">): Promise<void> {
  // Un message « composants V2 » (panel Services / Prestations ouvert en éphémère) ne peut pas être converti en embeds par update() :
  // dans ce cas on répond par un NOUVEAU message éphémère.
  const isV2 = i.message.flags.has(MessageFlags.IsComponentsV2);
  if (i.message.flags.has(MessageFlags.Ephemeral) && !isV2) await i.update(payload as never);
  else await i.reply({ ...payload, flags: MessageFlags.Ephemeral });
}
const btn = (id: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

/** Fiche d'un SERVICE du catalogue : description, points forts, mention IA officielle (publicité), prestations et commande. */
async function showService(i: StringSelectMenuInteraction, key: string): Promise<void> {
  const c = await getCatalogue();
  const s = c.services.find(x => x.key === key && x.actif);
  if (!s) { await respond(i, { embeds: [em.warn("Ce service n'est plus disponible.")] }); return; }
  const count = (await activePrestations(`s_${key}`)).length;
  const points = s.points.map(p => `• ${p.fr}`).join("\n");
  const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio  |  Services", iconURL: BOT_LOGO })
    .setTitle(s.nom.fr).setDescription([s.description.fr, points].filter(Boolean).join("\n\n") || "Contactez-nous pour en savoir plus sur ce service.")
    .setFooter({ text: count ? `${count} prestation(s) actuellement proposée(s) — chaque projet est étudié individuellement` : "Chaque projet est étudié individuellement" });
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (count) row.addComponents(btn(`adv:pre:list:s_${key}:0`, "Voir les prestations", ButtonStyle.Primary));
  if (formulasForService(c, key).choices.length) row.addComponents(btn(`adv:f:commande:s_${key}`, "Commander ce service", count ? ButtonStyle.Secondary : ButtonStyle.Primary));
  row.addComponents(btn("adv:f:devis:-", "Demander un devis"));
  await respond(i, { embeds: [e], components: [row] });
}

export async function showCategory(i: StringSelectMenuInteraction): Promise<void> {
  if (i.values[0]!.startsWith("s_")) { await showService(i, i.values[0]!.slice(2)); return; }
  const cat = await db.serviceCategorie.findUnique({ where: { id: i.values[0]! } });
  if (!cat || !cat.actif || !cat.visibleDiscord) { await respond(i, { embeds: [em.warn("Cette catégorie n'est plus disponible.")] }); return; }
  const count = (await activePrestations(cat.id)).length;
  const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio  |  Services", iconURL: BOT_LOGO })
    .setTitle(cat.nom).setDescription(cat.description ?? "Contactez-nous pour en savoir plus sur cette catégorie.")
    .setFooter({ text: count ? `${count} prestation(s) actuellement proposée(s)` : "Aucune prestation active dans cette catégorie pour le moment — chaque projet reste étudié individuellement" });
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (count) row.addComponents(btn(`adv:pre:list:${cat.id}:0`, "Voir les prestations", ButtonStyle.Primary));
  row.addComponents(btn("adv:f:commande:-", "Démarrer un projet", count ? ButtonStyle.Secondary : ButtonStyle.Primary), btn("adv:f:devis:-", "Demander un devis"));
  await respond(i, { embeds: [e], components: [row] });
}

/** Titre d'une liste : nom du service (catalogue), de la catégorie, ou « Toutes les prestations ». */
async function scopeTitle(scope: string | null, categorieNom?: string | null): Promise<string> {
  if (!scope) return "Toutes les prestations";
  if (scope === "s_other") return "Autres prestations";
  if (scope.startsWith("s_")) return (await getCatalogue()).services.find(x => x.key === scope.slice(2))?.nom.fr ?? "Prestations";
  return categorieNom ?? "Prestations";
}

export async function prestationListPayload(cat: string, pageRaw: number): Promise<Omit<InteractionReplyOptions, "flags">> {
  const catId = cat === "all" ? null : cat;
  const all = await activePrestations(catId);
  if (!all.length) return { embeds: [em.info("Prestations", "Aucune prestation active pour le moment. Vous pouvez démarrer un projet personnalisé ou demander un devis depuis le panel.")], components: [] };
  const pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
  const page = Math.min(Math.max(0, pageRaw), pages - 1);
  const slice = all.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);
  const e = new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio  |  Prestations", iconURL: BOT_LOGO })
    .setTitle(await scopeTitle(catId, slice[0]?.categorie?.nom))
    .setDescription(slice.map(p => `**${p.nom}**${prixLabel(p) ? ` — ${prixLabel(p)}` : ""}\n${p.description.replace(/\s+/g, " ").slice(0, 110)}${p.description.length > 110 ? "…" : ""}`).join("\n\n"))
    .setFooter({ text: `Page ${page + 1}/${pages} — choisissez une prestation pour voir sa fiche` });
  const menu = new StringSelectMenuBuilder().setCustomId(`adv:pre:pick:${cat}:${page}`).setPlaceholder("Ouvrir la fiche d'une prestation")
    .addOptions(slice.map(p => ({ label: p.nom.slice(0, 100), value: p.id, ...(prixLabel(p) ? { description: prixLabel(p)!.slice(0, 100) } : {}) })));
  const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn(`adv:pre:list:${cat}:${page - 1}`, "Précédent").setDisabled(page === 0),
    btn(`adv:pre:list:${cat}:${page + 1}`, "Suivant").setDisabled(page >= pages - 1),
    btn("adv:f:devis:-", "Demander un devis"),
  );
  return { embeds: [e], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu), nav] };
}

export async function listPrestations(i: ButtonInteraction | StringSelectMenuInteraction, cat: string, pageRaw: number): Promise<void> {
  await respond(i, await prestationListPayload(cat, pageRaw));
}

export async function showPrestation(i: StringSelectMenuInteraction, cat: string, page: number): Promise<void> {
  const p = await getActivePrestation(i.values[0]!);
  if (!p) { await respond(i, { embeds: [em.warn("Cette prestation n'est plus disponible.")], components: [] }); return; }
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    btn(`adv:f:commande:${p.id}`, "Demander cette prestation", ButtonStyle.Primary),
    btn(`adv:f:devis:${p.id}`, "Demander un devis"),
    btn(`adv:pre:list:${cat}:${page}`, "Retour à la liste"),
  );
  await respond(i, { embeds: [prestationEmbed(p)], components: [row] });
}

/** « Commander » / « Devis » depuis le panel central : choisir une prestation ou un projet personnalisé. */
export async function chooseThenForm(i: ButtonInteraction, kind: "commande" | "devis"): Promise<void> {
  if (kind === "commande") {
    // Commande : on choisit une FORMULE du catalogue (les questions s'adaptent) ; services désactivés = formules absentes
    const formulas = availableFormules(await getCatalogue()).slice(0, 25);
    const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
    if (formulas.length) rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId("adv:f:fpick:-").setPlaceholder("Choisir une formule")
        .addOptions(formulas.map(f => ({ label: f.nom.fr.slice(0, 100), value: f.key, ...(f.description.fr ? { description: f.description.fr.slice(0, 100) } : {}) })))));
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
      btn("adv:f:commande:custom", "Projet personnalisé", formulas.length ? ButtonStyle.Secondary : ButtonStyle.Primary), btn("adv:pre:list:all:0", "Voir le catalogue")));
    await i.reply({
      embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("Passer une commande")
        .setDescription(formulas.length ? "Choisissez ce que vous souhaitez commander : les questions s'adaptent à votre choix. Une formule combinée donne une seule demande et un seul ticket." : "Décrivez votre projet : l'équipe l'étudiera et reviendra vers vous.")],
      components: rows, flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const list = (await activePrestations(null)).slice(0, 24);
  const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (list.length) rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`adv:f:pick:${kind}`).setPlaceholder("Choisir une prestation")
      .addOptions(list.map(p => ({ label: p.nom.slice(0, 100), value: p.id, ...(prixLabel(p) ? { description: prixLabel(p)!.slice(0, 100) } : {}) })))));
  const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(btn(`adv:f:${kind}:-`, "Projet personnalisé", list.length ? ButtonStyle.Secondary : ButtonStyle.Primary));
  if (list.length >= 24) actions.addComponents(btn("adv:pre:list:all:0", "Voir tout le catalogue"));
  rows.push(actions);
  await i.reply({
    embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle(kind === "devis" ? "Demande de devis" : "Passer une commande")
      .setDescription(list.length ? "Choisissez une prestation du catalogue, ou décrivez un projet personnalisé." : "Décrivez votre projet : l'équipe l'étudiera et reviendra vers vous.")],
    components: rows, flags: MessageFlags.Ephemeral,
  });
}
// ═════ fin de la fusion ═════

const isKind = (v: string | undefined): v is FormKind => v === "commande" || v === "devis";

async function centralAction(i: import("discord.js").ButtonInteraction, action: string): Promise<void> {
  switch (action) {
    case "services":    { const { _panelId, ...p } = await buildPanel("services", i.channelId); void _panelId; await i.reply(asEphemeral(p)); return; }
    case "prestations": { const { _panelId, ...p } = await buildPanel("prestations", i.channelId); void _panelId; await i.reply(asEphemeral(p)); return; }
    case "commande":    await chooseThenForm(i, "commande"); return;
    case "devis":       await chooseThenForm(i, "devis"); return;
    case "avis":        await avisOpen(i); return;
    case "absence":     await absDeclare(i); return;
    case "ticket": {
      const panel = await db.ticketPanel.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
      if (!panel) { await i.reply({ embeds: [em.err("Le système de tickets n'est pas encore configuré. Un administrateur doit publier le panel de tickets.")], flags: MessageFlags.Ephemeral }); return; }
      const { buildPremiumSelectRow } = await import("../../tickets/ticketManager.js");
      await i.reply({ embeds: [em.info("Ouvrir un ticket", "Choisissez la catégorie de votre demande. Un salon privé sera créé, visible uniquement par vous et l'équipe.")], components: [buildPremiumSelectRow(panel.id)], flags: MessageFlags.Ephemeral });
      return;
    }
    case "contact": {
      const st = await getSettings();
      const lines = [st.contactUrl && `Contact : ${st.contactUrl}`, st.discordInviteUrl && `Serveur Discord : ${st.discordInviteUrl}`, st.siteUrl && `Site : ${st.siteUrl}`].filter(Boolean);
      await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.green).setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO }).setTitle("Contacter l'équipe")
        .setDescription((lines.length ? lines.join("\n") + "\n\n" : "") + "Pour échanger directement avec l'équipe, ouvrez un ticket depuis le panel : un salon privé sera créé.")], flags: MessageFlags.Ephemeral });
      return;
    }
  }
  await i.reply({ embeds: [em.err("Action inconnue.")], flags: MessageFlags.Ephemeral });
}

/** Retourne true si l'interaction appartient au système « adv: » (et a été traitée). */
export async function routeAdvision(interaction: Interaction, client: BotClient): Promise<boolean> {
  if (!("customId" in interaction)) return false;
  const id = interaction.customId;
  if (!id.startsWith("adv:")) return false;
  const p = id.split(":");   // adv:<scope>:...

  if (interaction.isButton()) {
    switch (p[1]) {
      case "c":    await centralAction(interaction, p[2] ?? ""); return true;
      case "pre":  if (p[2] === "list") { await listPrestations(interaction, p[3] ?? "all", Number(p[4] ?? 0)); return true; } break;
      case "f":    if (isKind(p[2])) { await startForm(interaction, p[2], p[3] && p[3] !== "-" ? p[3] : null); return true; } break;
      case "fm":
        if (!isKind(p[3])) break;
        if (p[2] === "next")   { await formNext(interaction, p[3], Number(p[4] ?? 1)); return true; }
        if (p[2] === "ok")     { await formConfirm(interaction, p[3], client); return true; }
        if (p[2] === "cancel") { await formCancel(interaction, p[3]); return true; }
        break;
      case "avis":  if (p[2] === "open") { await avisOpen(interaction); return true; } if (p[2] === "star") { await avisStar(interaction, Number(p[3])); return true; } break;
      case "dt":    await openDemandeTicket(interaction, p[2] ?? "", client); return true;
      case "avmod": await avisModAction(interaction, p[2] ?? "", p[3] ?? "", client); return true;
      case "abs":
        if (p[2] === "declare") { await absDeclare(interaction); return true; }
        if (p[2] === "manage")  { await absManage(interaction); return true; }
        if (p[2] === "set")     { await absSet(interaction, p[3] ?? "", p[4] ?? "", client); return true; }
        if (p[2] === "note")    { await absNoteOpen(interaction, p[3] ?? ""); return true; }
        break;
    }
  } else if (interaction.isStringSelectMenu()) {
    if (p[1] === "svc" && p[2] === "select") { await showCategory(interaction); return true; }
    if (p[1] === "pre" && p[2] === "cat")    { await listPrestations(interaction, interaction.values[0] ?? "all", 0); return true; }
    if (p[1] === "pre" && p[2] === "pick")   { await showPrestation(interaction, p[3] ?? "all", Number(p[4] ?? 0)); return true; }
    if (p[1] === "f" && p[2] === "pick" && isKind(p[3])) { await startForm(interaction, p[3], interaction.values[0] ?? null); return true; }
    if (p[1] === "f" && p[2] === "opt" && p[3]) { await chooseOptions(interaction, p[3]); return true; }
    if (p[1] === "f" && p[2] === "fpick")   { await formulaPicked(interaction, p[3] && p[3] !== "-" ? p[3] : null); return true; }
    if (p[1] === "abs" && p[2] === "pick")   { await absPick(interaction); return true; }
  } else if (interaction.isModalSubmit()) {
    if (p[1] === "fm" && isKind(p[2])) { await formModal(interaction, p[2], Number(p[3] ?? 1)); return true; }
    if (p[1] === "avis" && p[2] === "modal") { await avisModal(interaction, Number(p[3]), client); return true; }
    if (p[1] === "abs" && p[2] === "modal")  { await absModal(interaction, client); return true; }
    if (p[1] === "abs" && p[2] === "notem")  { await absNoteSave(interaction, p[3] ?? ""); return true; }
  }
  if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
    await interaction.reply({ embeds: [em.err("Cette action n'est plus disponible. Republiez ou actualisez le panel.")], flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  void respond;
  return true;
}
