import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getLegalDoc, type LegalKind } from "./legalContent.ts";

const KINDS: LegalKind[] = ["legal", "privacy", "cookies", "terms"];

test("pages légales : FR et EN ont les mêmes sections, aucun marqueur {…} non remplacé, adresse de contact présente", () => {
  for (const k of KINDS) {
    const fr = getLegalDoc(k, "fr"), en = getLegalDoc(k, "en");
    assert.equal(fr.sections.length, en.sections.length, k);
    for (const d of [fr, en]) {
      const txt = d.sections.flatMap((s) => [s.h, ...s.p]).join("\n");
      assert.doesNotMatch(txt, /\{[A-Z]+\}/, `${k} : marqueur non remplacé`);
      assert.ok(d.title && d.intro);
    }
  }
  assert.match(getLegalDoc("privacy", "fr").sections.map((s) => s.p.join(" ")).join(" "), /contact@advisionstudio/);
});

test("politique de cookies : liste exactement les clés de stockage et le cookie serveur réellement utilisés par le code", () => {
  const doc = getLegalDoc("cookies", "fr");
  const names = doc.sections.flatMap((s) => s.table?.rows.map((r) => r[0]) ?? []);
  assert.deepEqual(names, ["advision_lang", "advision_account", "advision_notice", "advision_orion_visitor", "advision_admin_session", "adv_oauth"]);
  const src = ["session.ts", "i18n.tsx", "admin.ts", "orionWidgetCore.ts"].map((f) => readFileSync(new URL(`./${f}`, import.meta.url), "utf8")).join("\n")
    + readFileSync(new URL("../components/StorageNotice.tsx", import.meta.url), "utf8");
  for (const n of names.filter((x) => x !== "adv_oauth")) assert.ok(src.includes(`"${n}"`), `${n} absent du code`);
  assert.equal(getLegalDoc("cookies", "en").sections.flatMap((s) => s.table?.rows.length ?? 0).reduce((a, b) => a + b, 0), 6);
});

test("pas de doublon : la confidentialité renvoie vers la page Cookies sans recopier la liste ; les CGU ne parlent pas de cookies", () => {
  const priv = getLegalDoc("privacy", "fr").sections.map((s) => s.h + " " + s.p.join(" ")).join(" ");
  assert.ok(!priv.includes("advision_lang") && !priv.includes("adv_oauth"));
  const terms = getLegalDoc("terms", "fr").sections.map((s) => s.p.join(" ")).join(" ");
  assert.doesNotMatch(terms, /cookie/i);
});

test("aucun cookie ni outil de suivi dans le code du site (document.cookie, gtag, analytics)", () => {
  const dir = new URL("../", import.meta.url);
  const files = ["App.tsx", "main.tsx", "components/StorageNotice.tsx", "components/EmailChooser.tsx", "lib/session.ts", "lib/admin.ts", "lib/api.ts"];
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /document\.cookie|gtag\(|google-analytics|googletagmanager/, f);
});

test("routes légales déclarées dans le routeur", () => {
  const r = readFileSync(new URL("./router.ts", import.meta.url), "utf8");
  for (const k of KINDS) assert.match(r, new RegExp(`"${k}"`));
});

import { stepIndex, STEPS } from "./progress.ts";
test("progression d'une demande : Reçue → En cours → Traitée ; refusée et inconnu hors barre", () => {
  assert.deepEqual(STEPS.map(stepIndex), [0, 1, 2]);
  assert.equal(stepIndex("refusee"), -1); assert.equal(stepIndex("autre"), -1);
});

test("plus aucune mention de contenus générés par IA : ni sur l'accueil, ni sur les réalisations, ni dans les mentions légales", () => {
  const i18n = readFileSync(new URL("./i18n.tsx", import.meta.url), "utf8");
  assert.equal((i18n.match(/"ai\.(note|full)":/g) ?? []).length, 0);
  for (const f of ["../views/Home.tsx", "../views/Work.tsx", "../views/Services.tsx"]) assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /ai\.(note|full)|aiNotice/, f);
  for (const lang of ["fr", "en"] as const) assert.doesNotMatch(getLegalDoc("legal", lang).sections.map((x) => x.h + " " + x.p.join(" ")).join(" "), /intelligence|générés? par IA|AI-generated|generate the video shots/i, lang);
});
