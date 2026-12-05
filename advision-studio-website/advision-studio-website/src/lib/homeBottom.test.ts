import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("accueil : plus de bas de page vidéo ; le pied de page habituel est sur toutes les pages ; une seule vidéo (celle du héros)", () => {
  assert.equal(existsSync(new URL("../components/HomeBottom.tsx", import.meta.url)), false);
  const home = read("../components/Hero.tsx"); assert.doesNotMatch(home, /HomeBottom|data-bottom/);
  assert.match(read("../App.tsx"), /<Footer \/>/); assert.doesNotMatch(read("../App.tsx"), /route !== "home" && <Footer/);
  assert.equal((home.match(/<video/g) ?? []).length, 1, "une seule vidéo : celle du héros");
});

test("fonds : aucun fond décoratif ajouté (cercles, orbes, lignes, grain) ; fond noir hors accueil", () => {
  assert.equal(existsSync(new URL("../components/AmbientBackdrop.tsx", import.meta.url)), false);
  const css = read("../index.css");
  for (const bad of [/\.orb\b/, /\.rings\b/, /\.lines\b/, /\.grain\b/, /\.ambient\b/]) assert.doesNotMatch(css, bad, String(bad));
  assert.match(read("../App.tsx"), /bg-black/);
  assert.doesNotMatch(css, /radial-gradient|conic-gradient|repeating-/, "aucun cercle, halo ni faisceau dessiné par le site");
  const home = read("../components/Hero.tsx");
  assert.doesNotMatch(home, /hero-fallback|hero-scrim/, "le héros est la vidéo sur le fond noir d'origine, rien d'ajouté");
  assert.match(home, /className="absolute inset-0 w-full h-full object-cover z-0"\n/, "fond du prompt : vidéo plein cadre, sans atténuation");
});

test("héros : balise vidéo simple lue telle quelle (qualité d'origine), une seule adresse à changer, aucun lecteur intermédiaire", () => {
  const home = read("../components/Hero.tsx");
  assert.match(home, /export const HERO_VIDEO_URL = "https:\/\/d8j0ntlcm91z4\.cloudfront\.net\/[^"]+\.mp4";/);
  assert.match(home, /<video\s+src=\{HERO_VIDEO_URL\}\s+autoPlay\s+loop\s+muted\s+playsInline\s+preload="auto"\s+className="absolute inset-0 w-full h-full object-cover z-0"/, "vidéo en boucle, muette, lecture automatique, plein cadre");
  assert.doesNotMatch(home, /hls|useEffect/i, "aucun lecteur intermédiaire");
  const videoTag = home.match(/<video[\s\S]*?\/>/)![0];
  assert.doesNotMatch(videoTag, /filter|opacity|scale|blur|style=/i, "aucun filtre ni atténuation sur la vidéo (qualité d'origine)");
  assert.equal(existsSync(new URL("./heroVideo.ts", import.meta.url)), false, "ancien lecteur supprimé");
  assert.match(home, /height: "200px", background: "linear-gradient\(to bottom, black, transparent\)"/, "dégradé noir de 200 px en haut");
  assert.match(home, /height: "200px", background: "linear-gradient\(to top, black, transparent\)"/, "dégradé noir de 200 px en bas");
});

test("accueil : la vue Home n'affiche que le héros (aucun autre fond ni calque)", () => {
  const home = read("../views/Home.tsx");
  assert.match(home, /return <Hero \/>;/);
  assert.doesNotMatch(home, /<video|bg-|absolute|fixed/);
});
