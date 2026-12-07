/**
 * Vérifie, DEPUIS LE NAVIGATEUR du visiteur, que le fichier vidéo du héros arrive et est lisible, et donne sa définition (largeur × hauteur).
 * On charge le fichier comme le fait la page (balise vidéo, sans CORS) : c'est la vraie condition d'affichage.
 */
import type { DiagStep } from "./diagnostic";

export interface VideoProbe { ok: boolean; width?: number; height?: number; duration?: number; errorCode?: number; timedOut?: boolean }

/** Lecture des métadonnées du fichier par une balise vidéo (navigateur uniquement). */
export function probeVideo(src: string, timeoutMs = 20_000): Promise<VideoProbe> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    let done = false;
    const end = (r: VideoProbe) => { if (done) return; done = true; window.clearTimeout(timer); v.removeAttribute("src"); v.load(); resolve(r); };
    const timer = window.setTimeout(() => end({ ok: false, timedOut: true }), timeoutMs);
    v.preload = "metadata"; v.muted = true;
    v.onloadedmetadata = () => end({ ok: true, width: v.videoWidth, height: v.videoHeight, duration: v.duration });
    v.onerror = () => end({ ok: false, errorCode: v.error?.code });
    v.src = src;
  });
}

export async function checkHeroVideo(o: { src: string; probe: (src: string) => Promise<VideoProbe> }): Promise<DiagStep> {
  const base = { id: "hero", label: "Vidéo du héros (accueil)" };
  const r = await o.probe(o.src);
  if (r.ok) {
    const w = r.width ?? 0, h = r.height ?? 0;
    if (!w || !h) return { ...base, ok: false, detail: "Le fichier répond mais ne contient pas d'image vidéo.", fix: "Vérifiez que l'adresse pointe vers un fichier vidéo (.mp4) et non vers une page." };
    const dur = Number.isFinite(r.duration) ? `, ${Math.round(r.duration ?? 0)} s` : "";
    const quality = Math.max(w, h) >= 1920 ? "Définition suffisante pour un affichage plein écran."
      : "Définition inférieure à 1920 px : sur un grand écran l'image sera agrandie (moins nette). Pour la meilleure qualité, utilisez un fichier d'au moins 1920×1080.";
    return { ...base, ok: true, detail: `Le fichier vidéo répond : ${w}×${h} px${dur}. ${quality} Pour un test isolé du site : /hero-test.html.` };
  }
  if (r.timedOut) return { ...base, ok: false, detail: "Aucune réponse du serveur vidéo dans le délai (réseau lent, fichier trop lourd ou serveur inaccessible).", fix: "Testez /hero-test.html, puis essayez sur un autre réseau. Un fichier plus léger (quelques Mo) démarre plus vite." };
  if (r.errorCode === 3) return { ...base, ok: false, detail: "Le fichier est reçu mais ce navigateur n'arrive pas à le décoder.", fix: "Exportez la vidéo en MP4 H.264 (le format le plus compatible)." };
  if (r.errorCode === 2) return { ...base, ok: false, detail: "Le téléchargement de la vidéo a été interrompu (réseau).", fix: "Rechargez la page ; testez /hero-test.html." };
  return { ...base, ok: false, detail: "Le fichier vidéo est introuvable, bloqué (bloqueur de publicité, accès refusé) ou dans un format que ce navigateur ne lit pas.",
    fix: "Ouvrez l'adresse de la vidéo dans un nouvel onglet : si elle ne se lit pas, le fichier n'est plus en ligne. Hébergez-le sur votre site (public/hero.mp4) pour ne plus dépendre d'un tiers." };
}
