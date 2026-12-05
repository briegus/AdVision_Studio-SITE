import { useEffect, useRef, type CSSProperties } from "react";
import Hls from "hls.js";
import { ArrowUpRight } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { navigate } from "@/lib/router";
import { LogoLockup } from "@/components/Logo";

/** Vidéo d'arrière-plan de l'accueil : c'est la SEULE chose à changer pour remplacer le fond (adresse .m3u8 Mux, ou lien direct vers un fichier .mp4 / .webm). */
export const HERO_VIDEO_URL = "https://stream.mux.com/8wrHPCX2dC3msyYU9ObwqNdm00u3ViXvOSHUMRYSEe5Q.m3u8";

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Lecture du fond : fichier direct → tel quel ; flux HLS → hls.js (chargé statiquement), ou lecteur natif (Safari / iPhone)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.disableRemotePlayback = true;
    const play = () => { void video.play().catch(() => { /* lecture automatique refusée : l'image reste affichée */ }); };

    if (!HERO_VIDEO_URL.endsWith(".m3u8")) { video.src = HERO_VIDEO_URL; play(); return; }
    if (Hls.isSupported()) {
      const hls = new Hls();
      hls.on(Hls.Events.MANIFEST_PARSED, play);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        console.warn("[Hero] erreur vidéo :", data.type, data.details);   // visible dans la console (F12) si l'accueil reste noir
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
      });
      hls.loadSource(HERO_VIDEO_URL);
      hls.attachMedia(video);
      return () => hls.destroy();
    }
    if (video.canPlayType("application/vnd.apple.mpegurl")) { video.src = HERO_VIDEO_URL; play(); }
  }, []);

  return (
    <>
    <section data-hero className="relative flex-1 min-h-[100dvh] flex flex-col overflow-hidden text-center">
      {/* Background HLS video (fond du prompt : vidéo plein cadre, dégradés noirs de 200 px en haut et en bas) */}
      <video
        ref={videoRef}
        autoPlay
        loop
        muted
        playsInline
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover z-0"
      />

      {/* Top fade */}
      <div
        className="absolute top-0 left-0 right-0 z-[1] pointer-events-none"
        style={{ height: "200px", background: "linear-gradient(to bottom, black, transparent)" }}
      />
      {/* Bottom fade */}
      <div
        className="absolute bottom-0 left-0 right-0 z-[1] pointer-events-none"
        style={{ height: "200px", background: "linear-gradient(to top, black, transparent)" }}
      />

      {/* Content */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 pt-24 pb-10 md:pt-28 gap-0">
        <div className="hero-rise" style={{ "--d": "0ms" } as CSSProperties}><LogoLockup /></div>

        <h1 className="mt-7 md:mt-9 font-heading italic text-4xl md:text-6xl lg:text-7xl text-white tracking-tight leading-[0.85] max-w-3xl">
          <TaglineText />
        </h1>
        <p className="hero-rise mt-4 text-white/90 font-body font-normal text-sm md:text-base max-w-xl" style={{ "--d": "950ms", textShadow: "0 1px 14px rgba(0,0,0,0.75), 0 0 2px rgba(0,0,0,0.6)" } as CSSProperties}>
          <DescText />
        </p>

        <div className="hero-rise mt-8 flex flex-wrap items-center justify-center gap-4 md:gap-6" style={{ "--d": "1100ms" } as CSSProperties}>
          <Cta1 />
          <Cta2 />
        </div>
      </div>
    </section>
    </>
  );
}

function TaglineText() {
  const { t } = useI18n();
  const words = t("home.tagline").split(" ");   // révélation mot par mot (marche dans toutes les langues)
  return <>{words.map((w, i) => <span key={i}><span className="word" style={{ "--w": i } as CSSProperties}>{w}</span>{" "}</span>)}</>;
}

function DescText() {
  const { t } = useI18n();
  return <>{t("home.desc")}</>;
}

function Cta1() {
  const { t } = useI18n();
  return (
    <button
      onClick={() => navigate("contact")}
      className="group liquid-glass liquid-glass--subtle rounded-full px-6 py-3 text-sm font-medium text-white flex items-center gap-2 font-body"
    >
      {t("home.cta1")}
      <ArrowUpRight className="cta-arrow h-5 w-5" aria-hidden="true" />
    </button>
  );
}

function Cta2() {
  const { t } = useI18n();
  return (
    <button
      onClick={() => navigate("services")}
      className="group bg-white text-black rounded-full px-6 py-3 text-sm font-medium flex items-center gap-2 hover:bg-white/90 active:scale-[0.97] transition-[background-color,transform] font-body"
    >
      {t("home.cta2")}
      <ArrowUpRight className="cta-arrow h-4 w-4" aria-hidden="true" />
    </button>
  );
}

