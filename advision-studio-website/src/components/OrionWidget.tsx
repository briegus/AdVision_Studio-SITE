import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { useRoute, navigate } from "@/lib/router";
import { API_URL } from "@/lib/api";
import { getUserToken } from "@/lib/session";
import { DISCORD_URL } from "@/lib/mail";
import { TEXT } from "@/lib/orionWidgetCore";
import type { Panel } from "@/lib/orionWidget";
import "@/styles/orion-widget.css";

/**
 * Petit assistant « AdVision Orion 1.0 » du site classique : une bulle discrète en bas à droite.
 * AUCUN appel réseau et aucun code de conversation ne sont chargés tant que le visiteur n'ouvre pas le chat (import dynamique à la première ouverture).
 * Le serveur (bot) applique budget, niveau Low, limites par visiteur et plafond global : voir /api/widget/* côté bot.
 */
export default function OrionWidget() {
  const { lang } = useI18n();
  const route = useRoute();
  const host = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  const panel = useRef<Panel | null>(null);
  const loading = useRef(false);
  const [open, setOpen] = useState(false);
  const T = TEXT[lang];

  useEffect(() => () => { panel.current?.destroy(); panel.current = null; }, []);
  useEffect(() => { panel.current?.setLang(lang); }, [lang]);
  useEffect(() => { if (route === "admin") { panel.current?.close(); } }, [route]);

  if (!API_URL || route === "admin") return null;

  const toggle = async () => {
    if (open) { panel.current?.close(); return; }
    if (loading.current) return;
    if (!panel.current) {
      loading.current = true;
      try {
        const m = await import("@/lib/orionWidget");
        if (!host.current) return;
        panel.current = m.createPanel(host.current, {
          apiUrl: API_URL, lang, discordUrl: DISCORD_URL, accountToken: getUserToken, goContact: () => navigate("contact"),
          onClose: () => { setOpen(false); bubble.current?.focus({ preventScroll: true }); }, storage: (() => { try { return window.localStorage; } catch { return null; } })(),
        });
      } finally { loading.current = false; }
    }
    panel.current?.open(); setOpen(true);
  };

  return (
    <div className="ow-root" data-open={open ? "1" : "0"}>
      <div ref={host} className="ow-host" />
      <button ref={bubble} type="button" className="ow-bubble" aria-label={T.bubble} aria-expanded={open} aria-haspopup="dialog" onClick={() => void toggle()}>
        <svg viewBox="366 362 520 255" aria-hidden="true" focusable="false"><polygon fill="currentColor" points="512,370 590,370 703,609 645,609 540,423 432,609 373,609" /><polygon fill="currentColor" points="602,370 660,370 737,515 820,370 878,370 753,609 714,609" /></svg>
      </button>
    </div>
  );
}
