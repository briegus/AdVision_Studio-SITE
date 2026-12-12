import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { navigate, hashParam } from "@/lib/router";
import { listPublicNews, type PublicNews } from "@/lib/api";
import Page from "@/components/Page";
import LoadState from "@/components/LoadState";

const safe = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null);
const CAT: Record<string, string> = { annonce: "news.cat.annonce", nouveaute: "news.cat.nouveaute", offre: "news.cat.offre", info: "news.cat.info" };

/** Actualités publiques (liste #/news, détail #/news?id=…). Texte brut uniquement (jamais de HTML) : aucune injection possible. */
export default function News() {
  const { t, lang } = useI18n();
  const id = hashParam("id");
  const [list, setList] = useState<PublicNews[]>([]);
  const [load, setLoad] = useState<"loading" | "ok" | "error">("loading");
  useEffect(() => { setLoad("loading"); listPublicNews().then((r) => { setList(r); setLoad("ok"); }).catch(() => setLoad("error")); }, []);
  const date = (iso: string) => new Date(iso).toLocaleDateString(lang === "en" ? "en-GB" : "fr-FR");
  const open = (n: PublicNews) => navigate("news", `id=${encodeURIComponent(n.idExterne ?? n.id)}`);
  const one = id ? list.find((n) => n.idExterne === id || n.id === id) : null;

  if (id) {
    const img = one ? safe(one.imageUrl) : null; const link = one ? safe(one.lien) : null;
    return (
      <Page title={one?.titre ?? t("news.title")}>
        {load !== "ok" ? <LoadState state={load} onRetry={() => navigate("news")} /> : !one ? <p className="text-white/60 font-body text-sm">{t("news.notfound")}</p> : (
          <article className="overflow-y-auto scrollbar-slim pr-1">
            {img && <img src={img} alt="" className="w-full max-h-80 object-cover rounded-2xl mb-4" referrerPolicy="no-referrer" />}
            <p className="text-xs text-white/45 font-body">{t(CAT[one.categorie] ?? "news.cat.annonce")} · {date(one.createdAt)}</p>
            <p className="mt-4 text-white/70 font-body font-light leading-relaxed whitespace-pre-wrap">{one.contenu}</p>
            {link && <a href={link} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1.5 text-sm font-body text-white hover:text-white/70">{t("news.read")}<ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /></a>}
            <button type="button" onClick={() => navigate("news")} className="mt-6 block text-sm font-body text-white hover:text-white/70">{t("news.back")}</button>
          </article>
        )}
      </Page>
    );
  }
  return (
    <Page title={t("news.title")} wide>
      {load !== "ok" ? <LoadState state={load} onRetry={() => navigate("news")} /> : list.length === 0 ? (
        <div className="liquid-glass rounded-3xl p-8 max-w-lg text-center text-white/55 font-body font-light text-sm">{t("news.empty")}</div>
      ) : (
        <div data-stagger className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4 overflow-y-auto scrollbar-slim pr-1">
          {list.map((n) => { const img = safe(n.imageUrl); return (
            <article key={n.id} className="liquid-glass liquid-glass--vivid rounded-2xl p-4 flex flex-col">
              {img && <img src={img} alt="" loading="lazy" className="w-full aspect-video object-cover rounded-xl mb-3" referrerPolicy="no-referrer" />}
              <p className="text-[11px] text-white/45 font-body">{t(CAT[n.categorie] ?? "news.cat.annonce")} · {date(n.createdAt)}</p>
              <h2 className="mt-1 font-heading italic text-2xl text-white leading-none">{n.titre}</h2>
              <p className="mt-2 text-sm text-white/60 font-body font-light leading-relaxed line-clamp-4 whitespace-pre-wrap">{n.contenu}</p>
              <button type="button" onClick={() => open(n)} className="mt-3 inline-flex items-center gap-1.5 text-sm font-body text-white hover:text-white/70">{t("news.read")}<ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
            </article>
          ); })}
        </div>
      )}
    </Page>
  );
}
