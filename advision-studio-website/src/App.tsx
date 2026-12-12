import { useEffect, useRef, useState } from "react";
import { LanguageProvider, useI18n } from "@/lib/i18n";
import { wakeUp } from "@/lib/api";
import { refreshMe } from "@/lib/auth";
import { useRoute } from "@/lib/router";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import Home from "@/views/Home";
import Services from "@/views/Services";
import Work from "@/views/Work";
import Process from "@/views/Process";
import Pricing from "@/views/Pricing";
import Reviews from "@/views/Reviews";
import News from "@/views/News";
import Contact from "@/views/Contact";
import Admin from "@/views/Admin";
import Login from "@/views/Login";
import Account from "@/views/Account";
import AuthCallback from "@/views/AuthCallback";
import Diagnostic from "@/views/Diagnostic";
import { LegalNotice, PrivacyPolicy, CookiePolicy, TermsOfUse } from "@/views/Legal";
import StorageNotice from "@/components/StorageNotice";
import OrionWidget from "@/components/OrionWidget";
import ErrorBoundary from "@/components/ErrorBoundary";

const VIEWS = {
  home: Home,
  services: Services,
  work: Work,
  process: Process,
  pricing: Pricing,
  reviews: Reviews,
  news: News,
  contact: Contact,
  login: Login,
  account: Account,
  auth: AuthCallback,
  diagnostic: Diagnostic,
  admin: Admin,
  legal: LegalNotice,
  privacy: PrivacyPolicy,
  cookies: CookiePolicy,
  terms: TermsOfUse,
} as const;

export default function App() {
  return (
    <LanguageProvider>
      <Shell />
    </LanguageProvider>
  );
}

function Shell() {
  const route = useRoute();
  // Transition entre pages : l'ancienne page sort (≈170 ms), puis la nouvelle entre. `shown` = page réellement affichée.
  const [shown, setShown] = useState(route);
  const [phase, setPhase] = useState<"in" | "out">("in");
  const View = VIEWS[shown];
  const mainRef = useRef<HTMLElement>(null);
  const { t } = useI18n();

  useEffect(() => {
    wakeUp(); // le bot est déjà réveillé quand le visiteur arrive sur le formulaire
    void refreshMe(); // vérifie qu'une session enregistrée est toujours valable
  }, []);

  useEffect(() => {
    if (route === shown) { setPhase("in"); return; }   // retour sur la page affichée pendant la sortie : on la remet en scène
    setPhase("out");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = window.setTimeout(() => { setShown(route); setPhase("in"); }, reduce ? 0 : 170);
    return () => window.clearTimeout(id);
  }, [route, shown]);

  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [shown]);

  return (
    <div className="relative h-dvh flex flex-col bg-black text-white overflow-hidden" data-route={shown}>
      {/* Fond noir uni partout ; seul l'accueil a son fond animé (le héros vidéo), dans Home.tsx */}
      <a href="#main" onClick={(e) => { e.preventDefault(); mainRef.current?.focus(); }} className="skip-link">
        {t("a11y.skip")}
      </a>
      <div className={shown === "home" ? "absolute inset-x-0 top-0 z-20" : "relative z-20"}><Navbar /></div>   {/* accueil : la navigation flotte devant la vidéo */}
      <main
        id="main"
        tabIndex={-1}
        ref={mainRef}
        className="relative z-10 flex-1 min-h-0 overflow-y-auto scrollbar-slim flex flex-col outline-none"
      >
        <div key={shown} data-phase={phase} className="route-view flex-1 flex flex-col">
          <ErrorBoundary>
            <View />
          </ErrorBoundary>
        </div>
        <Footer />
      </main>
      <div className="relative z-30"><StorageNotice /></div>
      <OrionWidget />
    </div>
  );
}
