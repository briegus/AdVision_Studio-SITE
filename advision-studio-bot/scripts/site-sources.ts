// Administration des sites connectés (classique / ai) : clés d'API, salons Discord, interrupteurs. À lancer À LA MAIN, base migrée.
//   npm run site -- init
//   npm run site -- status
//   npm run site -- configure classique --guild <id> --channel <id> [--role <id>|none] [--color 0xC0C0C0] [--footer "texte"] [--unpublish delete|mark] [--archive keep|delete] [--image-hosts a.com,b.com] [--sync on|off] [--active on|off]
//   npm run site -- create-key classique --label "site-classique-prod" [--scopes news:read,news:write,...] [--expires-days 365]
//   npm run site -- revoke-key <prefix>
// Le site « ai » ne s'active (--active on / --sync on) qu'avec --confirm : activation réservée à la validation du compte central.
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { generateApiKey, DEFAULT_SCOPES, SCOPES } from "../src/studio/newsCore.js";

const db = new PrismaClient();
const [cmd, ...rest] = process.argv.slice(2);
const SOURCES = ["classique", "ai"];
const SNOWFLAKE = /^\d{17,20}$/;

function flags(args: string[]): { pos: string[]; f: Record<string, string> } {
  const pos: string[] = [], f: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) { const nxt = args[i + 1]; if (nxt === undefined || nxt.startsWith("--")) f[a.slice(2)] = "true"; else { f[a.slice(2)] = nxt; i++; } }
    else pos.push(a);
  }
  return { pos, f };
}
const die = (m: string): never => { console.error("✗ " + m); process.exit(1); };
const onoff = (v: string, name: string): boolean => v === "on" ? true : v === "off" ? false : die(`--${name} attend on ou off`);

async function main() {
  const { pos, f } = flags(rest);
  if (cmd === "init") {
    for (const [key, nom, actif] of [["classique", "AdVision Studio", true], ["ai", "AdVision Studio AI", false]] as const)
      await db.siteSource.upsert({ where: { key }, create: { key, nom, actif }, update: {} });
    console.log("✔ Sources créées si absentes : classique (actif), ai (INACTIF). Synchronisation Discord désactivée pour les deux.");
  } else if (cmd === "status") {
    for (const s of await db.siteSource.findMany({ include: { discord: true, keys: true }, orderBy: { key: "asc" } })) {
      console.log(`\n■ ${s.key} (${s.nom}) — actif: ${s.actif} — synchro Discord: ${s.syncEnabled} — domaines d'images: ${s.imageHosts}`);
      const d = s.discord;
      console.log(d ? `  salon: ${d.newsChannelId ?? "—"} · serveur: ${d.guildId ?? "—"} · rôle: ${d.mentionRoleId ?? "—"} · retrait: ${d.unpublishMode} · archive: ${d.archiveMode}` : "  salon Discord : non configuré");
      for (const k of s.keys) console.log(`  clé ${k.prefix} « ${k.label} » ${k.revokedAt ? "RÉVOQUÉE" : "active"}${k.expiresAt ? ` · expire ${k.expiresAt.toISOString().slice(0, 10)}` : ""} · scopes ${k.scopes} · dernier usage ${k.lastUsedAt?.toISOString() ?? "jamais"}`);
    }
    const pend = await db.diffusion.groupBy({ by: ["sourceKey", "permanent"], _count: true });
    console.log("\nDiffusions :", pend.length ? JSON.stringify(pend) : "aucune");
  } else if (cmd === "configure") {
    const key = pos[0] ?? die("source manquante (classique | ai)");
    if (!SOURCES.includes(key)) die("source inconnue");
    const src = await db.siteSource.findUnique({ where: { key } }); if (!src) die("Lancez d'abord : npm run site -- init");
    if (key === "ai" && (f["active"] === "on" || f["sync"] === "on") && f["confirm"] !== "true") die("Activation du site AI : ajoutez --confirm (validation du compte central requise).");
    const d: Record<string, unknown> = {};
    if (f["guild"]) d["guildId"] = SNOWFLAKE.test(f["guild"]) ? f["guild"] : die("--guild invalide");
    if (f["channel"]) d["newsChannelId"] = SNOWFLAKE.test(f["channel"]) ? f["channel"] : die("--channel invalide");
    if (f["role"]) d["mentionRoleId"] = f["role"] === "none" ? null : SNOWFLAKE.test(f["role"]) ? f["role"] : die("--role invalide");
    if (f["color"]) { const n = Number(f["color"]); d["embedColor"] = Number.isInteger(n) && n >= 0 && n <= 0xFFFFFF ? n : die("--color invalide (ex. 0xC0C0C0)"); }
    if (f["footer"]) d["footerText"] = f["footer"].slice(0, 100);
    if (f["unpublish"]) d["unpublishMode"] = ["delete", "mark"].includes(f["unpublish"]) ? f["unpublish"] : die("--unpublish : delete | mark");
    if (f["archive"]) d["archiveMode"] = ["keep", "delete"].includes(f["archive"]) ? f["archive"] : die("--archive : keep | delete");
    if (Object.keys(d).length) await db.siteDiscordConfig.upsert({ where: { sourceKey: key }, create: { sourceKey: key, ...d }, update: d });
    const s: Record<string, unknown> = {};
    if (f["image-hosts"]) s["imageHosts"] = JSON.stringify(f["image-hosts"] === "none" ? [] : f["image-hosts"].split(",").map(h => h.trim().toLowerCase()).filter(h => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)));
    if (f["sync"]) s["syncEnabled"] = onoff(f["sync"], "sync");
    if (f["active"]) s["actif"] = onoff(f["active"], "active");
    if (Object.keys(s).length) await db.siteSource.update({ where: { key }, data: s });
    // Configuration corrigée : les synchronisations arrêtées sur erreur permanente repartent
    const r = await db.diffusion.updateMany({ where: { sourceKey: key, permanent: true }, data: { permanent: false, attempts: 0, lastError: null, lastErrorCode: null, nextAttemptAt: new Date() } });
    console.log(`✔ ${key} configuré${r.count ? ` — ${r.count} synchronisation(s) en erreur relancée(s)` : ""}. Variable d'environnement NEWS_SYNC_ENABLED=true requise pour que le bot envoie quoi que ce soit sur Discord.`);
  } else if (cmd === "create-key") {
    const key = pos[0] ?? die("source manquante (classique | ai)");
    if (!SOURCES.includes(key)) die("source inconnue");
    if (!(await db.siteSource.findUnique({ where: { key } }))) die("Lancez d'abord : npm run site -- init");
    const label = f["label"] && f["label"] !== "true" ? f["label"].slice(0, 80) : die("--label obligatoire");
    const scopes = f["scopes"] ? f["scopes"].split(",").map(s => s.trim()) : DEFAULT_SCOPES;
    for (const s of scopes) if (!(SCOPES as readonly string[]).includes(s)) die(`scope inconnu : ${s}`);
    const days = f["expires-days"] ? Number(f["expires-days"]) : null;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) die("--expires-days invalide");
    const k = generateApiKey();
    await db.siteApiKey.create({ data: { sourceKey: key, label, prefix: k.prefix, keyHash: k.hash, scopes: JSON.stringify(scopes), expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null } });
    console.log(`\n✔ Clé créée pour « ${key} ». COPIEZ-LA MAINTENANT : elle ne sera plus jamais affichée (seule son empreinte est stockée).\n\n  ${k.key}\n\nÀ placer dans une variable d'environnement SERVEUR du site (jamais dans le navigateur, jamais dans Git).`);
    if (key === "ai") console.log("⚠ Le site « ai » est inactif : cette clé sera refusée tant que la source n'est pas activée.");
  } else if (cmd === "revoke-key") {
    const prefix = pos[0] ?? die("préfixe de la clé manquant");
    const r = await db.siteApiKey.updateMany({ where: { prefix, revokedAt: null }, data: { revokedAt: new Date() } });
    console.log(r.count ? "✔ Clé révoquée (effet immédiat)." : "Aucune clé active avec ce préfixe.");
  } else die("Commandes : init | status | configure <source> … | create-key <source> --label … | revoke-key <prefix>");
}
main().catch(e => { console.error("✗", e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => db.$disconnect());
