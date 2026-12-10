import { useEffect, useState } from "react";
import { Film, ArrowUpRight, Play } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { navigate } from "@/lib/router";
import { listWork, type PublicWork } from "@/lib/api";
import Page from "@/components/Page";
import LoadState from "@/components/LoadState";

const isDirectVideo = (url: string) => /\.(mp4|webm|mov)(\?|$)/i.test(url);

/** Lecteur : intégré (YouTube/Vimeo sans cookies, fichier direct) uniquement après un clic ; sinon couverture. Lien toujours disponible dessous. */
function Media({ p }: { p: PublicWork }) {
  const [play, setPlay] = useState(false);
  if (play && p.embedUrl && p.provider === "file") return <video src={p.embedUrl} controls autoPlay playsInline className="w-full rounded-xl bg-black/60 mb-3 aspect-video" />;
  if (play && p.embedUrl) return <iframe src={p.embedUrl} title={p.titre} loading="lazy" allow="fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" className="w-full aspect-video rounded-xl mb-3 border-0" />;
  if (!p.imageUrl && !p.embedUrl) return null;
  return (
    <button type="button" disabled={!p.embedUrl} onClick={() => setPlay(true)} className="relative mb-3 block w-full aspect-video rounded-xl overflow-hidden bg-black/60 disabled:cursor-default" aria-label={p.titre}>
      {p.imageUrl && <img src={p.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}
      {p.embedUrl && <span className="absolute inset-0 flex items-center justify-center"><span className="rounded-full bg-black/60 p-3"><Play className="h-5 w-5 text-white" aria-hidden="true" /></span></span>}
    </button>
  );
}

export default function Work() {
  const { t } = useI18n();
  const [filter, setFilter] = useState<string>("all");
  const [projects, setProjects] = useState<PublicWork[]>([]);
  const [load, setLoad] = useState<"loading" | "ok" | "error">("loading");
  const fetchWork = (silent = false) => {
    if (!silent) setLoad("loading");
    // Réalisations publiées via Discord, le dashboard ou l'admin du site (base Neon commune).
    listWork()
      .then((r) => { setProjects(r); setLoad("ok"); })
      .catch(() => { if (!silent) setLoad("error"); });
  };
  useEffect(() => {
    fetchWork();
    // Une réalisation ajoutée sur Discord apparaît ici sans recharger la page (actualisation discrète toutes les 30 s).
    const id = setInterval(() => {
      if (!document.hidden) fetchWork(true);
    }, 30_000);
    return () => clearInterval(id);
  }, []);

  return (
    <Page title={t("work.title")} wide>
      {load !== "ok" ? (
        <LoadState state={load} onRetry={() => fetchWork()} />
      ) : projects.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="liquid-glass rounded-3xl p-8 md:p-10 max-w-lg text-center">
            <Film className="h-7 w-7 text-white/50 mx-auto" aria-hidden="true" />
            <h2 className="mt-4 font-heading italic text-3xl text-white leading-none">
              {t("work.empty.title")}
            </h2>
            <p className="mt-3 text-white/55 font-body font-light text-sm leading-relaxed">
              {t("work.empty.desc")}
            </p>
            <button
              onClick={() => navigate("contact")}
              className="mt-6 bg-white text-black rounded-full px-6 py-3 text-sm font-medium font-body inline-flex items-center gap-2 hover:bg-white/90 transition-colors"
            >
              {t("work.empty.cta")}
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t("work.filter.label")}>
          {([["all", t("work.filter.all")], ["montage", t("work.kind.montage")], ["discord", t("work.kind.discord")], ...(projects.some((p) => p.kind === "legacy") ? [["legacy", t("work.filter.other")]] : [])] as [string, string][]).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-body transition-colors ${filter === id ? "border-white bg-white text-black font-medium" : "border-white/15 bg-white/5 text-white/80 hover:bg-white/10"}`}>{label}</button>
          ))}
        </div>
        <div data-stagger className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4 overflow-y-auto scrollbar-slim pr-1">
          {projects.filter((p) => filter === "all" || p.kind === filter).map((p) => (
            <article key={p.id} className="liquid-glass liquid-glass--vivid rounded-2xl p-4 flex flex-col">
              {p.kind === "montage" && <Media p={p} />}
              {p.kind === "discord" && p.imageUrl && <img src={p.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-16 w-16 rounded-2xl object-cover mb-3" />}
              {p.kind === "legacy" && p.videoUrl && isDirectVideo(p.videoUrl) && <video src={p.videoUrl} controls preload="metadata" playsInline className="w-full rounded-xl bg-black/60 mb-3 aspect-video" />}
              <span className="text-[11px] font-body text-white/45">{p.kind === "montage" ? t("work.kind.montage") : p.kind === "discord" ? t("work.kind.discord") : ""}{p.categorie ? ` · ${p.categorie}` : ""}</span>
              <h2 className="font-heading italic text-2xl text-white leading-none">{p.titre}</h2>
              {p.kind === "montage" && p.clientNom && <p className="mt-1 text-xs text-white/50 font-body">{t("work.client")} : {p.clientNom}</p>}
              {p.kind === "legacy" && p.marque && <p className="mt-1 text-xs text-white/50 font-body">{p.marque}</p>}
              {p.description && <p className="mt-2 text-sm text-white/60 font-body font-light leading-relaxed">{p.description}</p>}
              {p.kind === "discord" && p.features.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs text-white/65 font-body" aria-label={t("work.features")}>{p.features.map((f) => <li key={f}>• {f}</li>)}</ul>
              )}
              {p.kind === "discord" && p.extra && <p className="mt-2 text-xs text-white/50 font-body">{p.extra}</p>}
              {p.gallery.length > 0 && (
                <div className="mt-3 flex gap-2 overflow-x-auto scrollbar-slim">{p.gallery.map((g) => <img key={g} src={g} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 rounded-lg object-cover" />)}</div>
              )}
              {p.kind === "montage" && p.videoUrl && (
                <a href={p.videoUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-body text-white hover:text-white/70 transition-colors"><Play className="h-3.5 w-3.5" aria-hidden="true" />{t("work.cta.montage")}</a>
              )}
              {p.kind === "discord" && p.inviteUrl && (
                <a href={p.inviteUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-body text-white hover:text-white/70 transition-colors"><ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />{t("work.cta.discord")}</a>
              )}
              {p.kind === "legacy" && p.videoUrl && !isDirectVideo(p.videoUrl) && (
                <a href={p.videoUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-body text-white hover:text-white/70"><Play className="h-3.5 w-3.5" aria-hidden="true" />{t("work.watch")}</a>
              )}
            </article>
          ))}
        </div>
        </>
      )}
    </Page>
  );
}
