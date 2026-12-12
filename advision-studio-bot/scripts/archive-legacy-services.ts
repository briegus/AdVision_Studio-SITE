// Archive les anciennes prestations (pub vidéo IA, logo) — SIMULATION par défaut.
//   npx tsx scripts/archive-legacy-services.ts            → affiche ce qui serait archivé, n'écrit rien
//   npx tsx scripts/archive-legacy-services.ts --apply    → applique (archivage seulement, jamais de suppression)
// À lancer à la main, base disponible et sauvegardée (instantané Neon). Jamais exécuté au démarrage ni au build.
import "dotenv/config";
import { archiveLegacyServices, formatReport } from "../src/studio/catalog.js";
import { db } from "../src/services/database.js";

const apply = process.argv.includes("--apply");
try {
  const report = await archiveLegacyServices({ apply });
  console.log(formatReport(report));
  if (!apply) console.log("\nPour appliquer : relancez avec --apply (après sauvegarde de la base).");
} catch (e) {
  console.error("✗ Archivage interrompu :", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await db.$disconnect?.();
}
