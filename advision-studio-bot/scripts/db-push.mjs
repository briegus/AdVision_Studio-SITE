// Synchronisation EXPLICITE du schéma Prisma avec Neon. Plus jamais lancée au build ni au démarrage de Render.
//   npm run db:diff    → affiche ce qui changerait (lecture seule, ne modifie rien)
//   npm run db:push    → même chose, puis REFUSE d'appliquer sans --apply
//   npm run db:apply   → applique (sans --accept-data-loss : une modification destructrice est refusée)
// À lancer à la main, base disponible et instantané Neon pris. Échoue franchement si la base est injoignable.
import { spawnSync } from "node:child_process";
import "dotenv/config";

const url = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error("✗ DATABASE_URL doit commencer par postgresql:// (URL Neon). Valeur actuelle : " + (url ? url.slice(0, 12) + "…" : "(vide)"));
  process.exit(1);
}
// La CLI Prisma doit passer par la connexion DIRECTE (le pooler Neon/pgbouncer ne supporte pas db push).
const direct = process.env.DIRECT_URL || url;
process.env.DIRECT_URL = direct;
const shell = process.platform === "win32";
const apply = process.argv.includes("--apply");

// 1. Lecture seule : différences entre la base et prisma/schema.prisma
console.log("→ Différences schéma ⇄ base (lecture seule)…");
const diff = spawnSync("npx", ["prisma", "migrate", "diff", "--from-url", direct, "--to-schema-datamodel", "prisma/schema.prisma", "--script"], { encoding: "utf8", env: process.env, shell });
if (diff.status !== 0) { console.error("✗ Base injoignable ou erreur Prisma : rien n'a été modifié.\n" + (diff.stderr || "").slice(0, 600)); process.exit(1); }
const sql = (diff.stdout || "").trim();
if (!sql || /^-- This is an empty migration\.?$/m.test(sql)) { console.log("✔ Le schéma est déjà à jour : rien à appliquer."); process.exit(0); }
console.log(sql);
if (/\bDROP\b/i.test(sql)) console.log("\n⚠ Ces modifications contiennent un DROP (suppression). Elles seront refusées par Prisma sans --accept-data-loss ; vérifiez-les avant tout.");
if (!apply) { console.log("\nSimulation uniquement. Pour appliquer : npm run db:apply (après instantané Neon)."); process.exit(0); }

// 2. Application explicite
const r = spawnSync("npx", ["prisma", "db", "push", "--skip-generate"], { stdio: "inherit", env: process.env, shell });
process.exit(r.status ?? 1);
