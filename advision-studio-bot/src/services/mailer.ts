// ═══════════════════════════════════════════════════════════════════════════════
// services/mailer.ts — Envoi d'e-mails transactionnels (code de vérification du site)
//
// Pourquoi une API HTTP et pas du SMTP ? Render (offre gratuite) bloque les ports SMTP sortants
// (25/465/587) : nodemailer échouerait en silence. Les API HTTP (port 443) passent partout.
//
// Deux fournisseurs supportés, choisis automatiquement selon la variable d'env renseignée :
//   • RESEND_API_KEY  → https://resend.com   (gratuit 3 000 mails/mois ; domaine à vérifier pour écrire à n'importe qui)
//   • BREVO_API_KEY   → https://brevo.com    (gratuit 300 mails/jour ; il suffit de valider une adresse expéditrice)
// + MAIL_FROM_EMAIL (obligatoire) et MAIL_FROM_NAME (facultatif).
// ═══════════════════════════════════════════════════════════════════════════════

export interface MailInput { to: string; subject: string; text: string; html?: string }

export function mailerConfigured(): boolean {
  return Boolean((process.env["RESEND_API_KEY"] || process.env["BREVO_API_KEY"]) && process.env["MAIL_FROM_EMAIL"]);
}

export async function sendMail(m: MailInput): Promise<void> {
  const fromEmail = process.env["MAIL_FROM_EMAIL"];
  const fromName  = process.env["MAIL_FROM_NAME"] || "AdVision Studio";
  if (!fromEmail) throw new Error("MAIL_FROM_EMAIL non configuré (adresse expéditrice).");

  const resend = process.env["RESEND_API_KEY"];
  const brevo  = process.env["BREVO_API_KEY"];
  if (!resend && !brevo) throw new Error("Aucun fournisseur e-mail configuré (RESEND_API_KEY ou BREVO_API_KEY).");

  let res: Response;
  if (resend) {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resend}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${fromEmail}>`, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }),
      signal: AbortSignal.timeout(12_000),
    });
  } else {
    res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": brevo!, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: { email: fromEmail, name: fromName }, to: [{ email: m.to }], subject: m.subject, textContent: m.text, ...(m.html ? { htmlContent: m.html } : {}) }),
      signal: AbortSignal.timeout(12_000),
    });
  }

  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 400);
    // Le détail va dans les logs du bot (jamais renvoyé au visiteur).
    throw new Error(`Envoi e-mail refusé par ${resend ? "Resend" : "Brevo"} (HTTP ${res.status}) : ${body}`);
  }
  console.log(`[MAIL] ✅ e-mail accepté par ${resend ? "Resend" : "Brevo"} (HTTP ${res.status})`);   // ni destinataire ni contenu dans les logs
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** Mail du code à 6 chiffres (FR/EN). */
export function verificationMail(name: string, code: string, lang: "fr" | "en"): { subject: string; text: string; html: string } {
  const fr = lang === "fr";
  const subject = fr ? `Votre code de vérification AdVision Studio : ${code}` : `Your AdVision Studio verification code: ${code}`;
  const text = fr
    ? `Bonjour ${name},\n\nVotre code de vérification AdVision Studio est : ${code}\n\nIl est valable 10 minutes. Saisissez-le sur le site pour confirmer votre adresse et envoyer votre demande.\nSi vous n'êtes pas à l'origine de cette demande, ignorez simplement ce message.\n\n— AdVision Studio · Votre histoire, montée. Votre communauté, bâtie.`
    : `Hello ${name},\n\nYour AdVision Studio verification code is: ${code}\n\nIt is valid for 10 minutes. Enter it on the website to confirm your address and send your inquiry.\nIf you did not request this, simply ignore this message.\n\n— AdVision Studio · Your story, edited. Your community, built.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#111">
  <p>${fr ? "Bonjour" : "Hello"} ${esc(name)},</p>
  <p>${fr ? "Votre code de vérification AdVision Studio :" : "Your AdVision Studio verification code:"}</p>
  <p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:16px 0">${esc(code)}</p>
  <p style="color:#555;font-size:13px">${fr ? "Valable 10 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez ce message." : "Valid for 10 minutes. If you did not request this, ignore this message."}</p>
  <p style="color:#999;font-size:12px">— AdVision Studio</p></div>`;
  return { subject, text, html };
}

// ───────────── E-mails liés à une demande de prestation ─────────────
export interface DemandeMailData {
  ref: string; name: string | null; email: string; marque: string | null; type: string | null;
  format: string | null; duree: string | null; budget: string | null; message: string | null; lang: "fr" | "en";
}

/** Adresse qui reçoit chaque nouvelle demande : STUDIO_NOTIFY_EMAIL, sinon l'adresse expéditrice. */
export function studioInbox(): string | null {
  return process.env["STUDIO_NOTIFY_EMAIL"]?.trim() || process.env["MAIL_FROM_EMAIL"]?.trim() || null;
}

/** Mail envoyé au studio : toutes les infos de la demande ; « répondre » écrit directement au client. */
export function demandeStudioMail(d: DemandeMailData): { subject: string; text: string; html: string } {
  const rows: [string, string | null][] = [
    ["Référence", d.ref], ["Formule", d.type], ["Nom", d.name], ["E-mail (vérifié)", d.email], ["Marque", d.marque],
    ["Durée souhaitée", d.duree], ["Résolution · format souhaités", d.format], ["Budget", d.budget], ["Détails de la demande", d.message],
  ];
  const subject = `Nouvelle demande ${d.ref} — ${d.name ?? d.email}`;
  const text = rows.map(([k, v]) => `${k} : ${v ?? "—"}`).join("\n") + "\n\nRépondez à ce mail pour écrire directement au client, ou ouvrez un ticket sur Discord.";
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#111"><h2>${esc(subject)}</h2>` +
    rows.map(([k, v]) => `<p><strong>${esc(k)} :</strong><br>${esc(v ?? "—").replace(/\n/g, "<br>")}</p>`).join("") + `</div>`;
  return { subject, text, html };
}

/** Mail de confirmation au client : dit clairement que la réponse viendra PAR E-MAIL (pas via le site). */
export function demandeClientMail(d: DemandeMailData): { subject: string; text: string; html: string } {
  const fr = d.lang === "fr";
  const subject = fr ? `Votre demande ${d.ref} est bien reçue — AdVision Studio` : `Your request ${d.ref} has been received — AdVision Studio`;
  const recap = d.message ? `\n\n${fr ? "Récapitulatif de votre demande" : "Summary of your request"} :\n${d.message}` : "";
  const prefs = (d.duree || d.format)
    ? (fr ? "\n\nDurée, résolution et format indiqués : ce sont vos préférences, que nous confirmerons après étude de votre projet."
          : "\n\nThe duration, resolution and format you chose are your preferences; we will confirm them after studying your project.")
    : "";
  const body = fr
    ? `Bonjour ${d.name ?? ""},\n\nNous avons bien reçu votre demande (référence ${d.ref}).${recap}${prefs}\n\nNous vous répondrons par e-mail à cette adresse. Vous ne recevrez aucune notification sur le site sans compte : pensez à surveiller votre boîte mail (et vos courriers indésirables).\n\n— AdVision Studio`
    : `Hello ${d.name ?? ""},\n\nWe have received your request (reference ${d.ref}).${recap}${prefs}\n\nWe will reply by e-mail to this address. Without an account you will not receive notifications on the website, so please keep an eye on your inbox (and your spam folder).\n\n— AdVision Studio`;
  return { subject, text: body, html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#111">${esc(body).replace(/\n/g, "<br>")}</div>` };
}
