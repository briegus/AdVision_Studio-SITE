// ═══════════════════════════════════════════════════════════════════════════════
// services/protectionRuntime.ts — Branche le moteur (protection.ts) sur Discord et sur la base
//   • runSpamCheck / runJoinCheck : appelés par messageCreate et guildMemberAdd
//   • alerte de raid avec boutons « Fin d'alerte » / « Expulser les suspects »
//   • protectionStatus : diagnostic RÉEL (réglages + permissions effectives du bot) pour /protection et les logs de démarrage
// ═══════════════════════════════════════════════════════════════════════════════
import { db, getCachedConfig } from "./database.js";
import { resolveNotifyChannel } from "../studio/notify.js";
import { em, isStaffMember } from "../utils/helpers.js";
import { withKeyedLock } from "../utils/keyedLock.js";

// ═════ fusionné depuis src/services/protection.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// services/protection.ts — Moteur ANTI-SPAM et ANTI-RAID (sans discord.js ni base de données : testé dans protection.test.ts)
//
// ANTI-SPAM  : débit de messages (N messages en T secondes) + messages identiques répétés, sanctions PROGRESSIVES
//              (suppression + sourdine 5 min → 30 min → 6 h). Les modérateurs (Gérer les messages) sont exemptés.
// ANTI-RAID  : N arrivées en T secondes ⇒ « mode raid » (10 min, prolongé à chaque arrivée) ; chaque nouvel arrivant est mis
//              en SOURDINE 1 h (sanction réversible — rien n'est expulsé automatiquement) et le staff est alerté avec des
//              boutons « lever les restrictions » / « expulser les suspects ».
// ═══════════════════════════════════════════════════════════════════════════════
export interface ProtectionConfig {
  automodEnabled: boolean; antiSpam: boolean; antiRaid: boolean;
  spamThreshold?: number | null; spamWindow?: number | null;
  raidThreshold?: number | null; raidWindow?: number | null;
}

export const SPAM_DEFAULTS = { threshold: 5, windowSec: 5, duplicateCount: 3, duplicateWindowSec: 30, duplicateMinLength: 4 } as const;
export const RAID_DEFAULTS = { count: 5, windowSec: 10 } as const;
export const RAID_MODE_MS = 10 * 60_000;       // durée du mode raid (prolongée à chaque arrivée)
export const RAID_TIMEOUT_MS = 60 * 60_000;    // sourdine des arrivants pendant un raid
export const STRIKE_WINDOW_MS = 30 * 60_000;   // mémoire des récidives anti-spam

type Now = () => number;

// ───────────────────────────── Anti-spam : détection ─────────────────────────────
export type SpamVerdict = { spam: false } | { spam: true; reason: "rate" | "duplicate"; detail: string };

const normalize = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

export function createSpamDetector(now: Now = Date.now) {
  const history = new Map<string, { t: number; text: string }[]>();
  return {
    /** Enregistre un message et renvoie le verdict. `threshold`/`windowSec` viennent de la configuration du serveur. */
    check(userId: string, content: string, o: { threshold: number; windowSec: number }): SpamVerdict {
      const t = now();
      const keep = Math.max(o.windowSec, SPAM_DEFAULTS.duplicateWindowSec) * 1000;
      const list = (history.get(userId) ?? []).filter((m) => t - m.t <= keep);
      const text = normalize(content);
      list.push({ t, text });
      history.set(userId, list);

      const recent = list.filter((m) => t - m.t <= o.windowSec * 1000).length;
      if (recent >= Math.max(2, o.threshold)) { history.delete(userId); return { spam: true, reason: "rate", detail: `${recent} messages en ${o.windowSec} s` }; }

      if (text.length >= SPAM_DEFAULTS.duplicateMinLength) {   // « ok », « lol »… ne sont pas du spam
        const same = list.filter((m) => m.text === text && t - m.t <= SPAM_DEFAULTS.duplicateWindowSec * 1000).length;
        if (same >= SPAM_DEFAULTS.duplicateCount) { history.delete(userId); return { spam: true, reason: "duplicate", detail: `même message ${same} fois` }; }
      }
      if (history.size > 5000) for (const [k, v] of history) if (t - (v[v.length - 1]?.t ?? 0) > keep) history.delete(k);   // anti-fuite mémoire
      return { spam: false };
    },
    reset(userId: string) { history.delete(userId); },
  };
}

/** Sanctions progressives : 5 min → 30 min → 6 h (récidives sur 30 min). */
export function escalate(strike: number): { ms: number; label: string } {
  if (strike <= 1) return { ms: 5 * 60_000, label: "5 minutes" };
  if (strike === 2) return { ms: 30 * 60_000, label: "30 minutes" };
  return { ms: 6 * 3_600_000, label: "6 heures" };
}

export function createStrikeTracker(now: Now = Date.now) {
  const strikes = new Map<string, { n: number; last: number }>();
  return {
    add(userId: string): number {
      const t = now();
      const s = strikes.get(userId);
      const n = s && t - s.last <= STRIKE_WINDOW_MS ? s.n + 1 : 1;
      strikes.set(userId, { n, last: t });
      return n;
    },
  };
}

/** Exemptions : permission « Gérer les messages » (modérateurs, administrateurs) ou rôle exempté dans la configuration. */
export function isExemptMember(
  member: { permissions: { has(p: any): boolean }; roles: { cache: { has(id: string): boolean } } } | null | undefined,
  exemptRoleIds: string[],
): boolean {
  if (!member) return false;
  if (member.permissions.has("ManageMessages")) return true;
  return exemptRoleIds.some((r) => member.roles.cache.has(r));
}

// ───────────────────────────── Anti-spam : application ─────────────────────────────
export interface MsgLike {
  author: { id: string; username: string };
  content: string;
  member: { moderatable?: boolean; timeout(ms: number, reason?: string): Promise<unknown> } | null;
  delete(): Promise<unknown>;
  channel: { send(o: { content: string }): Promise<{ delete(): Promise<unknown> } | null> };
}

export interface SpamDeps {
  detector: ReturnType<typeof createSpamDetector>;
  strikes: ReturnType<typeof createStrikeTracker>;
  /** Journalise la sanction (infraction en base + salon de logs). Ne doit jamais lever d'erreur bloquante. */
  record(e: { userId: string; reason: string; detail: string; strike: number; sanction: string; timedOut: boolean; deleted: boolean }): Promise<void>;
  schedule?(fn: () => void, ms: number): void;
}

const defaultSchedule = (fn: () => void, ms: number): void => { const t = setTimeout(fn, ms); (t as unknown as { unref?: () => void }).unref?.(); };

/** Retourne true si le message a été traité comme du spam (supprimé et/ou sanctionné). Ne lève jamais d'exception. */
export async function handleSpam(msg: MsgLike, cfg: ProtectionConfig, d: SpamDeps): Promise<boolean> {
  const verdict = d.detector.check(msg.author.id, msg.content, {
    threshold: cfg.spamThreshold ?? SPAM_DEFAULTS.threshold,
    windowSec: cfg.spamWindow ?? SPAM_DEFAULTS.windowSec,
  });
  if (!verdict.spam) return false;

  const strike = d.strikes.add(msg.author.id);
  const sanction = escalate(strike);

  let deleted = false;
  try { await msg.delete(); deleted = true; } catch { /* permission « Gérer les messages » manquante ou message déjà supprimé */ }

  let timedOut = false;
  try {
    if (!msg.member || msg.member.moderatable === false) throw new Error("non modérable");   // rôle du bot trop bas / propriétaire
    await msg.member.timeout(sanction.ms, `Anti-spam : ${verdict.detail}`);
    timedOut = true;
  } catch { /* « Mettre les membres en sourdine » manquante ou hiérarchie des rôles */ }

  try {
    const notice = await msg.channel.send({ content: `<@${msg.author.id}> ⚠️ **Anti-spam** : ${verdict.reason === "duplicate" ? "message répété" : "trop de messages trop vite"}.${timedOut ? ` Sourdine de ${sanction.label}.` : ""}` });
    if (notice) (d.schedule ?? defaultSchedule)(() => { notice.delete().catch(() => {}); }, 8_000);
  } catch { /* salon inaccessible */ }

  await d.record({ userId: msg.author.id, reason: verdict.reason, detail: verdict.detail, strike, sanction: sanction.label, timedOut, deleted }).catch(() => {});
  return true;
}

// ───────────────────────────── Anti-raid : détection ─────────────────────────────
export interface RaidVerdict { active: boolean; newlyTriggered: boolean; suspects: string[] }

export function createRaidDetector(now: Now = Date.now) {
  const joins = new Map<string, { id: string; t: number }[]>();
  const state = new Map<string, { until: number; suspects: Set<string> }>();
  return {
    registerJoin(guildId: string, userId: string, o: { count: number; windowSec: number; modeMs?: number }): RaidVerdict {
      const t = now();
      const modeMs = o.modeMs ?? RAID_MODE_MS;
      const list = (joins.get(guildId) ?? []).filter((j) => t - j.t <= o.windowSec * 1000);
      list.push({ id: userId, t });
      joins.set(guildId, list);

      const st = state.get(guildId);
      if (st && st.until > t) { st.until = t + modeMs; st.suspects.add(userId); return { active: true, newlyTriggered: false, suspects: [userId] }; }
      if (st) state.delete(guildId);   // mode raid expiré

      const unique = new Set(list.map((j) => j.id));
      if (unique.size >= Math.max(2, o.count)) {
        state.set(guildId, { until: t + modeMs, suspects: new Set(unique) });
        return { active: true, newlyTriggered: true, suspects: [...unique] };
      }
      return { active: false, newlyTriggered: false, suspects: [] };
    },
    isActive(guildId: string): boolean { const s = state.get(guildId); return !!s && s.until > now(); },
    suspects(guildId: string): string[] { return [...(state.get(guildId)?.suspects ?? [])]; },
    remainingMs(guildId: string): number { const s = state.get(guildId); return s ? Math.max(0, s.until - now()) : 0; },
    /** Termine le mode raid et renvoie les comptes concernés. */
    end(guildId: string): string[] { const s = state.get(guildId); state.delete(guildId); joins.delete(guildId); return [...(s?.suspects ?? [])]; },
  };
}

// ───────────────────────────── Anti-raid : application ─────────────────────────────
export interface JoinMember {
  id: string;
  guild: { id: string };
  timeout(ms: number | null, reason?: string): Promise<unknown>;
}

export interface RaidDeps {
  detector: ReturnType<typeof createRaidDetector>;
  /** Mémorise les derniers arrivants pour pouvoir agir sur ceux de la rafale initiale. */
  recent: Map<string, JoinMember>;
  alert(e: { guildId: string; count: number; timedOut: number; failed: number; suspects: string[] }): Promise<void>;
  record?(e: { userId: string; ok: boolean }): Promise<void>;
}

/** À appeler à chaque arrivée. Renvoie true si le membre fait partie d'un raid (sanctionné par sourdine). Ne lève jamais d'exception. */
export async function handleJoin(member: JoinMember, cfg: ProtectionConfig, d: RaidDeps): Promise<boolean> {
  if (!cfg.antiRaid) return false;

  d.recent.set(member.id, member);
  if (d.recent.size > 200) { const first = d.recent.keys().next().value; if (first) d.recent.delete(first); }

  const v = d.detector.registerJoin(member.guild.id, member.id, {
    count: cfg.raidThreshold ?? RAID_DEFAULTS.count,
    windowSec: cfg.raidWindow ?? RAID_DEFAULTS.windowSec,
  });
  if (!v.active) return false;

  let timedOut = 0, failed = 0;
  for (const id of v.suspects) {
    const m = d.recent.get(id);
    if (!m) { failed++; continue; }
    try { await m.timeout(RAID_TIMEOUT_MS, "Anti-raid : arrivée massive détectée"); timedOut++; await d.record?.({ userId: id, ok: true }); }
    catch { failed++; await d.record?.({ userId: id, ok: false }).catch(() => {}); }
  }
  if (v.newlyTriggered) await d.alert({ guildId: member.guild.id, count: v.suspects.length, timedOut, failed, suspects: v.suspects }).catch(() => {});
  return true;
}
// ═════ fin de la fusion ═════

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, PermissionFlagsBits,
  type ButtonInteraction, type Client, type Guild, type GuildMember, type Message, type TextChannel,
} from "discord.js";






const spam = createSpamDetector();
const strikes = createStrikeTracker();
const raid = createRaidDetector();
const recentJoins = new Map<string, JoinMember>();

type Cfg = NonNullable<Awaited<ReturnType<typeof getCachedConfig>>>;
const asProtection = (c: Cfg): ProtectionConfig => c as unknown as ProtectionConfig;

/** Salon où le staff voit les alertes : logs de modération → logs → salon de notifications. */
async function alertChannel(client: Client, cfg: Cfg): Promise<TextChannel | null> {
  for (const id of [cfg.modLogChannel, cfg.logChannel]) {
    if (!id) continue;
    const ch = await client.channels.fetch(id).catch(() => null);
    if (ch?.isTextBased() && !ch.isDMBased() && "send" in ch) return ch as TextChannel;
  }
  return (await resolveNotifyChannel(client).catch(() => ({ channel: null }))).channel;
}

async function nextCaseId(): Promise<number> {
  const last = await db.infraction.findFirst({ orderBy: { caseId: "desc" }, select: { caseId: true } });
  return (last?.caseId ?? 0) + 1;
}

// ───────────────────────────── Messages ─────────────────────────────
export async function runSpamCheck(msg: Message, cfg: Cfg): Promise<boolean> {
  return handleSpam(msg as unknown as MsgLike, asProtection(cfg), {
    detector: spam,
    strikes,
    async record(e) {
      const durationSec = e.timedOut ? ({ "5 minutes": 300, "30 minutes": 1800, "6 heures": 21600 } as Record<string, number>)[e.sanction] : undefined;
      await withKeyedLock("caseId", async () => db.infraction.create({ data: {
        caseId: await nextCaseId(), userId: e.userId, moderatorId: msg.client.user?.id ?? "automod",
        type: e.timedOut ? "timeout" : "warn", reason: `Anti-spam : ${e.detail}`,
        duration: durationSec, expiresAt: durationSec ? new Date(Date.now() + durationSec * 1000) : undefined,
      } })).catch((err) => console.error("[PROTECTION] infraction non enregistrée :", err instanceof Error ? err.message : err));

      const ch = await alertChannel(msg.client, cfg);
      await ch?.send({ allowedMentions: { parse: [] }, embeds: [{
        title: "🛡️ Anti-spam", color: e.timedOut ? 0xE67E22 : 0xE74C3C, timestamp: new Date().toISOString(),
        description: `<@${e.userId}> — ${e.detail}`,
        fields: [
          { name: "Récidive n°", value: String(e.strike), inline: true },
          { name: "Sanction", value: e.timedOut ? `Sourdine ${e.sanction}` : "⚠️ aucune (voir ci-dessous)", inline: true },
          { name: "Message supprimé", value: e.deleted ? "oui" : "⚠️ non", inline: true },
          ...(!e.timedOut || !e.deleted ? [{ name: "⚠️ Permissions", value: "Le bot n'a pas pu agir. Vérifiez **Gérer les messages** et **Mettre les membres en sourdine**, et placez le rôle du bot **au-dessus** de celui du membre. Voir `/protection statut`." }] : []),
        ],
      }] }).catch(() => {});
    },
  });
}

// ───────────────────────────── Arrivées (anti-raid) ─────────────────────────────
function raidRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("raid:end").setLabel("Fin d'alerte — lever les sourdines").setEmoji("✅").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("raid:kick").setLabel("Expulser les suspects").setEmoji("👢").setStyle(ButtonStyle.Danger),
  );
}

/** Retourne true si le membre fait partie d'un raid (alors il a été mis en sourdine : pas d'accueil ni de rôle automatique). */
export async function runJoinCheck(member: GuildMember, cfg: Cfg): Promise<boolean> {
  return handleJoin(member as unknown as JoinMember, asProtection(cfg), {
    detector: raid,
    recent: recentJoins,
    async alert(e) {
      const ch = await alertChannel(member.client, cfg);
      const window = cfg.raidWindow ?? RAID_DEFAULTS.windowSec;
      await ch?.send({
        allowedMentions: { parse: [] }, components: [raidRow()],
        embeds: [{
          title: "🚨 RAID PROBABLE DÉTECTÉ", color: 0xE74C3C, timestamp: new Date().toISOString(),
          description: `**${e.count} comptes** ont rejoint le serveur en moins de **${window} s**. Le **mode raid** est actif pour ${RAID_MODE_MS / 60_000} min (prolongé à chaque nouvelle arrivée) : chaque nouvel arrivant est mis en **sourdine 1 h** (réversible).`,
          fields: [
            { name: "Mis en sourdine", value: String(e.timedOut), inline: true },
            { name: "Échecs", value: String(e.failed), inline: true },
            { name: "Comptes", value: e.suspects.slice(0, 15).map((id) => `<@${id}>`).join(" ") + (e.suspects.length > 15 ? ` … (+${e.suspects.length - 15})` : "") },
            ...(e.failed > 0 ? [{ name: "⚠️ Permissions", value: "Le bot n'a pas pu mettre certains comptes en sourdine : donnez-lui **Mettre les membres en sourdine** et placez son rôle **au-dessus** des membres. Voir `/protection statut`." }] : []),
            { name: "Que faire ?", value: "• **Fausse alerte** (événement, lancement…) → *Fin d'alerte*.\n• **Vrai raid** → *Expulser les suspects*." },
          ],
        }],
      }).catch((err) => console.error("[PROTECTION] alerte raid non envoyée :", err instanceof Error ? err.message : err));
    },
  }).catch((err) => { console.error("[PROTECTION] anti-raid :", err instanceof Error ? err.message : err); return false; });
}

/** Termine le mode raid et (option) lève les sourdines des suspects. */
export async function endRaidMode(guild: Guild, liftTimeouts: boolean): Promise<{ lifted: number; total: number }> {
  const ids = raid.end(guild.id);
  let lifted = 0;
  if (liftTimeouts) {
    for (const id of ids) {
      const m = await guild.members.fetch(id).catch(() => null);
      if (m && await m.timeout(null, "Fin d'alerte raid").then(() => true).catch(() => false)) lifted++;
    }
  }
  return { lifted, total: ids.length };
}

export async function handleRaidButton(i: ButtonInteraction): Promise<boolean> {
  const [prefix, action] = i.customId.split(":");
  if (prefix !== "raid" || (action !== "end" && action !== "kick") || !i.guild) return false;

  if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
    await i.reply({ embeds: [em.err("Réservé à l'équipe.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  // Permission Discord réelle selon l'action : être « staff » ne suffit pas à expulser des membres
  const need = action === "kick" ? PermissionFlagsBits.KickMembers : PermissionFlagsBits.ModerateMembers;
  if (!i.memberPermissions?.has(need) && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await i.reply({ embeds: [em.err(action === "kick" ? "Il vous faut la permission **Expulser des membres**." : "Il vous faut la permission **Mettre les membres en sourdine**.")], flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.deferUpdate();
  let text: string;
  if (action === "end") {
    const r = await endRaidMode(i.guild, true);
    text = `✅ Alerte levée par ${i.user.tag} — ${r.lifted}/${r.total} sourdine(s) retirée(s).`;
  } else {
    const ids = raid.suspects(i.guild.id);
    let kicked = 0;
    for (const id of ids) {
      const m = await i.guild.members.fetch(id).catch(() => null);
      if (m && await m.kick(`Anti-raid (décision de ${i.user.tag})`).then(() => true).catch(() => false)) kicked++;
    }
    raid.end(i.guild.id);
    text = `👢 ${kicked}/${ids.length} suspect(s) expulsé(s) par ${i.user.tag}. Mode raid terminé.`;
  }
  const base = i.message.embeds[0];
  const embed = base ? EmbedBuilder.from(base) : new EmbedBuilder();
  await i.message.edit({ embeds: [embed.addFields({ name: "Décision", value: text })], components: [] }).catch(() => {});
  return true;
}

// ───────────────────────────── Diagnostic ─────────────────────────────
export interface ProtectionStatus {
  flags: { automod: boolean; antiSpam: boolean; antiRaid: boolean };
  spam: { threshold: number; windowSec: number };
  raid: { count: number; windowSec: number; active: boolean; remainingMin: number; suspects: number };
  perms: { manageMessages: boolean; moderateMembers: boolean; kickMembers: boolean; viewChannels: boolean };
  alertChannel: string | null;
}

export async function protectionStatus(client: Client, guild: Guild): Promise<ProtectionStatus> {
  const cfg = await getCachedConfig();
  const me = guild.members.me;
  const has = (p: bigint) => !!me?.permissions.has(p);
  const ch = cfg ? await alertChannel(client, cfg) : null;
  return {
    flags: { automod: !!cfg?.automodEnabled, antiSpam: !!cfg?.antiSpam, antiRaid: !!cfg?.antiRaid },
    spam: { threshold: cfg?.spamThreshold ?? SPAM_DEFAULTS.threshold, windowSec: cfg?.spamWindow ?? SPAM_DEFAULTS.windowSec },
    raid: { count: cfg?.raidThreshold ?? RAID_DEFAULTS.count, windowSec: cfg?.raidWindow ?? RAID_DEFAULTS.windowSec, active: raid.isActive(guild.id), remainingMin: Math.ceil(raid.remainingMs(guild.id) / 60_000), suspects: raid.suspects(guild.id).length },
    perms: { manageMessages: has(PermissionFlagsBits.ManageMessages), moderateMembers: has(PermissionFlagsBits.ModerateMembers), kickMembers: has(PermissionFlagsBits.KickMembers), viewChannels: has(PermissionFlagsBits.ViewChannel) },
    alertChannel: ch ? `#${ch.name}` : null,
  };
}

/** Ligne de log au démarrage : l'état réel de la protection est visible dans Render dès le premier coup d'œil. */
export async function logProtectionStatus(client: Client): Promise<void> {
  const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
  if (!guild) return;
  const s = await protectionStatus(client, guild);
  const f = (b: boolean) => (b ? "ON" : "OFF");
  console.log(`[PROTECTION] automod=${f(s.flags.automod)} anti-spam=${f(s.flags.antiSpam)} (${s.spam.threshold} msg/${s.spam.windowSec}s) anti-raid=${f(s.flags.antiRaid)} (${s.raid.count} arrivées/${s.raid.windowSec}s) · alertes → ${s.alertChannel ?? "AUCUN SALON"}`);
  const missing = [!s.perms.manageMessages && "Gérer les messages", !s.perms.moderateMembers && "Mettre les membres en sourdine", !s.perms.kickMembers && "Expulser des membres"].filter(Boolean);
  if (missing.length) console.warn(`[PROTECTION] ⚠️ Permissions manquantes au bot : ${missing.join(", ")} — l'anti-spam/anti-raid ne pourra PAS sanctionner. (/protection statut)`);
  if (!s.flags.automod || !s.flags.antiSpam || !s.flags.antiRaid) console.warn("[PROTECTION] ⚠️ Protection partiellement désactivée. Activez-la avec /protection activer.");
  if (!s.alertChannel) console.warn("[PROTECTION] ⚠️ Aucun salon d'alertes (logs de modération / logs / notifications) : le staff ne verra pas les alertes.");
}
