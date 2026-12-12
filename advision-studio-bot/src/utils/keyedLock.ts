// utils/keyedLock.ts — Verrou par clé (module pur). Sérialise les opérations « lire → modifier → écrire » portant sur la MÊME clé
// (un sondage, un giveaway) dans ce processus : deux clics simultanés ne s'écrasent plus. Aucune migration de base nécessaire.
// Limite assumée : valable pour UNE instance du bot (c'est le cas sur Render avec une seule instance) ; avec plusieurs instances, il faudrait un verrou en base.
const tails = new Map<string, Promise<unknown>>();

export async function withKeyedLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>(r => { release = r; });
  const tail = prev.then(() => mine);
  tails.set(key, tail);
  try { await prev.catch(() => {}); return await fn(); }
  finally { release(); if (tails.get(key) === tail) tails.delete(key); }
}
export const pendingLocks = (): number => tails.size;
