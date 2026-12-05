import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("accueil : plus de bas de page vidéo ; le pied de page habituel est sur toutes les pages ; une seule vidéo (celle du héros)", () => {
  assert.equal(existsSync(new URL("../components/HomeBottom.tsx", import.meta.url)), false);
  const home = read("../views/Home.tsx"); assert.doesNotMatch(home, /HomeBottom|data-bottom/);
  assert.match(read("../App.tsx"), /<Footer \/>/); assert.doesNotMatch(read("../App.tsx"), /route !== "home" && <Footer/);
  assert.equal((home.match(/<video/g) ?? []).length, 1, "une seule vidéo : celle du héros");
});

test("fonds : aucun fond décoratif ajouté (cercles, orbes, lignes, grain) ; fond noir hors accueil", () => {
  assert.equal(existsSync(new URL("../components/AmbientBackdrop.tsx", import.meta.url)), false);
  const css = read("../index.css");
  for (const bad of [/\.orb\b/, /\.rings\b/, /\.lines\b/, /\.grain\b/, /\.ambient\b/]) assert.doesNotMatch(css, bad, String(bad));
  assert.match(read("../App.tsx"), /bg-black/);
  assert.doesNotMatch(css, /radial-gradient|conic-gradient|repeating-/, "aucun cercle, halo ni faisceau dessiné par le site");
  const home = read("../views/Home.tsx");
  assert.doesNotMatch(home, /hero-fallback|hero-scrim/, "le héros est la vidéo Mux sur le fond noir d'origine, rien d'ajouté");
  assert.match(home, /className="absolute inset-0 w-full h-full object-cover z-0"\n/, "fond du prompt : vidéo plein cadre, sans atténuation");
});
