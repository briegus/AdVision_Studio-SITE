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
  assert.doesNotMatch(home, /hero-fallback|hero-scrim/, "le héros est la vidéo Mux sur le fond noir d'origine, rien d'ajouté");
  assert.match(home, /className="absolute inset-0 w-full h-full object-cover z-0"\n/, "fond du prompt : vidéo plein cadre, sans atténuation");
});

test("héros : lecteur simple — hls.js chargé statiquement, une seule adresse à changer, ancien lecteur supprimé", () => {
  const home = read("../components/Hero.tsx");
  assert.match(home, /^import Hls from "hls\.js";$/m, "hls.js doit rester importé statiquement (la vidéo avait déjà disparu avec un chargement différé)");
  assert.match(home, /export const HERO_VIDEO_URL = "https:\/\/stream\.mux\.com\/[A-Za-z0-9]+\.m3u8";/);
  assert.doesNotMatch(home, /heroVideo|startHeroVideo/);
  assert.equal(existsSync(new URL("./heroVideo.ts", import.meta.url)), false, "ancien lecteur supprimé");
  assert.match(home, /autoPlay\s+loop\s+muted\s+playsInline/, "vidéo en boucle, muette, lecture automatique");
  // Lecteur = exactement celui du prompt « CTA + Footer » : rien d'ajouté (pas de gestion d'erreur, pas de play() forcé, pas d'options)
  assert.match(home, /if \(Hls\.isSupported\(\)\) \{\s+const hls = new Hls\(\);\s+hls\.loadSource\(src\);\s+hls\.attachMedia\(video\);\s+return \(\) => hls\.destroy\(\);\s+\} else if \(video\.canPlayType\("application\/vnd\.apple\.mpegurl"\)\) \{\s+video\.src = src;\s+\}/);
  assert.doesNotMatch(home, /hls\.on\(|\.play\(\)|disableRemotePlayback|recoverMediaError/, "aucun ajout au code du prompt");
  assert.match(home, /height: "200px", background: "linear-gradient\(to bottom, black, transparent\)"/, "dégradé noir de 200 px en haut");
  assert.match(home, /height: "200px", background: "linear-gradient\(to top, black, transparent\)"/, "dégradé noir de 200 px en bas");
});

test("accueil : la vue Home n'affiche que le héros (aucun autre fond ni calque)", () => {
  const home = read("../views/Home.tsx");
  assert.match(home, /return <Hero \/>;/);
  assert.doesNotMatch(home, /<video|bg-|absolute|fixed/);
});
