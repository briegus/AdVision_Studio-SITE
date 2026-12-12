// ═══════════════════════════════════════════════════════════════════════════════
// studio/mailRetry.ts — E-mails d'une demande du site (copie au studio + confirmation client) AVEC nouvelle tentative
//
// L'état d'envoi est conservé dans le JSON `donnees` de la demande (aucune migration de base) :
//   _email, studioSent, clientSent, _mailPending, _mailTries.
// Un job (ready.ts) relance toutes les 5 min les demandes dont l'envoi a échoué (8 tentatives max, 3 jours max).
// Aucune fonction ne lève d'erreur : la demande est déjà enregistrée.
// ═══════════════════════════════════════════════════════════════════════════════
import { db } from "../services/database.js";
import { mailerConfigured, sendMail, studioInbox, demandeStudioMail, demandeClientMail, type DemandeMailData } from "../services/mailer.js";

// ═════ fusionné depuis src/studio/jobClock.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/jobClock.ts — « horloges » des tâches périodiques : ne réveiller Neon QUE s'il y a quelque chose à faire.
//
// Problème d'origine : giveaways (15 s), rappels (30 s), bans temporaires (60 s), relances (2 et 5 min), présence (2 min)… interrogeaient la
// base en permanence. Neon (offre gratuite) ne se met en veille qu'après 5 min SANS requête : il restait donc allumé 24 h/24, soit environ
// 180 heures de calcul par mois à 0,25 CU pour un quota de 100 : suspension en milieu de mois.
//
// Principe : le bot et l'API tournent dans UN SEUL processus, donc toute création (rappel, giveaway, ban temporaire, demande) passe par lui.
// On garde en mémoire la PROCHAINE échéance connue ; la tâche ne touche la base que lorsque cette échéance est atteinte.
// Filets de sécurité : lecture initiale au démarrage, et re-lecture complète toutes les 2 h (reconcile) si une création nous avait échappé.
// Précision conservée : un rappel ou un giveaway est toujours traité dans la seconde(s) qui suit son échéance (pas de retard de 15 min).
// ═══════════════════════════════════════════════════════════════════════════════

/** Prochaine échéance connue (en ms). `loaded` = false : jamais lue en base → la tâche doit la lire (démarrage, ou après reconcile). */
export class NextDue {
  private at: number | null = null;
  private loaded = false;
  /** Faut-il interroger la base maintenant ? */
  due(now: number = Date.now()): boolean { return !this.loaded || (this.at !== null && this.at <= now); }
  /** Après lecture en base : prochaine échéance restante (null = rien de prévu). */
  set(next: Date | number | null): void { this.at = next === null ? null : +next; this.loaded = true; }
  /** Une création vient d'avoir lieu : l'échéance n'est retenue que si elle est plus proche. */
  note(when: Date | number): void {
    const t = +when;
    if (!this.loaded) return;                      // pas encore lue : la lecture initiale la verra
    this.at = this.at === null ? t : Math.min(this.at, t);
  }
  /** Oblige la prochaine passe à relire la base (reconcile). */
  invalidate(): void { this.loaded = false; }
  get next(): number | null { return this.at; }
  get isLoaded(): boolean { return this.loaded; }
}

/** Tâche de relance : inactive tant qu'aucune demande n'est en attente. */
export class Armed {
  private on = true;                               // armée au démarrage : une vérification initiale
  due(): boolean { return this.on; }
  arm(): void { this.on = true; }
  disarm(): void { this.on = false; }
}

export const clock = {
  reminders: new NextDue(),
  giveaways: new NextDue(),
  tempbans: new NextDue(),
  notifyRetry: new Armed(),
  mailRetry: new Armed(),
};

/** À appeler quand une demande vient d'être créée : les relances d'e-mail et de notification redeviennent actives. */
export function armRetries(): void { clock.notifyRetry.arm(); clock.mailRetry.arm(); }

/** Re-lecture complète (filet de sécurité), à lancer rarement. */
export function reconcileAll(): void {
  clock.reminders.invalidate(); clock.giveaways.invalidate(); clock.tempbans.invalidate();
  armRetries();
}

/** Récapitulatif hebdomadaire : fenêtre d'envoi = lundi à partir de 8 h (Paris). Évalué en mémoire, sans base, avant toute lecture. */
export const RECONCILE_MS = 2 * 3_600_000;

/** Intervalles (ms). Les tâches « précises » restent rapides MAIS ne touchent la base que si une échéance est atteinte. */
export const JOB_INTERVALS = {
  giveaways: 15_000, reminders: 30_000, tempbans: 60_000,
  notifyRetry: 120_000, mailRetry: 300_000,
  autoClose: 15 * 60_000,          // était 5 min : seuils en heures, un retard de quelques minutes est sans effet
  absences: 6 * 3_600_000,         // était 1 h : la clôture a déjà 1 jour de grâce
  recap: 30 * 60_000,              // inchangé, mais la fenêtre du lundi est vérifiée en mémoire (aucune requête hors lundi 8 h)
  adminPurge: 6 * 3_600_000,       // était 10 min : ne supprime que des lignes expirées depuis plus de 7 jours
  presence: 120_000,               // inchangé : la rotation n'interroge plus la base (configuration en cache)
} as const;
// ═════ fin de la fusion ═════

export const MAIL_MAX_TRIES = 8;
const inFlight = new Set<string>();

interface MailMeta { _email?: string; lang?: string; studioSent?: boolean; clientSent?: boolean; _mailPending?: boolean; _mailTries?: number; [k: string]: unknown }
const parse = (s: string | null | undefined): MailMeta => { try { const v = JSON.parse(s ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };

export async function sendDemandeMails(demandeId: string): Promise<void> {
  if (inFlight.has(demandeId)) return;
  inFlight.add(demandeId);
  try {
    const d = await db.demande.findUnique({ where: { id: demandeId } });
    if (!d) return;
    const meta = parse(d.donnees);
    const email = meta._email;
    if (!email) return;
    const tries = (meta._mailTries ?? 0) + 1;
    const data: DemandeMailData = {
      ref: d.ref, name: d.demandeur, email, marque: d.marque, type: d.typePub, format: d.format, duree: d.duree,
      budget: d.budget, message: d.description, lang: meta.lang === "en" ? "en" : "fr",
    };
    if (!mailerConfigured()) {
      console.error(`[MAIL] ${d.ref} : fournisseur d'e-mail non configuré (tentative ${tries}).`);
    } else {
      const inbox = studioInbox();
      if (!inbox) meta.studioSent = true;
      else if (!meta.studioSent) {
        try { await sendMail({ to: inbox, ...demandeStudioMail(data) }); meta.studioSent = true; }
        catch (e) { console.error(`[MAIL] ${d.ref} copie studio échouée :`, e instanceof Error ? e.message : e); }
      }
      if (!meta.clientSent) {
        try { await sendMail({ to: email, ...demandeClientMail(data) }); meta.clientSent = true; }
        catch (e) { console.error(`[MAIL] ${d.ref} confirmation client échouée :`, e instanceof Error ? e.message : e); }
      }
    }
    meta._mailTries = tries;
    meta._mailPending = !(meta.studioSent && meta.clientSent) && tries < MAIL_MAX_TRIES;
    await db.demande.update({ where: { id: demandeId }, data: { donnees: JSON.stringify(meta) } });
  } catch (e) {
    console.error("[MAIL] envoi des e-mails de demande impossible :", e instanceof Error ? e.message : e);
  } finally {
    inFlight.delete(demandeId);
  }
}

/** Relance les e-mails échoués (appelé par le job de ready.ts). */
/** Retourne le nombre de demandes encore en attente d'e-mail (0 → la tâche de relance se désarme). */
export async function retryPendingMails(): Promise<number> {
  const rows = await db.demande.findMany({
    where: { source: "site", donnees: { contains: "\"_mailPending\":true" }, createdAt: { gte: new Date(Date.now() - 3 * 86_400_000) } },
    orderBy: { createdAt: "asc" }, take: 10,
  });
  for (const r of rows) await sendDemandeMails(r.id);
  return rows.length;
}

// ───────── (ex src/studio/statusMail.ts, regroupé : limite de 100 fichiers par dépôt GitHub) ─────────
// ═══════════════════════════════════════════════════════════════════════════════
// studio/statusMail.ts — Contenu (FR/EN) de l'e-mail envoyé au client quand le statut de sa demande change.
// Fonctions PURES (aucun accès base / réseau) : testées dans statusMail.test.ts.
// Message transactionnel lié à SA demande : aucun contenu commercial, aucun lien de suivi externe.
// ═══════════════════════════════════════════════════════════════════════════════
export type Lang = "fr" | "en";
/** Statuts qui déclenchent un e-mail. « nouvelle » n'en déclenche pas : le client vient de la déposer. */
export const MAILED_STATUTS = ["en_cours", "traitee", "refusee"] as const;
export type MailedStatut = (typeof MAILED_STATUTS)[number];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const clean = (s: string, n: number) => s.replace(/[\r\n\u0000-\u001f]+/g, " ").trim().slice(0, n);

export function isMailedStatut(s: string): s is MailedStatut {
  return (MAILED_STATUTS as readonly string[]).includes(s);
}

/** Première adresse e-mail trouvée dans un texte du type « jean@exemple.fr (e-mail vérifié) ». */
export function extractEmail(contact: string | null | undefined): string | null {
  const m = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}/.exec(contact ?? "");
  return m ? m[0].toLowerCase() : null;
}

export function statusMail(o: { ref: string; statut: string; name?: string | null; lang: Lang }): { subject: string; text: string; html: string } | null {
  if (!isMailedStatut(o.statut)) return null;
  const fr = o.lang === "fr";
  const ref = clean(o.ref, 20);
  const name = clean(o.name ?? "", 80);
  const hello = fr ? (name ? `Bonjour ${name},` : "Bonjour,") : (name ? `Hello ${name},` : "Hello,");
  const sign = fr ? "— AdVision Studio · Votre histoire, montée. Votre communauté, bâtie." : "— AdVision Studio · Your story, edited. Your community, built.";
  const auto = fr
    ? "Ceci est un message automatique lié à votre demande. Vous pouvez aussi suivre son avancement depuis votre compte sur notre site."
    : "This is an automatic message about your request. You can also follow its progress from your account on our site.";

  const body: Record<MailedStatut, { fr: [string, string]; en: [string, string] }> = {
    en_cours: {
      fr: [`Votre demande ${ref} est en cours`, `Bonne nouvelle : notre équipe a commencé à travailler sur votre demande ${ref}. Nous revenons vers vous dès que nous avons du nouveau ou si une précision nous est nécessaire.`],
      en: [`Your request ${ref} is in progress`, `Good news: our team has started working on your request ${ref}. We will get back to you as soon as there is news or if we need a detail from you.`],
    },
    traitee: {
      fr: [`Votre demande ${ref} a été traitée`, `Votre demande ${ref} est maintenant traitée. Si vous souhaitez un ajustement ou avez une question, répondez simplement à ce message ou écrivez-nous sur notre site.`],
      en: [`Your request ${ref} has been handled`, `Your request ${ref} is now handled. If you would like an adjustment or have a question, simply reply to this message or write to us on our site.`],
    },
    refusee: {
      fr: [`Au sujet de votre demande ${ref}`, `Après étude, nous ne pouvons malheureusement pas donner suite à votre demande ${ref} en l'état. N'hésitez pas à nous écrire pour en discuter : une autre formule est peut-être possible.`],
      en: [`About your request ${ref}`, `After review, we are unfortunately unable to proceed with your request ${ref} as it stands. Feel free to write to us to discuss it: another option may be possible.`],
    },
  };
  const [subject, para] = body[o.statut][o.lang];
  const text = `${hello}\n\n${para}\n\n${auto}\n\n${sign}`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#111"><p>${esc(hello)}</p><p>${esc(para)}</p><p style="color:#666;font-size:13px">${esc(auto)}</p><p style="color:#666;font-size:13px">${esc(sign)}</p></div>`;
  return { subject, text, html };
}
