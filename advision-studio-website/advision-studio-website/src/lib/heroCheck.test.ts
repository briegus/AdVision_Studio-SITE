import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHeroVideo } from "./heroCheck";

const SRC = "https://stream.mux.com/x.m3u8";
const res = (body: string, status = 200) => async () => new Response(body, { status });
const run = (f: typeof fetch, playerSupported = true) => checkHeroVideo({ src: SRC, fetchImpl: f, playerSupported });

test("flux valide et lecteur pris en charge → OK", async () => { const s = await run(res("#EXTM3U\n#EXT-X-VERSION:3") as unknown as typeof fetch); assert.equal(s.ok, true); assert.equal(s.id, "hero"); });
test("flux supprimé (404) → échec avec le code et une solution", async () => { const s = await run(res("not found", 404) as unknown as typeof fetch); assert.equal(s.ok, false); assert.match(s.detail, /404/); assert.match(s.fix!, /playback ID|\.m3u8/); });
test("accès refusé (403) → échec", async () => { assert.equal((await run(res("", 403) as unknown as typeof fetch)).ok, false); });
test("réseau bloqué / hors ligne → échec explicite", async () => { const s = await run((async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch); assert.equal(s.ok, false); assert.match(s.detail, /inaccessible/); });
test("réponse qui n'est pas une liste de lecture → échec", async () => { const s = await run(res("<html>blocked</html>") as unknown as typeof fetch); assert.equal(s.ok, false); assert.match(s.detail, /pas une liste de lecture/); });
test("flux valide mais lecteur non pris en charge → échec", async () => { const s = await run(res("#EXTM3U") as unknown as typeof fetch, false); assert.equal(s.ok, false); assert.match(s.detail, /ne sait pas lire/); });
