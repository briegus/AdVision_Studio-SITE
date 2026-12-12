// Connaissance « studio » d'Orion : quand la question porte sur AdVision Studio (services, tarifs, commande, contact), le serveur ajoute au prompt
// les faits du CATALOGUE PUBLIC (les mêmes prestations que le site et Discord). Orion ne devine donc jamais un prix ou un service.
// Module pur (sans base ni réseau) : testable seul. La lecture du catalogue est faite dans service.ts.

const STUDIO_RE = /(?<![\p{L}])(?:advision|studio|prestations?|services?|tarifs?|tarification|prix|co[uû]t(?:e|ent|er|s)?|combien|devis|command(?:er|e|es)|embaucher|recruter|engager|rendez-?vous|portfolio|r[ée]alisations?|pricing|prices?|(?:get|request|need|want) a quote|hire|how much|what do you (?:offer|sell|do)|your services|contact(?:er)?)(?![\p{L}])/iu;

/** Vrai si le dernier message de l'utilisateur concerne le studio (déclenche l'ajout des faits, pour ne pas dépenser de contexte sinon). */
export const studioIntent = text => typeof text === 'string' && text.length < 4000 && STUDIO_RE.test(text);

const clip = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const money = (n, cur) => { try { return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur || 'EUR', maximumFractionDigits: 0 }).format(n); } catch { return n + ' ' + (cur || 'EUR'); } };

/** Libellé de prix honnête : seulement ce qui est renseigné ; sinon « sur devis ». */
export function priceLabel(p) {
  const m = p.prixMode, lo = p.prixMin, hi = p.prixMax;
  if (m === 'fixe' && lo != null) return money(lo, p.devise);
  if (m === 'a_partir' && lo != null) return 'à partir de ' + money(lo, p.devise);
  if (m === 'fourchette' && lo != null && hi != null) return money(lo, p.devise) + ' à ' + money(hi, p.devise);
  return 'sur devis';
}

/**
 * Texte de faits pour le prompt. catalog = { categories:[{id,nom}], prestations:[{nom,description,categorieId,prixMode,prixMin,prixMax,devise,delai,formatDuree}] }.
 * Borné (maxChars) : le contexte d'un invité est petit.
 */
export function formatStudioContext(catalog, { email = '', discord = '', siteUrl = '', maxChars = 1800 } = {}) {
  const cats = new Map((catalog?.categories || []).map(c => [c.id, c.nom]));
  const lines = [];
  for (const p of catalog?.prestations || []) {
    const cat = p.categorieId && cats.get(p.categorieId) ? ` [${clip(cats.get(p.categorieId), 40)}]` : '';
    const extra = [p.delai ? 'délai indicatif : ' + clip(p.delai, 40) : '', p.formatDuree ? clip(p.formatDuree, 40) : ''].filter(Boolean).join(' ; ');
    lines.push(`- ${clip(p.nom, 60)}${cat} : ${clip(p.description, 140)} — ${priceLabel(p)}${extra ? ' (' + extra + ')' : ''}`);
  }
  const contact = ['Contact : ' + (email || ''), discord ? 'Discord : ' + discord : '', siteUrl ? 'Site : ' + siteUrl : ''].filter(x => x.length > 10).join(' · ');
  let out = lines.length ? 'Prestations publiques actuelles :\n' + lines.join('\n') : 'Le catalogue public ne contient aucune prestation pour le moment.';
  if (out.length > maxChars) { out = out.slice(0, maxChars); out = out.slice(0, out.lastIndexOf('\n') > 0 ? out.lastIndexOf('\n') : maxChars) + '\n- (autres prestations : voir le site)'; }
  return out + '\n' + contact;
}

export const STUDIO_PROMPT_HEAD = 'AdVision Studio facts (authoritative, from the studio\'s public catalogue). Use ONLY these facts for questions about the studio\'s services, prices, delays or how to order; never invent a service, a price or a delay; if something is not listed, say you do not know and point to the contact below. Prices are indicative: the final quote comes from the studio.\n';
