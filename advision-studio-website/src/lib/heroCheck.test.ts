import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHeroVideo, type VideoProbe } from "./heroCheck";

const run = (p: VideoProbe) => checkHeroVideo({ src: "https://x/y.mp4", probe: async () => p });

test("fichier lisible en 1920×1080 → OK, définition suffisante", async () => { const s = await run({ ok: true, width: 1920, height: 1080, duration: 12 }); assert.equal(s.ok, true); assert.equal(s.id, "hero"); assert.match(s.detail, /1920×1080/); assert.match(s.detail, /suffisante/); });
test("fichier lisible mais de faible définition → OK avec avertissement de netteté", async () => { const s = await run({ ok: true, width: 1280, height: 720, duration: 8 }); assert.equal(s.ok, true); assert.match(s.detail, /moins nette/); });
test("fichier sans image → échec", async () => { assert.equal((await run({ ok: true, width: 0, height: 0 })).ok, false); });
test("fichier introuvable ou bloqué (code 4) → échec avec solution d'hébergement", async () => { const s = await run({ ok: false, errorCode: 4 }); assert.equal(s.ok, false); assert.match(s.detail, /introuvable|bloqué/); assert.match(s.fix!, /public\/hero\.mp4/); });
test("décodage impossible (code 3) → échec, conseil H.264", async () => { const s = await run({ ok: false, errorCode: 3 }); assert.equal(s.ok, false); assert.match(s.fix!, /H\.264/); });
test("réseau interrompu (code 2) → échec", async () => { assert.equal((await run({ ok: false, errorCode: 2 })).ok, false); });
test("délai dépassé → échec explicite", async () => { const s = await run({ ok: false, timedOut: true }); assert.equal(s.ok, false); assert.match(s.detail, /délai/); });
