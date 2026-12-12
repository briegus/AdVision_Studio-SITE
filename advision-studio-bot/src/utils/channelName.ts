// ═══════════════════════════════════════════════════════════════════════════════
// utils/channelName.ts — Détection de salons par leur nom, quelle que soit la police ou la décoration
//
// Gère : 𝐆𝐫𝐚𝐬 / 𝘐𝘵𝘢𝘭𝘪𝘲𝘶𝘦 / 𝔊𝔬𝔱𝔥𝔦𝔮𝔲𝔢 / 𝙼𝚘𝚗𝚘 / ｌａｒｇｅ / ⓒⓘⓡⓒⓛⓔ / ᴘᴇᴛɪᴛᴇs ᴄᴀᴘɪᴛᴀʟᴇs, les accents (é, è, ç…), la casse,
// les emojis et tous les séparateurs (┃ ・ | - _ espaces). Exemple : « 📢┃𝐀𝐧𝐧𝐨𝐧𝐜𝐞𝐬 » ≙ « annonces ».
// Les mots recherchés sont comparés à la forme « compacte » : lettres et chiffres seulement, en minuscules, sans accent.
// ═══════════════════════════════════════════════════════════════════════════════

// Petites capitales (non décomposées par Unicode) → lettre normale
const SMALL_CAPS: Record<string, string> = {
  "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ғ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j", "ᴋ": "k", "ʟ": "l",
  "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ǫ": "q", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
  "ø": "o", "æ": "ae", "œ": "oe", "ß": "ss", "ı": "i", "ł": "l", "đ": "d",
};

// Lettres que Unicode ne décompose pas (NFKD) : homoglyphes cyrilliques / grecs et lettres « emoji » (🅰 🅐 🄰 🇦)
const HOMOGLYPHS: Record<string, string> = {
  "а": "a", "в": "b", "с": "c", "е": "e", "н": "h", "к": "k", "м": "m", "о": "o", "р": "p", "т": "t", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ɡ": "g", "ӏ": "l", "ԛ": "q", "ԝ": "w",
  "α": "a", "β": "b", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ϲ": "c", "ѡ": "w", "г": "r", "п": "n", "и": "n", "я": "r", "ь": "b", "ɑ": "a", "ɛ": "e", "ɔ": "o", "ʃ": "s",
};
/** Alphabets de lettres « emoji » : chaque plage de 26 lettres A→Z. */
function emojiLetter(cp: number): string | null {
  for (const base of [0x1f130, 0x1f150, 0x1f170, 0x1f1e6]) if (cp >= base && cp < base + 26) return String.fromCharCode(97 + cp - base);
  return null;
}

/** Forme compacte d'un nom : sans police, accent, emoji ni séparateur, en minuscules. « 📢┃𝐀𝐧𝐧𝐨𝐧𝐜𝐞𝐬 » → « annonces ». */
export function compactName(name: string): string {
  let s = "";
  for (const ch of name.normalize("NFKD")) s += SMALL_CAPS[ch] ?? emojiLetter(ch.codePointAt(0) ?? 0) ?? ch;
  s = s.replace(/\p{M}/gu, "").toLowerCase();
  let out = ""; for (const ch of s) out += HOMOGLYPHS[ch] ?? ch;
  return out.replace(/[^\p{L}\p{N}]/gu, "");
}

/** Le nom du salon correspond-il à un des mots (ou motifs) ? Les mots sont comparés à la forme compacte. */
export function channelNameMatches(name: string, ...words: (string | RegExp)[]): boolean {
  const c = compactName(name);
  return words.some(w => (typeof w === "string" ? c.includes(compactName(w)) : (w.test(c) || w.test(name))));
}

/** Deux noms désignent-ils le même salon (ex. un salon recréé avec une autre police) ? */
export const sameChannelName = (a: string, b: string): boolean => compactName(a) === compactName(b);

// ─── Détection des salons : choix du MEILLEUR salon (jamais le premier venu), jamais un salon de discussion générale ─────────────────
/** Salons de discussion générale : jamais choisis automatiquement pour un panel, une notification ou une annonce. */
const GENERIC_CHAT = ["discussion", "general", "generale", "chat", "tchat", "bavardage", "blabla", "horssujet", "lounge", "papote", "libre", "taverne", "cafe"];
/** Vrai si le nom est celui d'un salon de discussion générale (« 💬┃𝐃𝐢𝐬𝐜𝐮𝐬𝐬𝐢𝐨𝐧 », « general », « ᴄʜᴀᴛ »…). */
export function isGenericChatName(name: string): boolean {
  const c = compactName(name); return GENERIC_CHAT.some(g => c.includes(g));
}
/** Note de correspondance d'un nom pour des mots-clés : 3 = nom exact, 2 = commence par, 1 = contient, 0 = aucune. */
export function matchScore(name: string, ...words: (string | RegExp)[]): number {
  const c = compactName(name); let best = 0;
  for (const w of words) {
    if (typeof w === "string") { const k = compactName(w); if (!k) continue; if (c === k) best = Math.max(best, 3); else if (c.startsWith(k)) best = Math.max(best, 2); else if (c.includes(k) || fuzzyIncludes(c, k)) best = Math.max(best, 1); }
    else if (w.test(c) || w.test(name)) { const m = w.exec(c); best = Math.max(best, m && m[0] === c ? 3 : m && m.index === 0 ? 2 : 1); }
  }
  return best;
}
/** Ordre de préférence entre deux candidats : meilleure note, puis le nom qui n'est PAS une discussion générale, puis le nom le plus court. */
export function compareCandidates(a: string, b: string, words: (string | RegExp)[]): number {
  return matchScore(b, ...words) - matchScore(a, ...words)
    || Number(isGenericChatName(a)) - Number(isGenericChatName(b))
    || compactName(a).length - compactName(b).length;
}
/**
 * Choisit LE salon le plus pertinent : meilleur score, puis nom le plus court (le plus « pur »). Ignore les salons déjà pris par un autre panel
 * (`used`) ; un salon de discussion générale ne passe qu'en dernier recours (jamais s'il ne correspond à aucun mot-clé). Renvoie null s'il n'y a pas de bon candidat : on ne poste alors RIEN plutôt que n'importe où.
 */
export function pickChannel<T extends { id: string; name: string }>(channels: T[], words: (string | RegExp)[], used: Set<string> = new Set()): T | null {
  const ranked = channels.filter(c => !used.has(c.id) && matchScore(c.name, ...words) > 0).sort((a, b) => compareCandidates(a.name, b.name, words));
  return ranked[0] ?? null;
}

// ─── Types de salons : « texte » = salon texte OU salon d'annonces (le type « annonces » est le plus courant pour #annonces) ──────────────
export const isTextLikeType = (t: number): boolean => t === 0 || t === 5;          // GuildText, GuildAnnouncement
export const isForumLikeType = (t: number): boolean => t === 15 || t === 16;       // GuildForum, GuildMedia

/** Mots-clés par panel (FR + EN, singulier et pluriel). La détection est tolérante : accents, polices, emojis, fautes de frappe d'une lettre. */
export const PANEL_WORDS = {
  tickets:  ["ticket", "tickets", "support", "assistance", "aide", "help", "contact", "contacter", "commande", "commandes", "commander", "demande", "devis", "order", "orders", "quote"],
  avis:     ["avis", "review", "reviews", "temoignage", "temoignages", "feedback", "feedbacks"],
  service:  ["service", "pointeuse", "pointage", "presence", "priseservice", "clock"],
  absences: ["absence", "absences", "conge", "conges", "vacances", "indisponible", "indisponibilite", "away"],
} as const;

/** Vrai si `k` apparaît dans `c` avec AU PLUS une faute (lettre en trop, en moins ou différente) : « tikcet », « suport », « absense »… Mots de 5 lettres et plus. */
export function fuzzyIncludes(c: string, k: string): boolean {
  if (k.length < 5 || !c) return false;
  let prev = Array.from({ length: k.length + 1 }, (_, i) => i);       // Sellers : distance minimale d'édition vers n'importe quelle sous-chaîne de c
  for (let j = 1; j <= c.length; j++) {
    const cur = [0];
    for (let i = 1; i <= k.length; i++) cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (k[i - 1] === c[j - 1] ? 0 : 1));
    if (cur[k.length] <= 1) return true; prev = cur;
  }
  return false;
}
