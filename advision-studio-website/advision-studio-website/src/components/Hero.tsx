import { useEffect, useRef } from "react";
import { ArrowUpRight } from "lucide-react";
import Hls from "hls.js";
import { useI18n } from "@/lib/i18n";
import { navigate } from "@/lib/router";
import { LogoLockup } from "@/components/Logo";

/** Vidéo Mux du héros — celle du prompt « CTA + Footer ». */
export const HERO_VIDEO_URL = "https://stream.mux.com/8wrHPCX2dC3msyYU9ObwqNdm00u3ViXvOSHUMRYSEe5Q.m3u8";

/**
 * Héros de l'accueil, refait à zéro d'après le prompt « CTA + Footer » : section noire plein écran, vidéo HLS plein cadre (z-0),
 * dégradés noirs de 200 px en haut et en bas (z-[1]), contenu au-dessus (z-10). Aucun autre fond, voile ou calque.
 */
export default function Hero() {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const src = HERO_VIDEO_URL;

    if (Hls.isSupported()) {
      const hls = new Hls();
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => hls.destroy();
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
    }
  }, []);

  return (
    <section data-hero className="relative flex-1 min-h-[100dvh] flex flex-col items-center justify-center py-32 px-6 md:px-16 lg:px-24 text-center overflow-hidden">
      {/* Background HLS Video */}
      <video
        ref={videoRef}
        autoPlay
        loop
        muted
        playsInline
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
      <div className="relative z-10">
        <LogoLockup />
        <h1 className="mt-7 md:mt-9 text-5xl md:text-6xl lg:text-7xl font-heading italic text-white tracking-tight leading-[0.85] max-w-3xl mx-auto mb-4">
          {t("home.tagline")}
        </h1>
        <p className="text-white/60 font-body font-light text-sm md:text-base max-w-xl mx-auto mb-8">
          {t("home.desc")}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4 md:gap-6">
          <button
            onClick={() => navigate("contact")}
            className="group liquid-glass liquid-glass--subtle rounded-full px-6 py-3 text-sm font-medium text-white flex items-center gap-2 font-body"
          >
            {t("home.cta1")}
            <ArrowUpRight className="cta-arrow h-5 w-5" aria-hidden="true" />
          </button>
          <button
            onClick={() => navigate("services")}
            className="group bg-white text-black rounded-full px-6 py-3 text-sm font-medium flex items-center gap-2 hover:bg-white/90 active:scale-[0.97] transition-[background-color,transform] font-body"
          >
            {t("home.cta2")}
            <ArrowUpRight className="cta-arrow h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
