// ═══════════════════════════════════════════════════════════════════════════════
// BotClient.ts — V3
//
// AMÉLIORATIONS :
//  • Intents réduits au strict nécessaire (DirectMessageReactions supprimé)
//  • makeCache plus agressif : GuildBanManager=0, VoiceStateManager=0
//  • Sweepers renforcés : messages + threads + users
//  • loadCommands / loadEvents : parallèle avec logs d'erreurs détaillés
//  • Nouveau healthCheck() : latence WS + DB ping exposé
//  • Shutdown propre avec timeout de sécurité 5s
// ═══════════════════════════════════════════════════════════════════════════════
import { db } from "../services/database.js";

// ═════ fusionné depuis src/types.ts (limite de 100 fichiers GitHub) ═════
// ═══════════════════════════════════════════════════════════════════════════════
// types.ts — V3
//
// AJOUTS :
//  • Command : cooldown typé, rateLimit, guildOnly
//  • ButtonHandler : type pour les handlers de boutons modulaires
//  • ModalHandler : type pour les handlers de modals modulaires
//  • StaffCheckResult : retour structuré de vérification staff
// ═══════════════════════════════════════════════════════════════════════════════
import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  AutocompleteInteraction,
  PermissionResolvable,
  ButtonInteraction,
  ModalSubmitInteraction,
  AnySelectMenuInteraction,
} from "discord.js";


// ── Commande slash ────────────────────────────────────────────────────────────
export interface Command {
  data:
    | SlashCommandBuilder
    | SlashCommandSubcommandsOnlyBuilder
    | Omit<SlashCommandBuilder, "addSubcommand" | "addSubcommandGroup">;

  /** Cooldown en secondes (défaut : 3s) */
  cooldown?: number;

  /** Rate-limit boutons (ms entre deux clics) */
  rateLimit?: number;

  /** Permissions Discord requises */
  userPerms?: PermissionResolvable[];

  execute(i: ChatInputCommandInteraction, c: BotClient): Promise<void>;
  autocomplete?(i: AutocompleteInteraction, c: BotClient): Promise<void>;
}

// ── Handlers modulaires ───────────────────────────────────────────────────────
export type ButtonHandler = (i: ButtonInteraction, c: BotClient) => Promise<boolean>;
export type ModalHandler  = (i: ModalSubmitInteraction, c: BotClient) => Promise<boolean>;
export type SelectHandler = (i: AnySelectMenuInteraction, c: BotClient) => Promise<boolean>;

// ── Formulaires tickets ───────────────────────────────────────────────────────
export interface FormField {
  id:          string;
  label:       string;
  placeholder?: string;
  style:       1 | 2;
  required:    boolean;
  minLength?:  number;
  maxLength?:  number;
}

// ── Résultat vérification staff ───────────────────────────────────────────────
export interface StaffCheckResult {
  ok:     boolean;
  reason?: "no_member" | "no_role" | "panel_role" | "global_role" | "admin";
}
// ═════ fin de la fusion ═════

import {
  Client,
  Collection,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  Options,
  ActivityType,
  type User,
} from "discord.js";
import { readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath, pathToFileURL } from "url";



const __dir = dirname(fileURLToPath(import.meta.url));

export class BotClient extends Client {
  public commands = new Collection<string, Command>();
  public commandCategories = new Collection<string, string>();

  /** Timestamp du dernier ready — utile pour uptime */
  public botReadyAt: Date | null = null;

  constructor() {
    super({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildModeration,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
      ],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
      allowedMentions: { parse: ["users", "roles"], repliedUser: true },

      // ── Cache minimal — réduit drastiquement la RAM ──────────────────────
      makeCache: Options.cacheWithLimits({
        MessageManager:             50,   // On n'a pas besoin de l'historique
        PresenceManager:             0,   // Jamais utilisé
        GuildStickerManager:         0,
        GuildScheduledEventManager:  0,
        StageInstanceManager:        0,
        GuildBanManager:             0,   // V3: ajout — jamais lu depuis le cache
        VoiceStateManager:           0,   // V3: ajout — bot sans vocal
        ThreadManager:              25,   // V3: augmenté pour les posts forum
        ReactionManager:            10,
        UserManager:               200,   // V3: augmenté (DMs restock/rupture)
      }),

      // ── Sweepers — libération mémoire automatique ─────────────────────────
      sweepers: {
        messages: { interval: 300,   lifetime: 600   }, // purge messages > 10min
        threads:  { interval: 3_600, lifetime: 14_400 }, // purge threads > 4h
        users: {
          interval: 3_600,
          filter:   () => (u: User) => !u.bot,
        },
      },
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // START
  // ═══════════════════════════════════════════════════════════════════════════
  async start(): Promise<void> {
    const TOKEN     = process.env["DISCORD_TOKEN"];
    const CLIENT_ID = process.env["DISCORD_CLIENT_ID"];
    const GUILD_ID  = process.env["DISCORD_GUILD_ID"];

    if (!TOKEN)     throw new Error("DISCORD_TOKEN manquant dans .env");
    if (!CLIENT_ID) throw new Error("DISCORD_CLIENT_ID manquant dans .env");
    if (!GUILD_ID)  throw new Error("DISCORD_GUILD_ID manquant dans .env");

    console.log("🎬 Démarrage d'AdVision Studio Assistant…");

    // Chargement parallèle commandes + events
    const [cmdCount, evtCount] = await Promise.all([
      this.loadCommands(),
      this.loadEvents(),
    ]);
    console.log(`✅ ${cmdCount} commandes | ${evtCount} events chargés`);

    console.log("[BOOT] Connexion Discord…");
    try {
      await this.login(TOKEN);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/disallowed intents/i.test(msg)) {
        console.error("[BOOT] ❌ Intents privilégiés non activés. Discord Developer Portal → Bot → active « Server Members Intent » ET « Message Content Intent », puis redémarre.");
      } else if (/invalid token|TokenInvalid/i.test(msg)) {
        console.error("[BOOT] ❌ DISCORD_TOKEN invalide. Developer Portal → Bot → Reset Token, puis colle le nouveau token dans Render.");
      } else {
        console.error("[BOOT] ❌ Connexion Discord impossible :", msg);
      }
      throw e;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CHARGEMENT COMMANDES
  // ═══════════════════════════════════════════════════════════════════════════
  async loadCommands(): Promise<number> {
    const files   = this.getFiles(join(__dir, "../commands"));
    const results = await Promise.allSettled(
      files.map(f => import(pathToFileURL(f).href) as Promise<Record<string, unknown>>)
    );

    let n = 0;
    for (let idx = 0; idx < results.length; idx++) {
      const r = results[idx]!;
      if (r.status === "fulfilled") {
        // un fichier peut exporter plusieurs commandes (exports nommés) ; l'export par défaut compte une seule fois
        for (const cmd of new Set(Object.values(r.value)) as Set<Command>) {
          if (cmd && typeof cmd === "object" && (cmd as Command).data && typeof (cmd as Command).execute === "function") {
            this.commands.set(cmd.data.name, cmd);
            const parts    = files[idx]!.split(/[\\/]/);
            const category = parts.at(-2) ?? "autre";
            this.commandCategories.set(cmd.data.name, category);
            n++;
          }
        }
      } else {
        console.error("[CMD LOAD]", r.reason);
      }
    }
    return n;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CHARGEMENT EVENTS
  // ═══════════════════════════════════════════════════════════════════════════
  async loadEvents(): Promise<number> {
    const dir = join(__dir, "../events");
    let n = 0;
    for (const file of this.getFiles(dir)) {
      try {
        const mod = await import(pathToFileURL(file).href) as Record<string, unknown>;
        // un fichier peut exporter plusieurs événements (exports nommés) ; l'export par défaut compte une seule fois
        for (const ev of new Set(Object.values(mod))) {
          const e = ev as { name?: unknown; once?: boolean; execute?: (...a: unknown[]) => unknown } | null;
          if (!e || typeof e !== "object" || typeof e.name !== "string" || typeof e.execute !== "function") continue;
          const { name, once, execute } = e as { name: string; once?: boolean; execute: (...a: unknown[]) => unknown };
          const handler = (...a: unknown[]) =>
            Promise.resolve(execute(...a, this)).catch((err: unknown) =>
              console.error(`[EVENT:${name}]`, err)
            );
          once ? this.once(name, handler) : this.on(name, handler);
          n++;
        }
      } catch (e) {
        console.error("[EVT LOAD]", file, e);
      }
    }
    return n;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // DEPLOY COMMANDS
  // ═══════════════════════════════════════════════════════════════════════════
  async deployCommands(): Promise<void> {
    const TOKEN     = process.env["DISCORD_TOKEN"]!;
    const CLIENT_ID = process.env["DISCORD_CLIENT_ID"]!;
    const GUILD_ID  = process.env["DISCORD_GUILD_ID"]!;

    const rest = new REST({ version: "10" }).setToken(TOKEN);
    const data = [...this.commands.values()].map(c => c.data.toJSON());

    try {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: data });
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === 50001) {
        throw new Error(`Missing Access (50001) : Discord refuse l'enregistrement des commandes sur le serveur ${GUILD_ID} avec l'application ${CLIENT_ID}. Causes : DISCORD_GUILD_ID n'est pas le nouveau serveur ; le bot n'est pas dans ce serveur ; ou il a été invité SANS le scope « applications.commands » (réinvitez-le avec « bot » + « applications.commands »). Serveurs actuels du bot : ${[...this.guilds.cache.values()].map(g => `${g.name} (${g.id})`).join(", ") || "aucun"}.`);
      }
      throw e;
    }
    console.log(`✅ ${data.length} slash commands déployées`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRÉSENCE
  // ═══════════════════════════════════════════════════════════════════════════
  setStatus(): void {
    const guild = (this.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? this.guilds.cache.first());
    this.user?.setPresence({
      activities: [{
        name:  `🎬 Montage · Discord | ${guild?.memberCount ?? 0} membres`,
        type:  ActivityType.Watching,
      }],
      status: "online",
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // HEALTH CHECK — latence WS + ping DB
  // ═══════════════════════════════════════════════════════════════════════════
  async healthCheck(): Promise<{ ws: number; db: number; dbOk: boolean; uptime: number }> {
    const ws    = this.ws.ping;
    const dbStart = Date.now();
    let dbOk = true;
    await db.$queryRaw`SELECT 1`.catch(() => { dbOk = false; });   // avant : l'erreur était avalée et la DB semblait toujours « OK »
    const dbPing = Date.now() - dbStart;
    const uptime = this.botReadyAt ? Date.now() - this.botReadyAt.getTime() : 0;
    return { ws, db: dbPing, dbOk, uptime };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SHUTDOWN PROPRE — timeout 5s de sécurité
  // ═══════════════════════════════════════════════════════════════════════════
  async shutdown(): Promise<void> {
    console.log("🔴 Arrêt propre…");

    // Timeout de sécurité si la DB met trop de temps
    const safeDisconnect = Promise.race([
      db.$disconnect(),
      new Promise<void>(resolve => setTimeout(resolve, 5_000)),
    ]);

    await safeDisconnect;
    this.destroy();
    process.exit(0);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SCANNER DE FICHIERS
  // ═══════════════════════════════════════════════════════════════════════════
  private getFiles(dir: string): string[] {
    const out: string[] = [];
    try {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) {
          out.push(...this.getFiles(p));
        } else if (
          (f.endsWith(".js") || (f.endsWith(".ts") && !f.endsWith(".d.ts")))
          && !f.startsWith("_") // ignorer les fichiers _helpers, _types, etc.
        ) {
          out.push(p);
        }
      }
    } catch { /* dir n'existe pas */ }
    return out;
  }
}
