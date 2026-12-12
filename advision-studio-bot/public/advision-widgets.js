/*!
 * AdVision Studio — widgets du site (réalisations · avis · annonces · chiffres)
 * Thème premium noir / blanc / argent. Aucune dépendance. Shadow DOM : le CSS de ton
 * site n'est pas affecté, et ces widgets n'héritent pas de ton CSS.
 *
 * Utilisation (n'importe quelle page) :
 *   <div data-advision="realisations" data-limit="9"></div>
 *   <div data-advision="avis" data-limit="6" data-layout="carousel"></div>
 *   <div data-advision="annonces" data-limit="4"></div>
 *   <div data-advision="services"></div>      (catalogue : catégories + prestations actives et visibles sur le site)
 *   <div data-advision="stats"></div>
 *   <script src="https://TON-BOT.onrender.com/public/advision-widgets.js" defer></script>
 *
 * Options (attributs data-*) : data-limit · data-theme="dark|light" · data-layout="grid|carousel"
 *   (avis) · data-min="4" (note minimale des avis) · data-featured="1" (mises en avant seulement)
 *   · data-api="https://autre-url/api/public" (si l'API est ailleurs).
 * Toutes les données viennent de l'API du bot : rien n'est inventé, un état vide s'affiche
 * tant qu'il n'y a pas de contenu réel.
 */
(function () {
  "use strict";
  var SCRIPT = document.currentScript;
  var DEFAULT_API = (function () {
    try { return new URL(SCRIPT.src).origin + "/api/public"; } catch (e) { return "/api/public"; }
  })();
  var TYPE_LABEL = { produit: "Publicité produit", marque: "Publicité de marque", promo: "Vidéo promotionnelle", concept: "Concept créatif", social: "Réseaux sociaux", autre: "Autre", "svc:montage": "Montage vidéo", "svc:discord": "Serveur Discord" };
  var CAT = { annonce: ["📢", "Annonce"], nouveaute: ["✨", "Nouveauté"], offre: ["🎁", "Offre"], info: ["ℹ️", "Info"] };
  var REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  var CSS = "\
:host{all:initial;display:block;--bg:#0a0a0b;--card:#111113;--card2:#16161a;--fg:#f2f2f2;--silver:#c9cdd4;--mut:#8a8d94;--line:rgba(255,255,255,.09);--glow:rgba(201,205,212,.14);--r:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif;color:var(--fg)}\
:host([data-theme=light]){--bg:#f6f6f7;--card:#fff;--card2:#f0f0f2;--fg:#0b0b0d;--silver:#4a4d55;--mut:#6c6f77;--line:rgba(0,0,0,.1);--glow:rgba(0,0,0,.06)}\
*{box-sizing:border-box;margin:0}\
.wrap{padding:4px 0}\
.sk{background:linear-gradient(100deg,var(--card) 30%,var(--card2) 50%,var(--card) 70%);background-size:200% 100%;animation:sh 1.4s linear infinite;border-radius:var(--r);min-height:200px;border:1px solid var(--line)}\
@keyframes sh{to{background-position:-200% 0}}\
.empty{padding:44px 20px;text-align:center;color:var(--mut);border:1px dashed var(--line);border-radius:var(--r);font-size:15px;line-height:1.6}\
.empty b{display:block;color:var(--silver);font-size:16px;margin-bottom:4px;font-weight:600}\
.reveal{opacity:0;transform:translateY(14px);transition:opacity .6s ease,transform .6s cubic-bezier(.2,.7,.2,1)}\
.reveal.in{opacity:1;transform:none}\
@media(prefers-reduced-motion:reduce){.reveal{opacity:1;transform:none;transition:none}.sk{animation:none}}\
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px}\
.chip{appearance:none;background:transparent;color:var(--mut);border:1px solid var(--line);border-radius:999px;padding:7px 14px;font:500 13px inherit;font-family:inherit;cursor:pointer;transition:.2s}\
.chip:hover{color:var(--fg);border-color:var(--silver)}.chip[aria-pressed=true]{background:var(--fg);color:var(--bg);border-color:var(--fg)}\
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:16px}\
.rcard{position:relative;appearance:none;text-align:left;padding:0;border:1px solid var(--line);background:var(--card);border-radius:var(--r);overflow:hidden;cursor:pointer;color:inherit;font-family:inherit;aspect-ratio:16/11;transition:transform .35s cubic-bezier(.2,.7,.2,1),border-color .3s,box-shadow .35s}\
.rcard.v{aspect-ratio:4/5}\
.rcard:hover,.rcard:focus-visible{transform:translateY(-4px);border-color:var(--silver);box-shadow:0 18px 50px var(--glow);outline:none}\
.rcard img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .7s cubic-bezier(.2,.7,.2,1)}\
.rcard:hover img{transform:scale(1.05)}\
.ph{position:absolute;inset:0;background:radial-gradient(120% 90% at 20% 0%,#2a2a30,#0d0d0f 70%)}\
.shade{position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.82) 0%,rgba(0,0,0,.15) 55%,transparent 100%)}\
.meta{position:absolute;left:0;right:0;bottom:0;padding:16px;color:#f2f2f2}\
.tag{display:inline-block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#c9cdd4;border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:3px 9px;margin-bottom:8px;backdrop-filter:blur(6px)}\
.meta h3{font-size:17px;font-weight:650;letter-spacing:-.01em;line-height:1.25}\
.meta p{font-size:13px;color:#c9cdd4;margin-top:3px}\
.play{position:absolute;top:14px;right:14px;width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.14);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.25);display:grid;place-items:center;color:#fff;font-size:14px;transition:.3s}\
.rcard:hover .play{background:#fff;color:#000;transform:scale(1.08)}\
.star{position:absolute;top:14px;left:14px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;background:#f2f2f2;color:#0a0a0b;border-radius:999px;padding:4px 10px;font-weight:700}\
.lb{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.88);backdrop-filter:blur(10px);display:grid;place-items:center;padding:20px;animation:fi .25s ease}\
@keyframes fi{from{opacity:0}}\
.lbin{width:min(960px,100%);max-height:100%;display:flex;flex-direction:column;gap:14px}\
.lbmedia{position:relative;width:100%;background:#000;border-radius:var(--r);overflow:hidden;border:1px solid var(--line);aspect-ratio:16/9;max-height:76vh}\
.lbmedia.v{aspect-ratio:9/16;max-width:min(420px,100%);align-self:center}\
.lbmedia iframe,.lbmedia video,.lbmedia img{position:absolute;inset:0;width:100%;height:100%;border:0;object-fit:contain}\
.lbcap{color:#f2f2f2}.lbcap h3{font-size:20px;font-weight:650}.lbcap p{color:#c9cdd4;font-size:14px;line-height:1.55;margin-top:6px}\
.x{position:absolute;top:16px;right:18px;appearance:none;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.1);color:#fff;width:42px;height:42px;border-radius:50%;font-size:20px;cursor:pointer}\
.x:hover{background:#fff;color:#000}\
.btn{display:inline-block;margin-top:10px;font-size:13px;font-weight:600;color:var(--bg);background:var(--fg);text-decoration:none;padding:9px 16px;border-radius:999px;transition:.2s}.btn:hover{opacity:.82}\
.sum{display:grid;grid-template-columns:auto 1fr;gap:28px;align-items:center;padding:24px;border:1px solid var(--line);background:linear-gradient(160deg,var(--card),var(--card2));border-radius:var(--r);margin-bottom:18px}\
.big{font-size:56px;font-weight:700;letter-spacing:-.03em;line-height:1}\
.stars{color:var(--silver);letter-spacing:3px;font-size:17px;margin-top:6px}.stars i{font-style:normal;color:var(--mut);opacity:.4}\
.cnt{color:var(--mut);font-size:13px;margin-top:4px}\
.bars{display:grid;gap:7px}.bar{display:grid;grid-template-columns:14px 1fr 28px;gap:10px;align-items:center;font-size:12px;color:var(--mut)}\
.bar span.t{height:6px;border-radius:99px;background:var(--line);overflow:hidden}.bar span.t b{display:block;height:100%;background:linear-gradient(90deg,var(--silver),var(--fg));border-radius:99px;width:0;transition:width 1s cubic-bezier(.2,.7,.2,1)}\
.acard{display:flex;flex-direction:column;gap:12px;padding:20px;border:1px solid var(--line);background:var(--card);border-radius:var(--r);transition:.3s}\
.acard:hover{border-color:var(--silver);box-shadow:0 14px 40px var(--glow)}\
.acard.f{border-color:var(--silver);background:linear-gradient(160deg,var(--card2),var(--card))}\
.acard .stars{margin:0;font-size:15px}\
.q{font-size:15px;line-height:1.65;color:var(--fg);flex:1;overflow-wrap:anywhere}\
.who{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:13px;color:var(--mut)}.who b{color:var(--silver);font-weight:600}\
.car{display:flex;gap:16px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:10px;scrollbar-width:thin}.car>.acard{flex:0 0 min(340px,86%);scroll-snap-align:start}\
.nav{display:flex;gap:8px;justify-content:flex-end;margin-bottom:10px}.nav button{appearance:none;width:38px;height:38px;border-radius:50%;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer;font-size:16px}.nav button:hover{background:var(--fg);color:var(--bg)}\
.tl{display:grid;gap:14px}\
.ann{display:grid;grid-template-columns:1fr;gap:14px;padding:22px;border:1px solid var(--line);background:var(--card);border-radius:var(--r);transition:.3s}\
.ann:hover{border-color:var(--silver)}.ann.p{border-color:var(--silver);background:linear-gradient(160deg,var(--card2),var(--card))}\
.ann img{width:100%;max-height:300px;object-fit:cover;border-radius:12px;border:1px solid var(--line)}\
.ann h3{font-size:19px;font-weight:650;letter-spacing:-.01em}.ann p{color:var(--mut);font-size:15px;line-height:1.65;white-space:pre-line;overflow-wrap:anywhere}\
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--mut)}.pin{color:var(--bg);background:var(--fg);padding:2px 9px;border-radius:99px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;font-size:10px}\
.kp{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px}\
.k{padding:22px 18px;border:1px solid var(--line);border-radius:var(--r);background:linear-gradient(160deg,var(--card),var(--card2));text-align:center}\
.k b{display:block;font-size:38px;font-weight:700;letter-spacing:-.03em}.k span{color:var(--mut);font-size:13px}\
@media(max-width:560px){.sum{grid-template-columns:1fr;gap:18px}.big{font-size:46px}}";

  function h(tag, props, kids) {
    var el = document.createElement(tag);
    if (props) for (var k in props) {
      if (k === "class") el.className = props[k];
      else if (k === "text") el.textContent = props[k];
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), props[k]);
      else if (props[k] !== null && props[k] !== undefined && props[k] !== false) el.setAttribute(k, props[k]);
    }
    (kids || []).forEach(function (c) { if (c) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  function isHttps(u) { return typeof u === "string" && /^https:\/\//i.test(u); }
  function fmtDate(d) { try { return new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return ""; } }
  function stars(n) { var s = h("div", { class: "stars", "aria-label": n + " sur 5" }); s.appendChild(document.createTextNode("★".repeat(n))); s.appendChild(h("i", { text: "★".repeat(5 - n) })); return s; }
  function empty(title, text) { var e = h("div", { class: "empty" }); e.appendChild(h("b", { text: title })); e.appendChild(document.createTextNode(text)); return e; }
  function skeleton(n) { var g = h("div", { class: "grid" }); for (var i = 0; i < n; i++) g.appendChild(h("div", { class: "sk" })); return g; }
  function get(base, path) { return fetch(base + path, { headers: { Accept: "application/json" } }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  var io = ("IntersectionObserver" in window) ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }); }, { threshold: .12 }) : null;
  function reveal(el, i) { el.classList.add("reveal"); el.style.transitionDelay = REDUCED ? "0s" : Math.min(i, 8) * 60 + "ms"; if (io) io.observe(el); else el.classList.add("in"); }

  // ─── Vidéo : YouTube / Vimeo / fichier direct uniquement (https) ───
  function mediaFor(r) {
    var u = r.videoUrl, m;
    if (isHttps(u)) {
      if ((m = u.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/))([\w-]{11})/))) return h("iframe", { src: "https://www.youtube-nocookie.com/embed/" + m[1] + "?autoplay=1&rel=0", allow: "autoplay; encrypted-media; picture-in-picture; fullscreen", allowfullscreen: "", title: r.titre, referrerpolicy: "strict-origin-when-cross-origin" });
      if ((m = u.match(/vimeo\.com\/(?:video\/)?(\d+)/))) return h("iframe", { src: "https://player.vimeo.com/video/" + m[1] + "?autoplay=1", allow: "autoplay; fullscreen; picture-in-picture", allowfullscreen: "", title: r.titre });
      if (/\.(mp4|webm|mov)(\?|$)/i.test(u)) return h("video", { src: u, controls: "", autoplay: "", playsinline: "", poster: isHttps(r.imageUrl) ? r.imageUrl : null });
    }
    if (isHttps(r.imageUrl)) return h("img", { src: r.imageUrl, alt: r.titre, referrerpolicy: "no-referrer" });
    return null;
  }
  function openLightbox(root, r, opener) {
    var media = mediaFor(r), vertical = r.format === "vertical";
    var box = h("div", { class: "lbmedia" + (vertical ? " v" : "") }, [media || empty("Aperçu indisponible", "")]);
    var cap = h("div", { class: "lbcap" }, [h("h3", { text: r.titre })]);
    var sub = [r.marque, TYPE_LABEL[r.type], r.duree, r.origine === "demo" ? "Démonstration interne" : null].filter(Boolean).join(" · ");
    if (sub) cap.appendChild(h("p", { text: sub }));
    if (r.description) cap.appendChild(h("p", { text: r.description }));
    if (isHttps(r.videoUrl) && !(media && (media.tagName === "IFRAME" || media.tagName === "VIDEO")))
      cap.appendChild(h("a", { class: "btn", href: r.videoUrl, target: "_blank", rel: "noopener noreferrer", text: "Voir la vidéo ↗" }));
    function close() { lb.remove(); document.removeEventListener("keydown", key, true); if (opener) opener.focus(); }
    function key(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    var lb = h("div", { class: "lb", role: "dialog", "aria-modal": "true", "aria-label": r.titre, onclick: function (e) { if (e.target === lb) close(); } },
      [h("button", { class: "x", "aria-label": "Fermer", text: "✕", onclick: close }), h("div", { class: "lbin" }, [box, cap])]);
    document.addEventListener("keydown", key, true);
    root.appendChild(lb);
    lb.querySelector(".x").focus();
  }

  // ─── Widgets ───
  var W = {
    realisations: function (root, o, done) {
      get(o.api, "/realisations?limit=" + o.limit + (o.featured ? "&featured=1" : "")).then(function (d) {
        var list = d.realisations || [];
        if (!list.length) return done(empty("Nos premières réalisations arrivent bientôt.", "Cette section affichera ici les montages vidéo et les serveurs Discord réalisés par AdVision Studio."));
        var wrap = h("div"), grid = h("div", { class: "grid" }), active = "all";
        var types = []; list.forEach(function (r) { if (types.indexOf(r.type) < 0) types.push(r.type); });
        function draw() {
          grid.textContent = "";
          list.filter(function (r) { return active === "all" || r.type === active; }).forEach(function (r, i) {
            var img = isHttps(r.imageUrl) ? h("img", { src: r.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : h("div", { class: "ph" });
            var meta = h("div", { class: "meta" }, [h("span", { class: "tag", text: (TYPE_LABEL[r.type] || "Autre") + (r.origine === "demo" ? " · Démo" : "") }), h("h3", { text: r.titre })]);
            if (r.marque) meta.appendChild(h("p", { text: r.marque }));
            var card = h("button", { class: "rcard" + (r.format === "vertical" ? " v" : ""), type: "button", "aria-label": "Ouvrir : " + r.titre }, [img, h("div", { class: "shade" }), r.featured ? h("span", { class: "star", text: "À la une" }) : null, (r.videoUrl ? h("span", { class: "play", text: "▶" }) : null), meta]);
            card.addEventListener("click", function () { openLightbox(root, r, card); });
            reveal(card, i); grid.appendChild(card);
          });
        }
        if (types.length > 1) {
          var chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrer par type" });
          [["all", "Tout"]].concat(types.map(function (t) { return [t, TYPE_LABEL[t] || "Autre"]; })).forEach(function (t) {
            var b = h("button", { class: "chip", type: "button", "aria-pressed": t[0] === "all" ? "true" : "false", text: t[1] });
            b.addEventListener("click", function () { active = t[0]; chips.querySelectorAll(".chip").forEach(function (c) { c.setAttribute("aria-pressed", c === b ? "true" : "false"); }); draw(); });
            chips.appendChild(b);
          });
          wrap.appendChild(chips);
        }
        draw(); wrap.appendChild(grid); done(wrap);
      }).catch(function () { done(empty("Contenu momentanément indisponible", "Réessayez dans quelques instants.")); });
    },

    avis: function (root, o, done) {
      var q = "/avis?limit=" + o.limit + (o.min ? "&min=" + o.min : "") + (o.featured ? "&featured=1" : "");
      Promise.all([get(o.api, "/stats"), get(o.api, q)]).then(function (res) {
        var s = res[0], list = res[1].avis || [];
        if (!s.avisCount || !list.length) return done(empty("Les premiers avis clients apparaîtront ici.", "Ils sont laissés par nos clients après la livraison de leur projet."));
        var wrap = h("div");
        var note = Math.round(s.noteMoyenne || 0);
        var left = h("div", {}, [h("div", { class: "big", text: (s.noteMoyenne || 0).toFixed(1).replace(".", ",") }), stars(note), h("div", { class: "cnt", text: s.avisCount + " avis client" + (s.avisCount > 1 ? "s" : "") })]);
        var bars = h("div", { class: "bars" });
        [5, 4, 3, 2, 1].forEach(function (n) {
          var c = (s.distribution && s.distribution[n]) || 0, pct = s.avisCount ? Math.round(c / s.avisCount * 100) : 0;
          var fill = h("b"); fill.dataset.w = pct + "%";
          bars.appendChild(h("div", { class: "bar" }, [h("span", { text: String(n) }), h("span", { class: "t" }, [fill]), h("span", { text: String(c) })]));
        });
        var sum = h("div", { class: "sum" }, [left, bars]); wrap.appendChild(sum);
        var carousel = o.layout === "carousel", cont = h("div", { class: carousel ? "car" : "grid" });
        list.forEach(function (a, i) {
          var c = h("article", { class: "acard" + (a.featured ? " f" : "") }, [stars(a.note), h("p", { class: "q", text: "« " + a.commentaire + " »" }), h("div", { class: "who" }, [h("b", { text: a.auteur }), h("span", { text: fmtDate(a.date) })])]);
          reveal(c, i); cont.appendChild(c);
        });
        if (carousel) {
          var nav = h("div", { class: "nav" }, [h("button", { type: "button", "aria-label": "Précédent", text: "←", onclick: function () { cont.scrollBy({ left: -340, behavior: "smooth" }); } }), h("button", { type: "button", "aria-label": "Suivant", text: "→", onclick: function () { cont.scrollBy({ left: 340, behavior: "smooth" }); } })]);
          wrap.appendChild(nav);
        }
        wrap.appendChild(cont); done(wrap);
        setTimeout(function () { bars.querySelectorAll("b").forEach(function (b) { b.style.width = b.dataset.w; }); }, 80);
      }).catch(function () { done(empty("Contenu momentanément indisponible", "Réessayez dans quelques instants.")); });
    },

    annonces: function (root, o, done) {
      get(o.api, "/annonces?limit=" + o.limit).then(function (d) {
        var list = d.annonces || [];
        if (!list.length) return done(empty("Aucune annonce pour le moment.", "Les nouveautés et informations d'AdVision Studio seront publiées ici."));
        var tl = h("div", { class: "tl" });
        list.forEach(function (a, i) {
          var cat = CAT[a.categorie] || CAT.annonce;
          var el = h("article", { class: "ann" + (a.pinned ? " p" : "") }, [
            h("div", { class: "row" }, [a.pinned ? h("span", { class: "pin", text: "Épinglé" }) : null, h("span", { text: cat[0] + " " + cat[1] }), h("span", { text: "·" }), h("span", { text: fmtDate(a.createdAt) })]),
            isHttps(a.imageUrl) ? h("img", { src: a.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : null,
            h("h3", { text: a.titre }), h("p", { text: a.contenu }),
            isHttps(a.lien) ? h("div", {}, [h("a", { class: "btn", href: a.lien, target: "_blank", rel: "noopener noreferrer", text: "En savoir plus ↗" })]) : null]);
          reveal(el, i); tl.appendChild(el);
        });
        done(tl);
      }).catch(function () { done(empty("Contenu momentanément indisponible", "Réessayez dans quelques instants.")); });
    },

    services: function (root, o, done) {
      get(o.api, "/services").then(function (d) {
        var cats = (d.categories || []).filter(function (c) { return c.prestations && c.prestations.length; });
        if (d.sansCategorie && d.sansCategorie.length) cats.push({ nom: "Autres prestations", description: "", prestations: d.sansCategorie });
        if (!cats.length) return done(empty("Nos prestations seront présentées ici.", "Chaque projet est étudié individuellement : contactez-nous pour présenter le vôtre."));
        var wrap = h("div");
        cats.forEach(function (c, ci) {
          var sec = h("section", { style: "margin-bottom:34px" }, [h("h3", { text: c.nom, style: "font-size:20px;font-weight:650;letter-spacing:-.01em" })]);
          if (c.description) sec.appendChild(h("p", { text: c.description, style: "color:var(--mut);font-size:14.5px;margin:4px 0 14px;line-height:1.6" }));
          var g = h("div", { class: "grid" });
          c.prestations.forEach(function (p, i) {
            var body = [h("h3", { text: p.nom, style: "font-size:17px;font-weight:650" })];
            if (p.tarif) body.push(h("div", { text: p.tarif, style: "color:var(--silver);font-weight:600;margin-top:4px" }));
            body.push(h("p", { text: p.description, style: "color:var(--mut);font-size:14px;line-height:1.6;margin-top:8px;white-space:pre-line;overflow-wrap:anywhere" }));
            var meta = [p.formatDuree, p.delai ? "Délai indicatif : " + p.delai : null].filter(Boolean).join(" · ");
            if (meta) body.push(h("div", { text: meta, style: "color:var(--mut);font-size:12.5px;margin-top:10px" }));
            if (p.options && p.options.length) body.push(h("div", { text: "Options : " + p.options.map(function (x) { return x.nom + (x.prix ? " (" + x.prix + ")" : ""); }).join(", "), style: "color:var(--mut);font-size:12.5px;margin-top:6px" }));
            if (p.conditions) body.push(h("div", { text: p.conditions, style: "color:var(--mut);font-size:12px;margin-top:6px;font-style:italic" }));
            var card = h("article", { class: "acard" }, [isHttps(p.imageUrl) ? h("img", { src: p.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer", style: "width:100%;border-radius:10px;aspect-ratio:16/9;object-fit:cover" }) : null].concat(body));
            reveal(card, i + ci); g.appendChild(card);
          });
          sec.appendChild(g); wrap.appendChild(sec);
        });
        done(wrap);
      }).catch(function () { done(empty("Contenu momentanément indisponible", "Réessayez dans quelques instants.")); });
    },

    stats: function (root, o, done) {
      get(o.api, "/stats").then(function (s) {
        var items = [[s.realisationsCount, "réalisations"], [s.projetsRealises, "projets livrés"], [s.avisCount, "avis clients"], [s.noteMoyenne, "note moyenne /5"]].filter(function (x) { return x[0]; });
        if (!items.length) return done(h("div"));
        var kp = h("div", { class: "kp" });
        items.forEach(function (it, i) {
          var num = h("b", { text: "0" }); kp.appendChild(h("div", { class: "k" }, [num, h("span", { text: it[1] })]));
          var target = Number(it[0]), dec = target % 1 !== 0;
          if (REDUCED) { num.textContent = String(dec ? String(target).replace(".", ",") : target); return; }
          var t0 = performance.now() + i * 120;
          (function tick(t) { var p = Math.min(1, Math.max(0, (t - t0) / 1100)), e = 1 - Math.pow(1 - p, 3), v = target * e; num.textContent = dec ? v.toFixed(1).replace(".", ",") : String(Math.round(v)); if (p < 1) requestAnimationFrame(tick); })(performance.now());
        });
        done(kp);
      }).catch(function () { done(h("div")); });
    }
  };

  function mount(el) {
    if (el.__adv) return; el.__adv = true;
    var kind = el.getAttribute("data-advision");
    if (!W[kind]) return;
    var api = (el.getAttribute("data-api") || window.ADVISION_API || DEFAULT_API).replace(/\/$/, "");
    var o = { api: api, limit: Math.max(1, Math.min(60, parseInt(el.getAttribute("data-limit"), 10) || (kind === "realisations" ? 9 : 6))),
      layout: el.getAttribute("data-layout") || "grid", min: parseInt(el.getAttribute("data-min"), 10) || 0, featured: el.getAttribute("data-featured") === "1" };
    var host = el.attachShadow ? el.attachShadow({ mode: "open" }) : null; if (!host) return;
    if (el.getAttribute("data-theme") === "light") el.setAttribute("data-theme", "light");
    var wrap = h("div", { class: "wrap" }, [skeleton(kind === "stats" ? 4 : 3)]);
    host.appendChild(h("style", { text: CSS })); host.appendChild(wrap);
    W[kind](host, o, function (node) { wrap.textContent = ""; wrap.appendChild(node); });
  }
  function mountAll() { document.querySelectorAll("[data-advision]").forEach(mount); }
  window.AdVision = { mount: mount, mountAll: mountAll };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountAll); else mountAll();
})();
