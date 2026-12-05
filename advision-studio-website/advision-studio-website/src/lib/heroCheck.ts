/**
 * Vérifie, DEPUIS LE NAVIGATEUR du visiteur, que le flux vidéo du héros (Mux) arrive bien : c'est exactement ce que fait le lecteur au chargement
 * de l'accueil. Si l'accueil reste noir, ce test dit pourquoi (flux supprimé, bloqué par le réseau ou un bloqueur de publicité, lecteur non pris en charge…).
 */
import type { DiagStep } from "./diagnostic";

export async function checkHeroVideo(o: { src: string; fetchImpl: typeof fetch; playerSupported: boolean; timeoutMs?: number }): Promise<DiagStep> {
  const label = "Vidéo du héros (accueil)";
  const base = { id: "hero", label };
  let r: Response;
  try {
    r = await o.fetchImpl(o.src, { mode: "cors", cache: "no-store", signal: AbortSignal.timeout(o.timeoutMs ?? 15_000) });
  } catch {
    return { ...base, ok: false, detail: "Le flux vidéo est inaccessible depuis ce navigateur (réseau, DNS, bloqueur de publicité ou de contenu, ou serveur vidéo hors ligne).",
      fix: "Test isolé : ouvrez /hero-test.html sur votre site. Ouvrez aussi l'adresse du flux dans un nouvel onglet : si elle ne s'affiche pas, la vidéo n'est plus diffusée (changez de vidéo ou d'identifiant de lecture). Si elle s'affiche, désactivez le bloqueur de publicité / le mode économie de données puis rechargez." };
  }
  if (!r.ok) {
    return { ...base, ok: false, detail: `Le serveur vidéo répond « ${r.status} » : la vidéo n'existe plus, n'est pas publique ou son identifiant de lecture est invalide.`,
      fix: "Dans votre compte Mux : vérifiez que la ressource existe et que son « playback ID » est public, ou fournissez une nouvelle adresse .m3u8 (ou un fichier vidéo .mp4) pour remplacer celle du site." };
  }
  let head = "";
  try { head = (await r.text()).trimStart().slice(0, 7); } catch { /* illisible */ }
  if (head !== "#EXTM3U") {
    return { ...base, ok: false, detail: "Le serveur répond, mais ce n'est pas une liste de lecture vidéo valide.", fix: "Vérifiez l'adresse .m3u8 de la vidéo du héros." };
  }
  if (!o.playerSupported) {
    return { ...base, ok: false, detail: "Le flux répond, mais ce navigateur ne sait pas lire ce format de vidéo (lecteur non pris en charge).", fix: "Essayez avec un navigateur récent (Chrome, Edge, Firefox, Safari à jour)." };
  }
  return { ...base, ok: true, detail: "Le flux répond et ce navigateur sait le lire. Pour un test isolé du site, ouvrez /hero-test.html. Si l'accueil reste noir malgré tout : mode économie d'énergie / de données activé (la lecture automatique est bloquée), ou vidéo lue mais cachée par une extension." };
}
