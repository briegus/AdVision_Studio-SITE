// ═══════════════════════════════════════════════════════════════════════════════
// studio/newsService.ts — Actualités synchronisées avec un site (accès base). Utilisé par api/siteNewsRoutes.ts et par le worker newsSync.ts.
// RÈGLE CENTRALE : chaque fonction reçoit la source (« classique » | « ai ») issue de la CLÉ D'API et filtre TOUJOURS dessus.
// Aucune fonction ne lit ni n'écrit une annonce d'une autre origine, ni une annonce historique (idExterne NULL).
// ═══════════════════════════════════════════════════════════════════════════════
import { db, isSchemaMismatch } from "../services/database.js";
import { logAudit } from "./notify.js";
import { withKeyedLock } from "../utils/keyedLock.js";
import { parseBearer, parseScopes, verifySecret, keyUsable, type Scope } from "./newsCore.js";
import { transition, newsContentHash, syncStatus, globalSyncEnabled, type NewsAction, type NewsInput, type NewsStatut, type SyncStatus, buildEmbedData, classifyDiscordError, extractRef, planSync, retryDelayMs, MAX_ATTEMPTS, NEVER, STALE_LOCK_MS, type NewsMark, type SyncOp } from "./newsCore.js";
import { notifyStudio } from "./notify.js";

// ═════ fusionné depuis src/studio/newsSync.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// studio/newsSync.ts — Synchronisation Discord des actualités (worker). Commun aux deux sites, SANS mélange : chaque ligne `Diffusion`
// porte sa source, son salon et son message ; les réglages (salon, rôle, couleur, modes) viennent de la SiteSource de la ligne.
//
// Principe : on compare l'état VOULU (Annonce.statut / version / contentHash) à l'état APPLIQUÉ (Diffusion.state / messageId / appliedHash)
// et on fait UN geste (planSync, testé). Rejouer le worker ne fait donc jamais deux messages.
//   • réservation atomique (lockedAt) ; reprise d'une réservation périmée après 10 min
//   • référence « ref:<id> » dans le pied du message : un message envoyé juste avant un crash est retrouvé et adopté, pas dupliqué
//   • erreurs transitoires → reprise avec délai croissant (8 tentatives max) ; permanentes (permission, salon) → arrêt + alerte staff UNE fois
//   • une modification arrivée pendant l'envoi n'est jamais perdue (targetVersion > appliedVersion → nouvelle échéance immédiate)
//   • aucune mention : allowedMentions vide, sauf le rôle configuré par un administrateur du bot, uniquement à l'envoi initial
// Désactivé tant que NEWS_SYNC_ENABLED n'est pas « true » ET que SiteSource.syncEnabled n'est pas vrai pour le site concerné.
// ═══════════════════════════════════════════════════════════════════════════════
import { EmbedBuilder, type Client, type Message, type TextChannel } from "discord.js";






const TICK_MS = 30_000;
let running = false;
let warnedSchema = false;

const noMentions = { parse: [] as never[] };

async function getChannel(client: Client, id: string): Promise<TextChannel> {
  const ch = await client.channels.fetch(id);                       // lève DiscordAPIError 10003 / 50001 si inconnu / inaccessible
  if (!ch || !ch.isTextBased() || ch.isDMBased()) throw Object.assign(new Error("Salon introuvable ou non textuel"), { code: 10003 });
  return ch as TextChannel;
}

async function findOrphan(ch: TextChannel, diffusionId: string, botId: string): Promise<Message | null> {
  const msgs = await ch.messages.fetch({ limit: 50 });
  for (const m of msgs.values()) if (m.author.id === botId && extractRef(m.embeds[0]?.footer?.text) === diffusionId) return m;
  return null;
}

type Job = NonNullable<Awaited<ReturnType<typeof loadJob>>>;
async function loadJob(id: string) { return db.diffusion.findUnique({ where: { id }, include: { annonce: true } }); }

/** Exécute UN geste Discord. Renvoie l'identifiant du message à mémoriser (null si le message n'existe plus). */
async function execute(client: Client, job: Job, ctx: SourceCtx, op: SyncOp, current: string | null): Promise<string | null> {
  if (op === "none") return current;
  const a = job.annonce;
  const view = { titre: a.titre, contenu: a.contenu, categorie: a.categorie, imageUrl: a.imageUrl, lien: a.lien };
  const embed = (mark: NewsMark) => new EmbedBuilder(buildEmbedData(view, ctx, job.id, mark));
  const ch = await getChannel(client, job.channelId);

  const sendNew = async (): Promise<string> => {
    const orphan = await findOrphan(ch, job.id, client.user!.id);   // un envoi précédent a pu réussir sans que la base le sache
    if (orphan) { await orphan.edit({ embeds: [embed("live")], allowedMentions: noMentions }); return orphan.id; }
    const role = ctx.mentionRoleId;
    const m = await ch.send({ content: role ? `<@&${role}>` : undefined, embeds: [embed("live")], allowedMentions: role ? { roles: [role] } : noMentions });
    return m.id;
  };
  const fetchMsg = async (): Promise<Message | null> => {
    if (!current) return null;
    try { return await ch.messages.fetch(current); }
    catch (e) { if (classifyDiscordError(e).kind === "message_gone") return null; throw e; }
  };

  switch (op) {
    case "send": return sendNew();
    case "edit": {
      const m = await fetchMsg();
      if (!m) return sendNew();                                      // message supprimé à la main : on le republie
      await m.edit({ embeds: [embed("live")], allowedMentions: noMentions });
      return m.id;
    }
    case "delete": {
      const m = await fetchMsg();
      if (m) await m.delete().catch((e) => { if (classifyDiscordError(e).kind !== "message_gone") throw e; });
      return null;
    }
    case "mark_retired":
    case "mark_archived": {
      const m = await fetchMsg();
      if (!m) return null;
      await m.edit({ embeds: [embed(op === "mark_retired" ? "retired" : "archived")], allowedMentions: noMentions });
      return m.id;
    }
  }
}

async function processOne(client: Client, id: string): Promise<void> {
  const now = new Date();
  const claim = await db.diffusion.updateMany({
    where: { id, permanent: false, OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - STALE_LOCK_MS) } }] },
    data: { lockedAt: now, attempts: { increment: 1 } },
  });
  if (claim.count !== 1) return;                                      // pris par un autre tour / une autre instance
  const job = await loadJob(id);
  if (!job) return;
  const ctx = await loadSourceCtx(job.sourceKey);
  const planned = job.annonce.version;
  const hash = job.annonce.contentHash ?? newsContentHash(job.annonce as never);
  try {
    if (!ctx || !ctx.syncEnabled) { await db.diffusion.updateMany({ where: { id }, data: { lockedAt: null, attempts: { decrement: 1 } } }); return; }
    const plan = planSync({ statut: job.annonce.statut as NewsStatut, hash }, { state: job.state as never, messageId: job.messageId, appliedHash: job.appliedHash }, ctx);
    const messageId = await execute(client, job, ctx, plan.op, job.messageId);
    await db.diffusion.updateMany({ where: { id }, data: {
      state: plan.nextState, messageId: plan.keepsMessage ? messageId : null, appliedVersion: planned, appliedHash: hash,
      attempts: 0, lastError: null, lastErrorCode: null, permanent: false, lockedAt: null, nextAttemptAt: NEVER,
      ...(plan.op === "send" ? { sentAt: new Date() } : {}),
    } });
    // Une modification arrivée pendant l'exécution n'est jamais perdue
    await db.diffusion.updateMany({ where: { id, targetVersion: { gt: planned } }, data: { nextAttemptAt: new Date() } });
    if (plan.op !== "none") console.log(`[NEWS] ${job.sourceKey}/${job.annonce.idExterne} → ${plan.op}`);
  } catch (e) {
    const c = classifyDiscordError(e);
    const permanent = c.kind === "permanent" || job.attempts >= MAX_ATTEMPTS;
    const msg = permanent && c.kind !== "permanent" ? `Abandon après ${MAX_ATTEMPTS} tentatives : ${c.message}` : c.message;
    await db.diffusion.updateMany({ where: { id }, data: {
      lastError: msg, lastErrorCode: c.code, permanent, lockedAt: null,
      nextAttemptAt: permanent ? NEVER : new Date(Date.now() + retryDelayMs(job.attempts)),
    } });
    await db.diffusion.updateMany({ where: { id, targetVersion: { gt: planned } }, data: { nextAttemptAt: new Date(), permanent: false } });
    console.error(`[NEWS] ${job.sourceKey}/${job.annonce.idExterne} : ${permanent ? "ÉCHEC PERMANENT" : "échec, nouvelle tentative"} (${c.code ?? "?"}) ${c.message}`);
    if (permanent) {
      await notifyStudio(client, "erreur", {
        title: `Synchronisation Discord impossible — ${ctx?.nom ?? job.sourceKey}`,
        description: `Actualité **${job.annonce.titre.slice(0, 100)}**\n${msg}\nCorrigez le salon / les permissions du bot, puis relancez la synchronisation (API : POST /news/{externalId}/retry).`,
        dedupeKey: `news:${job.id}:${c.code ?? "x"}`,
      }).catch(() => {});
    }
  }
}

export async function newsSyncTick(client: Client): Promise<void> {
  if (running || !globalSyncEnabled() || !client.isReady()) return;
  running = true;
  try {
    const enabled = await db.siteSource.findMany({ where: { actif: true, syncEnabled: true }, select: { key: true } });
    if (!enabled.length) return;
    const now = new Date();
    const due = await db.diffusion.findMany({
      where: { sourceKey: { in: enabled.map(s => s.key) }, permanent: false, nextAttemptAt: { lte: now }, OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - STALE_LOCK_MS) } }] },
      orderBy: { nextAttemptAt: "asc" }, take: 20, select: { id: true },
    });
    for (const d of due) await processOne(client, d.id);             // séquentiel : respecte les limites de débit de Discord
  } catch (e) {
    if (isSchemaMismatch(e)) { if (!warnedSchema) { warnedSchema = true; console.warn("[NEWS] schéma non migré (tables SiteSource/Diffusion absentes) : synchronisation inactive. Voir RAPPORT-CORRIGE_10.md."); } }
    else console.error("[JOB:news]", e);
  } finally { running = false; }
}

/** Crée les deux sites s'ils n'existent pas (« ai » inactif, synchronisation désactivée). Aucune clé, aucun salon : rien n'est ouvert. */
export async function ensureSources(): Promise<void> {
  for (const [key, nom, actif] of [["classique", "AdVision Studio", true], ["ai", "AdVision Studio AI", false]] as const)
    await db.siteSource.upsert({ where: { key }, create: { key, nom, actif }, update: {} });
}

export function startNewsJobs(client: Client): void {
  const guard = (name: string, fn: () => Promise<unknown>) => fn().catch((e) => {
    if (isSchemaMismatch(e)) { if (!warnedSchema) { warnedSchema = true; console.warn(`[NEWS] schéma non migré : ${name} ignoré. Appliquez la migration additive (npm run db:apply) — voir RAPPORT-CORRIGE_10.md.`); } }
    else console.error(`[JOB:news:${name}]`, e);
  });
  void guard("sources", ensureSources);
  if (globalSyncEnabled()) {
    setInterval(() => { void newsSyncTick(client); }, TICK_MS).unref();
    setInterval(() => { void guard("reconcile", reconcileDiffusions); }, 10 * 60_000).unref();
    setTimeout(() => { void guard("reconcile", reconcileDiffusions); }, 45_000).unref();
    console.log("[NEWS] synchronisation Discord ACTIVE (NEWS_SYNC_ENABLED=true) — chaque site reste désactivé tant que son interrupteur n'est pas activé.");
  } else console.log("[NEWS] synchronisation Discord désactivée (NEWS_SYNC_ENABLED ≠ true) : l'API enregistre les actualités, rien n'est envoyé.");
  setInterval(() => { void guard("purge", () => db.apiIdempotency.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 48 * 3_600_000) } } })); }, 6 * 3_600_000).unref();
}
// ═════ fin de la fusion ═════

export interface SourceCtx {
  key: string; nom: string; imageHosts: string[]; syncEnabled: boolean;
  guildId: string | null; channelId: string | null; mentionRoleId: string | null;
  embedColor: number | null; footerText: string | null; unpublishMode: string; archiveMode: string;
}
export type Result<T> = { ok: true; status: number; data: T } | { ok: false; status: number; code: string; message: string; extra?: Record<string, unknown> };
const fail = (status: number, code: string, message: string, extra?: Record<string, unknown>): Result<never> => ({ ok: false, status, code, message, extra });
const isUnique = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "P2002";

export async function loadSourceCtx(key: string): Promise<SourceCtx | null> {
  const s = await db.siteSource.findUnique({ where: { key }, include: { discord: true } });
  if (!s) return null;
  let hosts: string[] = [];
  try { const v = JSON.parse(s.imageHosts); if (Array.isArray(v)) hosts = v.filter((h): h is string => typeof h === "string"); } catch { /* liste vide */ }
  const d = s.discord;
  return {
    key: s.key, nom: s.nom, imageHosts: hosts, syncEnabled: s.syncEnabled,
    guildId: d?.guildId ?? null, channelId: d?.newsChannelId ?? null, mentionRoleId: d?.mentionRoleId ?? null,
    embedColor: d?.embedColor ?? null, footerText: d?.footerText ?? null, unpublishMode: d?.unpublishMode ?? "delete", archiveMode: d?.archiveMode ?? "keep",
  };
}

type Row = NonNullable<Awaited<ReturnType<typeof db.annonce.findUnique>>> & { diffusions?: DiffRow[] };
type DiffRow = NonNullable<Awaited<ReturnType<typeof db.diffusion.findFirst>>>;

export interface DiscordView {
  status: SyncStatus; state: string | null; attempts: number; lastError: string | null; permanent: boolean;
  appliedVersion: number | null; targetVersion: number | null; messageUrl: string | null;
}
export function discordView(ctx: SourceCtx, diffs: DiffRow[] | undefined): DiscordView {
  const d = (diffs ?? []).find(x => x.channelId === ctx.channelId) ?? null;
  return {
    status: syncStatus({ globalEnabled: globalSyncEnabled(), sourceEnabled: ctx.syncEnabled, hasChannel: !!ctx.channelId, diffusion: d }),
    state: d?.state ?? null, attempts: d?.attempts ?? 0, lastError: d?.lastError ?? null, permanent: d?.permanent ?? false,
    appliedVersion: d?.appliedVersion ?? null, targetVersion: d?.targetVersion ?? null,
    messageUrl: d?.messageId && (d.guildId ?? ctx.guildId) ? `https://discord.com/channels/${d.guildId ?? ctx.guildId}/${d.channelId}/${d.messageId}` : null,
  };
}
export function toApi(ctx: SourceCtx, a: Row) {
  return {
    externalId: a.idExterne, titre: a.titre, contenu: a.contenu, categorie: a.categorie, imageUrl: a.imageUrl, lien: a.lien, lienSource: a.lienSource,
    pinned: a.pinned, statut: a.statut as NewsStatut, version: a.version, createdAt: a.createdAt, publieLe: a.publieLe, modifieLe: a.modifieLe,
    depublieLe: a.depublieLe, archiveLe: a.archiveLe, discord: discordView(ctx, a.diffusions),
  };
}

const audit = (ctx: SourceCtx, prefix: string, action: string, a: { id: string; idExterne: string | null }, details?: string) =>
  logAudit({ action: `news.${action}`, objetType: "annonce", objetId: a.id, auteur: `site:${ctx.key}:${prefix}`, details: `${a.idExterne ?? ""} ${details ?? ""}`.trim() });

/** Planifie (ou replanifie) la diffusion Discord d'une actualité. Sans salon configuré : aucune ligne (le rattrapage `reconcile` la créera plus tard). */
export async function queueDiffusion(ctx: SourceCtx, a: { id: string; version: number }): Promise<boolean> {
  if (!ctx.channelId) return false;
  await db.diffusion.upsert({
    where: { annonceId_channelId: { annonceId: a.id, channelId: ctx.channelId } },
    create: { annonceId: a.id, sourceKey: ctx.key, guildId: ctx.guildId, channelId: ctx.channelId, targetVersion: a.version, nextAttemptAt: new Date() },
    update: { targetVersion: a.version, nextAttemptAt: new Date(), attempts: 0, lastError: null, lastErrorCode: null, permanent: false },
  });
  return true;
}

async function fresh(ctx: SourceCtx, externalId: string): Promise<Row | null> {
  return db.annonce.findFirst({ where: { origine: ctx.key, idExterne: externalId }, include: { diffusions: true } }) as Promise<Row | null>;
}

export async function getNews(ctx: SourceCtx, externalId: string): Promise<Result<ReturnType<typeof toApi>>> {
  const a = await fresh(ctx, externalId);
  return a ? { ok: true, status: 200, data: toApi(ctx, a) } : fail(404, "not_found", "Actualité introuvable.");
}

export async function listNews(ctx: SourceCtx, o: { statut?: string; limit: number; cursor?: string }) {
  const rows = await db.annonce.findMany({
    where: { origine: ctx.key, idExterne: { not: null }, ...(o.statut ? { statut: o.statut } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: o.limit + 1,
    ...(o.cursor ? { cursor: { id: o.cursor }, skip: 1 } : {}), include: { diffusions: true },
  }) as Row[];
  const page = rows.slice(0, o.limit);
  return { items: page.map(r => toApi(ctx, r)), nextCursor: rows.length > o.limit ? page[page.length - 1]!.id : null };
}

export async function createNews(ctx: SourceCtx, input: NewsInput, publish: boolean, keyPrefix: string): Promise<Result<ReturnType<typeof toApi>>> {
  const hash = newsContentHash(input);
  const existing = await fresh(ctx, input.externalId);
  const replay = (e: Row): Result<ReturnType<typeof toApi>> => e.contentHash === hash
    ? { ok: true, status: 200, data: toApi(ctx, e) }
    : fail(409, "already_exists", "Cette actualité existe déjà avec un contenu différent : utilisez PUT /news/{externalId}.");
  if (existing) return replay(existing);
  const now = new Date();
  try {
    const a = await db.annonce.create({ data: {
      titre: input.titre, contenu: input.contenu, categorie: input.categorie, imageUrl: input.imageUrl, lien: input.lien, lienSource: input.lienSource,
      pinned: input.pinned, authorId: `site:${ctx.key}`, origine: ctx.key, idExterne: input.externalId, statut: publish ? "publie" : "brouillon",
      version: 1, contentHash: hash, publieLe: publish ? now : null,
    } });
    if (publish) await queueDiffusion(ctx, a);
    await audit(ctx, keyPrefix, "cree", a, publish ? "publié" : "brouillon");
    return { ok: true, status: 201, data: toApi(ctx, (await fresh(ctx, input.externalId))!) };
  } catch (e) {
    if (isUnique(e)) { const again = await fresh(ctx, input.externalId); if (again) return replay(again); }   // deux créations simultanées : la seconde rejoue la première
    throw e;
  }
}

export async function updateNews(ctx: SourceCtx, externalId: string, input: NewsInput, expectedVersion: number, keyPrefix: string): Promise<Result<ReturnType<typeof toApi>>> {
  const cur = await fresh(ctx, externalId);
  if (!cur) return fail(404, "not_found", "Actualité introuvable.");
  if (cur.statut === "archive") return fail(409, "invalid_state", "Une actualité archivée n'est plus modifiable : restaurez-la d'abord.");
  if (cur.version !== expectedVersion) return fail(412, "version_mismatch", "La version a changé : relisez l'actualité avant de la modifier.", { currentVersion: cur.version });
  const hash = newsContentHash(input);
  if (cur.contentHash === hash) return { ok: true, status: 200, data: toApi(ctx, cur) };   // aucun changement : pas de nouvelle version
  const r = await db.annonce.updateMany({
    where: { id: cur.id, version: expectedVersion, statut: { not: "archive" } },
    data: { titre: input.titre, contenu: input.contenu, categorie: input.categorie, imageUrl: input.imageUrl, lien: input.lien, lienSource: input.lienSource,
            pinned: input.pinned, contentHash: hash, modifieLe: new Date(), version: { increment: 1 } },
  });
  if (r.count !== 1) { const now = await fresh(ctx, externalId); return fail(412, "version_mismatch", "La version a changé pendant la modification.", { currentVersion: now?.version ?? null }); }
  const a = (await fresh(ctx, externalId))!;
  if (a.statut === "publie") await queueDiffusion(ctx, a);
  await audit(ctx, keyPrefix, "modifie", a, `v${a.version}`);
  return { ok: true, status: 200, data: toApi(ctx, (await fresh(ctx, externalId))!) };
}

export async function transitionNews(ctx: SourceCtx, externalId: string, action: NewsAction, keyPrefix: string): Promise<Result<ReturnType<typeof toApi>>> {
  const cur = await fresh(ctx, externalId);
  if (!cur) return fail(404, "not_found", "Actualité introuvable.");
  const to = transition(cur.statut as NewsStatut, action);
  if (!to) return fail(409, "invalid_state", `Action « ${action} » impossible depuis l'état « ${cur.statut} ».`, { statut: cur.statut });
  const now = new Date();
  const stamp = to === "publie" ? { publieLe: now } : to === "depublie" ? { depublieLe: now } : to === "archive" ? { archiveLe: now } : {};
  const r = await db.annonce.updateMany({ where: { id: cur.id, statut: cur.statut, version: cur.version }, data: { statut: to, modifieLe: now, version: { increment: 1 }, ...stamp } });
  if (r.count !== 1) return fail(409, "concurrent_modification", "L'actualité a été modifiée en même temps : réessayez.");
  const a = (await fresh(ctx, externalId))!;
  if (to === "publie" || (a.diffusions ?? []).length > 0) await queueDiffusion(ctx, a);
  await audit(ctx, keyPrefix, action === "publish" ? "publie" : action === "unpublish" ? "depublie" : action === "archive" ? "archive" : "restaure", a, `${cur.statut} → ${to}`);
  return { ok: true, status: 200, data: toApi(ctx, (await fresh(ctx, externalId))!) };
}

/** Relance une synchronisation en erreur (ou jamais planifiée) : remet à zéro tentatives et erreur permanente. */
export async function retryNews(ctx: SourceCtx, externalId: string, keyPrefix: string): Promise<Result<ReturnType<typeof toApi>>> {
  const a = await fresh(ctx, externalId);
  if (!a) return fail(404, "not_found", "Actualité introuvable.");
  if (!ctx.channelId) return fail(409, "config_incomplete", "Aucun salon Discord n'est configuré pour ce site.");
  await queueDiffusion(ctx, a);
  await audit(ctx, keyPrefix, "relance", a);
  return { ok: true, status: 202, data: toApi(ctx, (await fresh(ctx, externalId))!) };
}

// ───────────────────────────── Rattrapage (filet de sécurité) ─────────────────────────────
/** Crée les lignes de diffusion manquantes (salon configuré après coup) et réveille celles qui auraient une échéance perdue. Idempotent. */
export async function reconcileDiffusions(): Promise<{ created: number; woken: number }> {
  let created = 0;
  const sources = await db.siteSource.findMany({ where: { actif: true }, include: { discord: true } });
  for (const s of sources) {
    const channelId = s.discord?.newsChannelId;
    if (!channelId) continue;
    const missing = await db.annonce.findMany({
      where: { origine: s.key, idExterne: { not: null }, statut: "publie", diffusions: { none: { channelId } } },
      select: { id: true, version: true }, take: 200,
    });
    for (const a of missing) {
      try { await db.diffusion.create({ data: { annonceId: a.id, sourceKey: s.key, guildId: s.discord?.guildId ?? null, channelId, targetVersion: a.version } }); created++; }
      catch (e) { if (!isUnique(e)) throw e; }
    }
  }
  const lost = await db.$queryRaw<{ id: string }[]>`SELECT d."id" FROM "Diffusion" d JOIN "Annonce" a ON a."id" = d."annonceId" WHERE d."permanent" = false AND d."nextAttemptAt" > NOW() + INTERVAL '1 day' AND a."version" > d."appliedVersion" LIMIT 200`;
  if (lost.length) await db.diffusion.updateMany({ where: { id: { in: lost.map(l => l.id) } }, data: { nextAttemptAt: new Date() } });
  return { created, woken: lost.length };
}

// ───────────────────────────── Authentification par clé (testable sans Express) ─────────────────────────────
export interface SiteAuth { ctx: SourceCtx; keyId: string; prefix: string; scopes: Set<Scope>; lastUsedAt: Date | null }
/** null pour TOUT échec (format, clé inconnue, secret faux, révoquée, expirée, site inactif) : l'appelant répond 401 uniforme. */
export async function authenticateKey(header: unknown, now: Date = new Date()): Promise<SiteAuth | null> {
  const p = parseBearer(header);
  if (!p) return null;
  const k = await db.siteApiKey.findUnique({ where: { prefix: p.prefix }, include: { source: true } });
  if (!k || !verifySecret(p.secret, k.keyHash) || !keyUsable(k, now) || !k.source.actif) return null;
  const ctx = await loadSourceCtx(k.sourceKey);
  return ctx ? { ctx, keyId: k.id, prefix: k.prefix, scopes: parseScopes(k.scopes), lastUsedAt: k.lastUsedAt } : null;
}

// ───────────────────────────── Idempotence des écritures ─────────────────────────────
export interface IdemOut { status: number; body: unknown }
/** Même clé + même requête → même réponse rejouée (rien n'est ré-exécuté). Même clé + requête différente → `conflict`. Seules les réussites sont mémorisées. */
export async function runIdempotent(sourceKey: string, key: string, reqHash: string, conflict: () => IdemOut, exec: () => Promise<IdemOut>): Promise<IdemOut & { replay?: boolean }> {
  return withKeyedLock(`idem:${sourceKey}:${key}`, async () => {
    const prev = await db.apiIdempotency.findUnique({ where: { sourceKey_key: { sourceKey, key } } });
    if (prev) return prev.requestHash === reqHash ? { status: prev.status, body: JSON.parse(prev.response), replay: true } : conflict();
    const out = await exec();
    if (out.status < 300) {
      await db.apiIdempotency.create({ data: { sourceKey, key, requestHash: reqHash, status: out.status, response: JSON.stringify(out.body) } })
        .catch((e) => { if (!isUnique(e)) console.error("[SITE-NEWS] idempotence non enregistrée :", e instanceof Error ? e.message : e); });
    }
    return out;
  });
}
