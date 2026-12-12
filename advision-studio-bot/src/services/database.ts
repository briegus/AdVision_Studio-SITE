// ═══════════════════════════════════════════════════════════════════════════════
// database.ts — Service DB V3
//
// AMÉLIORATIONS :
//  • Cache LRU simple avec TTL individuel par entrée
//  • Cache produits par catégorie avec invalidation chirurgicale
//  • Cache config avec invalidation explicite
//  • Retry automatique sur les erreurs Prisma transitoires (P1001, P1008, P2024)
//  • db.$disconnect propre exposé
//  • Types stricts sur toutes les fonctions
// ═══════════════════════════════════════════════════════════════════════════════


// ═════ fusionné depuis src/services/schemaCheck.ts (limite de 100 fichiers GitHub) ═════
// Pur (aucun import Prisma) : testable sans base ni client généré.
/** Une erreur Prisma signifie-t-elle « table ou colonne manquante » ? (P2021 = table absente, P2022 = colonne absente) */
export function isSchemaMismatch(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "P2021" || code === "P2022";
}
// ═════ fin de la fusion ═════

import { PrismaClient, type Prisma } from "@prisma/client";

// ── Singleton Prisma ──────────────────────────────────────────────────────────
const g = globalThis as unknown as { _db?: PrismaClient };
export const db = g._db ?? new PrismaClient({
  log: process.env["NODE_ENV"] === "development" ? ["error", "warn"] : ["error"],
  datasources: { db: { url: process.env["DATABASE_URL"] } },
  errorFormat: "minimal",
});
if (process.env["NODE_ENV"] !== "production") g._db = db;

// ── Retry sur erreurs transitoires ──────────────────────────────────────────
// P1001 injoignable · P1002 timeout · P1008 timeout opération · P1017 connexion fermée par le serveur
// (Neon coupe les connexions inactives et endort la base) · P2024 pool saturé.
const RETRYABLE = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);

export async function dbQuery<T>(fn: () => Promise<T>, retries = 5): Promise<T> {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (!RETRYABLE.has(code ?? "") || attempt === retries - 1) throw err;
      const delay = 300 * 2 ** attempt; // 300ms, 600ms, 1,2s, 2,4s (laisse le temps à Neon de se réveiller)
      await new Promise(r => setTimeout(r, delay));
      console.warn(`[DB] Retry ${attempt + 1}/${retries} après erreur ${code}`);
    }
  }
  throw new Error("dbQuery: unreachable");
}

// ═══════════════════════════════════════════════════════════════════════════════
// CACHE CONFIG (TTL 30s)
// ═══════════════════════════════════════════════════════════════════════════════
type AnyConfig = Awaited<ReturnType<typeof db.config.findFirst>>;

let _cfgCache:  AnyConfig | null = null;
let _cfgCacheAt = 0;
const CFG_TTL   = 30_000;

export async function getCachedConfig(): Promise<AnyConfig> {
  if (_cfgCache && Date.now() - _cfgCacheAt < CFG_TTL) return _cfgCache;
  _cfgCache   = await dbQuery(() => db.config.findFirst());
  _cfgCacheAt = Date.now();
  return _cfgCache;
}

export function invalidateConfigCache(): void {
  _cfgCache   = null;
  _cfgCacheAt = 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
// CACHE PANELS (TTL 60s — change rarement)
// ═══════════════════════════════════════════════════════════════════════════════
type Panel = Awaited<ReturnType<typeof db.ticketPanel.findMany>>[number];

let _panelsCache:  Panel[]  = [];
let _panelsCacheAt = 0;
const PANELS_TTL   = 60_000;

export async function getCachedPanels(): Promise<Panel[]> {
  if (_panelsCache.length > 0 && Date.now() - _panelsCacheAt < PANELS_TTL) return _panelsCache;
  _panelsCache   = await dbQuery(() => db.ticketPanel.findMany({ where: { isActive: true } }));
  _panelsCacheAt = Date.now();
  return _panelsCache;
}

export function invalidatePanelsCache(): void {
  _panelsCache   = [];
  _panelsCacheAt = 0;
}


/** Test de connexion au démarrage : message clair au lieu d'un crash obscur plus tard. */
export async function assertDatabaseReachable(): Promise<void> {
  const url = process.env["DATABASE_URL"] ?? "";
  if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error(
      "DATABASE_URL doit être une URL PostgreSQL Neon (postgresql://user:motdepasse@ep-xxx.region.aws.neon.tech/neondb?sslmode=require). " +
      `Valeur actuelle : « ${url.slice(0, 12)}… ». Les anciennes URLs SQLite (file:...) ne sont plus supportées.`
    );
  }
  await dbQuery(() => db.$queryRaw`SELECT 1`);
}



// ── Contrôle du schéma au démarrage ─────────────────────────────────────────────────────────────────────
// Le build n'applique PLUS le schéma à Neon (avant : db push à chaque déploiement). Il faut donc s'assurer, au démarrage, que la base
// correspond bien à prisma/schema.prisma : sinon le bot démarrerait « à moitié » et échouerait plus tard, de façon obscure.

/** Lit une ligne de CHAQUE table du schéma (toutes colonnes) : détecte tables et colonnes manquantes sans rien modifier. */
export async function checkSchemaCurrent(): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  const { Prisma } = await import("@prisma/client");
  for (const m of Prisma.dmmf.datamodel.models) {
    const accessor = (db as unknown as Record<string, { findFirst: () => Promise<unknown> } | undefined>)[m.name.charAt(0).toLowerCase() + m.name.slice(1)];
    if (!accessor) continue;
    try { await accessor.findFirst(); }
    catch (e) { if (isSchemaMismatch(e)) problems.push(`${m.name} (${(e as { code: string }).code})`); else throw e; }
  }
  return { ok: problems.length === 0, problems };
}
