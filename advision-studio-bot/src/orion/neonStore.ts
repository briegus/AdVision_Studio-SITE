// ═══════════════════════════════════════════════════════════════════════════════
// orion/neonStore.ts — Quotas d'AdVision Orion PERSISTANTS dans Neon (survivent aux redémarrages de Render).
//   • store du garde-fou (governor.mjs)  : compteurs du jour par utilisateur et GLOBAUX (Groq compte par organisation)
//   • quota de recherche Web (search)    : mensuel (fournisseur gratuit) et par utilisateur et par jour
// Aucune dépendance Express ; la base est injectée → testable avec une base en mémoire.
// ═══════════════════════════════════════════════════════════════════════════════

/** Sous-ensemble de PrismaClient réellement utilisé (permet un faux en test). */
export interface UsageDb {
  aiUsageDaily: {
    findUnique(a: { where: { userId_day: { userId: string; day: string } } }): Promise<{ requests: number; tokens: number } | null>;
    upsert(a: { where: { userId_day: { userId: string; day: string } }; create: { userId: string; day: string; requests: number; tokens: number }; update: { requests: { increment: number }; tokens: { increment: number } } }): Promise<unknown>;
    deleteMany(a: { where: { day: { lt: string } } }): Promise<unknown>;
  };
  aiUsageGlobalDaily: {
    findUnique(a: { where: { day: string } }): Promise<{ requests: number; tokens: number } | null>;
    upsert(a: { where: { day: string }; create: { day: string; requests: number; tokens: number }; update: { requests: { increment: number }; tokens: { increment: number } } }): Promise<unknown>;
    deleteMany(a: { where: { day: { lt: string } } }): Promise<unknown>;
  };
  aiSearchUsage: {
    findUnique(a: { where: { key: string } }): Promise<{ count: number } | null>;
    upsert(a: { where: { key: string }; create: { key: string; count: number }; update: { count: { increment: number } } }): Promise<unknown>;
    updateMany(a: { where: { key: string; count: { gt: number } }; data: { count: { decrement: number } } }): Promise<unknown>;
    deleteMany(a: { where: { updatedAt: { lt: Date } } }): Promise<unknown>;
  };
}

const pos = (n: number | undefined): number => Math.max(0, n ?? 0);
/** Deux requêtes simultanées peuvent créer la même ligne (clé unique) : la perdante reçoit P2002. On rejoue UNE fois — la ligne existe alors, l'incrément s'applique. */
async function upsertOnce<T>(op: () => Promise<T>): Promise<T> {
  try { return await op(); }
  catch (e) { if ((e as { code?: unknown } | null)?.code === "P2002") return await op(); throw e; }
}
const dayMinus = (day: string, n: number): string => new Date(Date.parse(day + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

/** Store du garde-fou de quotas. Toute erreur de base REMONTE : le garde-fou refuse alors la requête (jamais de génération hors quota). */
export function createNeonStore(db: UsageDb) {
  let prunedDay = "";
  // Purge opportuniste (une fois par jour et par processus, uniquement quand la base est DÉJÀ utilisée : ne réveille jamais Neon seule).
  const prune = (day: string): void => {
    if (prunedDay === day) return;
    prunedDay = day;
    const cutoff = dayMinus(day, 8);
    void db.aiUsageDaily.deleteMany({ where: { day: { lt: cutoff } } }).catch(() => {});
    void db.aiUsageGlobalDaily.deleteMany({ where: { day: { lt: cutoff } } }).catch(() => {});
    void db.aiSearchUsage.deleteMany({ where: { updatedAt: { lt: new Date(Date.parse(day + "T00:00:00Z") - 40 * 86_400_000) } } }).catch(() => {});
  };
  return {
    async getGlobal(day: string) { const r = await db.aiUsageGlobalDaily.findUnique({ where: { day } }); return { requests: pos(r?.requests), tokens: pos(r?.tokens) }; },
    async addGlobal(day: string, requests: number, tokens: number) {
      prune(day);
      await upsertOnce(() => db.aiUsageGlobalDaily.upsert({ where: { day }, create: { day, requests: pos(requests), tokens: pos(tokens) }, update: { requests: { increment: requests }, tokens: { increment: tokens } } }));
    },
    async getUser(userId: string, day: string) { const r = await db.aiUsageDaily.findUnique({ where: { userId_day: { userId, day } } }); return { requests: pos(r?.requests), tokens: pos(r?.tokens) }; },
    async addUser(userId: string, day: string, requests: number, tokens: number) {
      await upsertOnce(() => db.aiUsageDaily.upsert({ where: { userId_day: { userId, day } }, create: { userId, day, requests: pos(requests), tokens: pos(tokens) }, update: { requests: { increment: requests }, tokens: { increment: tokens } } }));
    },
  };
}

/** Quota de recherche Web persistant. Même interface que createSearchQuota (search.mjs) mais asynchrone. */
export function createNeonSearchQuota(db: UsageDb, o: { monthly: number; perUserDaily: number; now?: () => number }) {
  const now = o.now ?? Date.now;
  const keys = (userId: string) => { const iso = new Date(now()).toISOString(); return { m: `m:${iso.slice(0, 7)}`, u: `u:${userId}:${iso.slice(0, 10)}` }; };
  const count = async (key: string) => pos((await db.aiSearchUsage.findUnique({ where: { key } }))?.count);
  const add = (key: string, n: number) => upsertOnce(() => db.aiSearchUsage.upsert({ where: { key }, create: { key, count: n }, update: { count: { increment: n } } }));
  return {
    async take(userId: string): Promise<{ ok: true } | { ok: false; code: string }> {
      const k = keys(userId);
      if ((await count(k.m)) + 1 > o.monthly) return { ok: false, code: "web_search_quota" };
      if ((await count(k.u)) + 1 > o.perUserDaily) return { ok: false, code: "web_search_user_quota" };
      await add(k.m, 1); await add(k.u, 1);
      return { ok: true };
    },
    async refund(userId: string): Promise<void> {
      const k = keys(userId);
      await db.aiSearchUsage.updateMany({ where: { key: k.m, count: { gt: 0 } }, data: { count: { decrement: 1 } } }).catch(() => {});
      await db.aiSearchUsage.updateMany({ where: { key: k.u, count: { gt: 0 } }, data: { count: { decrement: 1 } } }).catch(() => {});
    },
    async status() { const k = keys("-"); return { month: await count(k.m), monthly: o.monthly, perUserDaily: o.perUserDaily }; },
  };
}
