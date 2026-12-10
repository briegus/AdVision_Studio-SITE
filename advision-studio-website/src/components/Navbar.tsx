import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Menu, User, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { useAuth } from "@/lib/auth";
import { navigate, useRoute, type Route } from "@/lib/router";
import { LogoInline } from "@/components/Logo";
import { cn } from "@/utils/cn";

const ITEMS: { route: Route; key: string }[] = [
  { route: "home", key: "nav.home" },
  { route: "services", key: "nav.services" },
  { route: "work", key: "nav.work" },
  { route: "process", key: "nav.process" },
  { route: "pricing", key: "nav.pricing" },
  { route: "reviews", key: "nav.reviews" },
  { route: "news", key: "nav.news" },
  { route: "contact", key: "nav.contact" },
];

export default function Navbar() {
  const { t, lang, setLang } = useI18n();
  const route = useRoute();
  const session = useAuth();
  const [open, setOpen] = useState(false);

  // Pilule active qui glisse d'un onglet à l'autre (position mesurée sur le bouton actif)
  const listRef = useRef<HTMLUListElement>(null);
  const btnRefs = useRef<Partial<Record<Route, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [pillAnimated, setPillAnimated] = useState(false);
  const pillVisible = ITEMS.some((i) => i.route === route) && pill !== null && pill.w > 0;
  useLayoutEffect(() => {
    const measure = () => {
      const el = btnRefs.current[route];
      if (el && el.offsetWidth > 0) setPill({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && listRef.current) ro.observe(listRef.current);
    void document.fonts?.ready.then(measure);
    return () => ro?.disconnect();
  }, [route, lang]);
  useEffect(() => { const id = requestAnimationFrame(() => setPillAnimated(true)); return () => cancelAnimationFrame(id); }, []);   // pas de glissement au tout premier affichage

  const go = (r: Route) => {
    navigate(r);
    setOpen(false);
  };

  return (
    <header className="relative z-30 shrink-0">
      <div className="flex items-center justify-between gap-3 px-4 md:px-8 py-3.5">
        <button
          onClick={() => go("home")}
          aria-label="AdVision Studio — Home"
          className="hover:opacity-80 transition-opacity"
        >
          <LogoInline />
        </button>

        {/* Desktop nav */}
        <nav aria-label="Main" className="hidden lg:block">
          <ul ref={listRef} className="liquid-glass liquid-glass--subtle relative rounded-full px-2 py-1.5 flex items-center gap-0.5">
            <span
              aria-hidden="true"
              className={cn("absolute top-1.5 bottom-1.5 left-0 rounded-full bg-white pointer-events-none", pillAnimated && "transition-[transform,width,opacity] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]")}
              style={{ width: pill?.w ?? 0, transform: `translateX(${pill?.x ?? 0}px)`, opacity: pillVisible ? 1 : 0 }}
            />
            {ITEMS.map(({ route: r, key }) => (
              <li key={r}>
                <button
                  ref={(el) => { btnRefs.current[r] = el; }}
                  onClick={() => go(r)}
                  aria-current={route === r ? "page" : undefined}
                  className={cn(
                    "relative z-10 px-2.5 xl:px-3.5 py-1.5 rounded-full text-xs xl:text-[13px] font-body transition-colors duration-300 whitespace-nowrap",
                    route === r ? "text-black font-medium" : "text-white/70 hover:text-white"
                  )}
                >
                  {t(key)}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex items-center gap-2">
          {/* Compte client : connexion Google / Discord / e-mail */}
          <button
            onClick={() => go(session ? "account" : "login")}
            aria-label={session ? t("nav.account") : t("nav.login")}
            aria-current={route === "login" || route === "account" ? "page" : undefined}
            className={cn(
              "liquid-glass liquid-glass--subtle rounded-full px-3 py-2 text-[12px] font-body font-medium inline-flex items-center gap-2 transition-colors max-w-[11rem]",
              route === "login" || route === "account" ? "bg-white text-black" : "text-white/80 hover:text-white hover:bg-white/10"
            )}
          >
            {session?.user.avatarUrl ? (
              <img src={session.user.avatarUrl} alt="" width={16} height={16} referrerPolicy="no-referrer" className="h-4 w-4 rounded-full object-cover" />
            ) : (
              <User className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden sm:inline truncate">{session ? session.user.name.split(" ")[0] : t("nav.login")}</span>
          </button>

          {/* Language toggle */}
          <div
            className="liquid-glass liquid-glass--subtle rounded-full p-1 flex items-center"
            role="group"
            aria-label="Language"
          >
            {(["en", "fr"] as const).map((l) => (
              <button
                key={l}
                onClick={() => setLang(l)}
                aria-pressed={lang === l}
                className={cn(
                  "px-2.5 py-1 rounded-full text-[11px] font-body font-medium uppercase tracking-wider transition-colors",
                  lang === l ? "bg-white text-black" : "text-white/60 hover:text-white"
                )}
              >
                {l}
              </button>
            ))}
          </div>

          {/* Mobile menu button */}
          <button
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label={t("nav.menu")}
            className="lg:hidden liquid-glass liquid-glass--subtle rounded-full p-2.5 text-white hover:bg-white/10 transition-colors"
          >
            {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile menu */}
      {open && (
        <nav
          aria-label="Main mobile"
          className="menu-in lg:hidden absolute left-4 right-4 top-full liquid-glass liquid-glass--vision rounded-2xl p-2 bg-black/70"
        >
          <ul>
            {ITEMS.map(({ route: r, key }) => (
              <li key={r}>
                <button
                  onClick={() => go(r)}
                  aria-current={route === r ? "page" : undefined}
                  className={cn(
                    "w-full text-left px-4 py-2.5 rounded-xl text-sm font-body transition-colors",
                    route === r ? "bg-white text-black font-medium" : "text-white/80 hover:bg-white/10"
                  )}
                >
                  {t(key)}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}
