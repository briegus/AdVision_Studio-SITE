// ═══════════════════════════════════════════════════════════════════════════════
// setupPanel.ts — V3.1
// Refonte du /setup : plus compact, bugs corrigés, toutes fonctionnalités
// ═══════════════════════════════════════════════════════════════════════════════

import {
  MessageFlags,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Interaction,
  type StringSelectMenuInteraction,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  type ChannelSelectMenuInteraction,
} from "discord.js";
import { db, invalidateConfigCache, invalidatePanelsCache } from "../services/database.js";
import { COLORS, safeJsonParse as parseJson, dur } from "./helpers.js";
import type { BotClient } from "../client/BotClient.js";
import { mailerConfigured } from "../services/mailer.js";
import { getSettings, saveSettings } from "../studio/settings.js";
import { PANEL_KEYS, PANEL_LABELS, publishPanel, type PanelKey } from "../studio/panels/build.js";
import { setupChannelsLayout, setupHomeLayout, setupPanelsLayout, v2, type SetupChannelField, type SetupState } from "../studio/panelKit.js";

// ── Helpers UI ────────────────────────────────────────────────────────────────

function toggle(field: string, current: boolean | undefined, label: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`setup_toggle:${field}`)
    .setLabel(`${label}: ${current ? "ON ✅" : "OFF ❌"}`)
    .setStyle(current ? ButtonStyle.Success : ButtonStyle.Secondary);
}

/** Salon texte uniquement */
function chRow(customId: string, placeholder: string): ActionRowBuilder<ChannelSelectMenuBuilder> {
  return new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setMinValues(0).setMaxValues(1),
  );
}

/** Salon texte OU forum (pour les sélecteurs de forum commandes / absences) */
function chRowAny(customId: string, placeholder: string): ActionRowBuilder<ChannelSelectMenuBuilder> {
  return new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildAnnouncement)
      .setMinValues(0).setMaxValues(1),
  );
}

function roleRow(customId: string, placeholder: string, max = 10): ActionRowBuilder<RoleSelectMenuBuilder> {
  return new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
    new RoleSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMinValues(0).setMaxValues(max),
  );
}

function backBtn(target = ""): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(target ? `setup_btn:back:${target}` : "setup_btn:back")
    .setLabel(target ? "← Retour" : "← Menu principal")
    .setStyle(ButtonStyle.Secondary)
    .setEmoji("🔙");
}

function modalBtn(key: string, label: string, style = ButtonStyle.Primary, emoji?: string): ButtonBuilder {
  const b = new ButtonBuilder().setCustomId(`setup_modal:${key}`).setLabel(label).setStyle(style);
  if (emoji) b.setEmoji(emoji);
  return b;
}

function mrow(
  id: string, label: string, style: TextInputStyle,
  value: string, required: boolean, placeholder?: string, max?: number,
): ActionRowBuilder<TextInputBuilder> {
  const maxLen = max ?? (style === TextInputStyle.Short ? 200 : 4000);
  const t = new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label.slice(0, 45))
    .setStyle(style)
    .setValue(value.slice(0, maxLen))
    .setRequired(required)
    .setMaxLength(maxLen);
  if (placeholder) t.setPlaceholder(placeholder.slice(0, 100));
  return new ActionRowBuilder<TextInputBuilder>().addComponents(t);
}

function fmtRoles(json: string): string {
  const ids: string[] = parseJson(json, []);
  return ids.length > 0 ? ids.map(id => `<@&${id}>`).join(", ") : "`Aucun`";
}

function fmtCh(id: string | null | undefined): string {
  return id ? `<#${id}>` : "`Non défini`";
}

function guessModule(field: string): string {
  const map: Record<string, string> = {
    welcomeEnabled: "welcome", leaveEnabled: "welcome", welcomeChannel: "welcome",
    leaveChannel: "welcome", welcomeMessage: "welcome", leaveMessage: "welcome", welcomeRoles: "welcome",
    logChannel: "logs", modLogChannel: "logs", messageLogChannel: "logs", memberLogChannel: "logs",
    automodEnabled: "moderation", antiSpam: "moderation", antiLinks: "moderation",
    antiCaps: "moderation", antiMentions: "moderation", antiRaid: "moderation",
    modRoles: "general", adminRoles: "general",
    starboardEnabled: "starboard", starboardChannel: "starboard",
    suggestionChannel: "general", countingChannel: "general", prefix: "general", language: "general",
    ticketCategory: "tickets", ticketLogChannel: "sitevya",
    ticketSupportRoles: "sitevya",
  };
  return map[field] ?? "general";
}

// ═══════════════════════════════════════════════════════════════════════════════
// MENU PRINCIPAL
// ═══════════════════════════════════════════════════════════════════════════════
export async function buildMainMenu(client?: BotClient): Promise<{
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<any>[];
}> {
  const cfg = await db.config.findFirst();
  const [panelCount, rrCount, openTickets, totalTickets, memberCount] = await Promise.all([
    db.ticketPanel.count(),
    db.reactionRole.count(),
    db.ticket.count({ where: { status: { in: ["open", "claimed", "in_progress"] } } }),
    db.ticket.count(),
    Promise.resolve((client?.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client?.guilds.cache.first())?.memberCount ?? 0),
  ]);

  const modules = [
    { key: "sitevya",   icon: "🎬", label: "AdVision Studio",   done: !!(cfg?.ticketSupportRoles && cfg.ticketSupportRoles !== "[]") },
    { key: "welcome",    icon: "👋", label: "Bienvenue & Départ",    done: !!(cfg?.welcomeEnabled || cfg?.leaveEnabled) },
    { key: "logs",       icon: "📋", label: "Logs",                   done: !!(cfg?.logChannel || cfg?.modLogChannel) },
    { key: "moderation", icon: "🛡️", label: "Modération & Automod",  done: !!(cfg?.automodEnabled) },
    { key: "tickets",    icon: "🎫", label: "Tickets",                done: panelCount > 0 },
    { key: "roles",      icon: "🎭", label: "Rôles Réactions",        done: rrCount > 0 },
    { key: "starboard",  icon: "⭐", label: "Starboard",              done: !!(cfg?.starboardEnabled) },
    { key: "general",    icon: "⚙️", label: "Général",               done: !!cfg },
    { key: "bot",        icon: "🤖", label: "Santé & Stats",          done: true },
  ];

  const done   = modules.filter(m => m.done).length;
  const pct    = Math.round((done / modules.length) * 100);
  const filled = Math.round(pct / 10);
  const bar    = "█".repeat(filled) + "░".repeat(10 - filled);

  const embed = new EmbedBuilder()
    .setColor(COLORS.green)
    .setTitle("🎬  AdVision Studio — Configuration")
    .setDescription(
      `\`${bar}\` **${pct}%** — ${done}/${modules.length} modules\n\n` +
      modules.map(m => `${m.done ? "✅" : "⬜"}  ${m.icon} **${m.label}**`).join("\n")
    )
    .addFields(
      { name: "🎫 Tickets ouverts", value: `**${openTickets}** / ${totalTickets}`, inline: true },
      { name: "👥 Membres",         value: `**${memberCount}**`,                   inline: true },
      { name: "🌐 Astuce",          value: "La plupart de ces réglages (salons, textes, seuils) se configurent aussi — souvent plus vite — depuis le **panel Admin du site** (onglet Réglages). Les rôles restent plus pratiques à faire ici, avec le sélecteur Discord natif.", inline: false },
    )
    .setFooter({ text: "🎬 AdVision Studio • /setup V3 — Sélectionnez un module ↓" })
    .setTimestamp();

  const select = new StringSelectMenuBuilder()
    .setCustomId("setup_nav:main")
    .setPlaceholder("📋  Choisissez un module…")
    .addOptions(modules.map(m => ({
      label:       m.label,
      value:       m.key,
      emoji:       m.icon,
      description: m.done ? "✅ Configuré" : "⬜ À configurer",
    })));

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("setup_btn:close").setLabel("Fermer").setStyle(ButtonStyle.Secondary).setEmoji("✖️"),
      ),
    ],
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROUTER
// ═══════════════════════════════════════════════════════════════════════════════
export async function handleSetup(interaction: Interaction, client?: BotClient): Promise<void> {
  if (!("memberPermissions" in interaction)) return;
  if (!interaction.memberPermissions?.has("Administrator")) {
    if ("reply" in interaction) {
      await (interaction as RepliableInteraction).reply({
        embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription("❌  Administrateur requis.")],
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
    return;
  }

  // Navigation select principal
  if (interaction.isStringSelectMenu() && interaction.customId === "setup_nav:main") {
    await interaction.update(await buildModulePanel(interaction.values[0]!, client));
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId.startsWith("setup_nav:")) {
    const [, mod] = interaction.customId.split(":");
    await handleSubNav(interaction as StringSelectMenuInteraction, mod!, interaction.values[0]!);
    return;
  }

  // Retour menu
  if (interaction.isButton() && interaction.customId === "setup_btn:back") {
    await interaction.update(await buildMainMenu(client));
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith("setup_btn:back:")) {
    const mod = interaction.customId.replace("setup_btn:back:", "");
    await interaction.update(await buildModulePanel(mod, client));
    return;
  }

  // Fermer
  if (interaction.isButton() && interaction.customId === "setup_btn:close") {
    await (interaction as ButtonInteraction).message.delete().catch(() => {});
    return;
  }

  // Toggle ON/OFF
  if (interaction.isButton() && interaction.customId.startsWith("setup_toggle:")) {
    const field = interaction.customId.replace("setup_toggle:", "");
    const cfg   = await db.config.findFirst();
    if (cfg) {
      await db.config.updateMany({ data: { [field]: !(cfg as Record<string, unknown>)[field] } });
      invalidateConfigCache();
    }
    await interaction.update(await buildModulePanel(guessModule(field), client));
    return;
  }

  // Toggle panel actif
  if (interaction.isButton() && interaction.customId.startsWith("setup_toggle_panel:")) {
    const panelId = interaction.customId.replace("setup_toggle_panel:", "");
    const panel   = await db.ticketPanel.findUnique({ where: { id: panelId } });
    if (!panel) return;
    await db.ticketPanel.update({ where: { id: panelId }, data: { isActive: !panel.isActive } });
    invalidatePanelsCache();
    await (interaction as ButtonInteraction).update({
      embeds: [new EmbedBuilder()
        .setColor(panel.isActive ? COLORS.red : COLORS.green)
        .setDescription(`${panel.isActive ? "❌ Panel **désactivé**" : "✅ Panel **activé**"} : **${panel.name}**`)],
      components: [],
    });
    return;
  }

  // Channel select
  if (interaction.isChannelSelectMenu() && interaction.customId.startsWith("setup_ch:")) {
    const field = interaction.customId.replace("setup_ch:", "");
    const val   = interaction.values[0] ?? null;
    await db.config.updateMany({ data: { [field]: val } });
    invalidateConfigCache();
    await interaction.update(await buildModulePanel(guessModule(field), client));
    return;
  }

  // Role select
  if (interaction.isRoleSelectMenu() && interaction.customId.startsWith("setup_role:")) {
    const field = interaction.customId.replace("setup_role:", "");
    await db.config.updateMany({ data: { [field]: JSON.stringify(interaction.values) } });
    invalidateConfigCache();
    await interaction.update(await buildModulePanel(guessModule(field), client));
    return;
  }

  // Ouvrir modal
  if (interaction.isButton() && interaction.customId.startsWith("setup_modal:")) {
    await showSetupModal(interaction as ButtonInteraction, interaction.customId.replace("setup_modal:", ""));
    return;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// PANELS MODULES
// ═══════════════════════════════════════════════════════════════════════════════
export async function buildModulePanel(module: string, client?: BotClient): Promise<{
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<any>[];
}> {
  const cfg  = await db.config.findFirst();
  const back = backBtn();

  switch (module) {

    // ── 🎬 ADVISION STUDIO (clé technique conservée : "sitevya") ───────────────────────────────────────────────────────────────
    case "sitevya": {
      const [openDemandes, totalDemandes, avisCount] = await Promise.all([
        db.ticket.count({ where: { status: { in: ["open","claimed","in_progress"] } } }),
        db.ticket.count(),
        db.avis.count(),
      ]);
      const staffRoles = parseJson<string[]>(cfg?.ticketSupportRoles ?? "[]", []);

      const embed = new EmbedBuilder()
        .setColor(COLORS.green)
        .setTitle("🎬  AdVision Studio — Configuration métier")
        .addFields(
          { name: "📦 Demandes en cours",   value: `**${openDemandes}** / ${totalDemandes} total`,                    inline: true  },
          { name: "⭐ Avis reçus",           value: `**${avisCount}**`,                                                inline: true  },
          { name: "👥 Rôles staff (global)", value: staffRoles.length > 0 ? staffRoles.map(r=>`<@&${r}>`).join(", ") : "`Aucun`", inline: false },
          { name: "📄 Logs tickets",         value: fmtCh(cfg?.ticketLogChannel),                                     inline: true  },
        )
        .setFooter({ text: "Rôles staff = accès /statut & aux boutons du panel de suivi" })
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          roleRow("setup_role:ticketSupportRoles", "👥 Rôles staff", 15),
          chRow("setup_ch:ticketLogChannel",       "📄 Salon logs & transcripts"),
          new ActionRowBuilder<ButtonBuilder>().addComponents(back),
        ],
      };
    }

    // ── 👋 BIENVENUE ─────────────────────────────────────────────────────────
    case "welcome": {
      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("👋  Bienvenue & Départ")
        .setDescription("Variables : `{user}` `{username}` `{server}` `{count}`")
        .addFields(
          { name: "👋 Bienvenue",         value: cfg?.welcomeEnabled ? "✅ Activé" : "❌ Désactivé",    inline: true  },
          { name: "🚪 Départ",            value: cfg?.leaveEnabled   ? "✅ Activé" : "❌ Désactivé",    inline: true  },
          { name: "\u200B",               value: "\u200B",                                               inline: true  },
          { name: "📣 Salon bienvenue",   value: fmtCh(cfg?.welcomeChannel),                             inline: true  },
          { name: "📣 Salon départ",      value: fmtCh(cfg?.leaveChannel),                               inline: true  },
          { name: "🎭 Rôles auto",        value: fmtRoles(cfg?.welcomeRoles ?? "[]"),                    inline: false },
          { name: "💬 Message bienvenue", value: `\`\`\`${(cfg?.welcomeMessage ?? "–").slice(0,120)}\`\`\``, inline: false },
          { name: "💬 Message départ",    value: `\`\`\`${(cfg?.leaveMessage   ?? "–").slice(0,120)}\`\`\``, inline: false },
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          chRow("setup_ch:welcomeChannel",  "📣 Salon de bienvenue"),
          chRow("setup_ch:leaveChannel",    "📣 Salon de départ"),
          roleRow("setup_role:welcomeRoles","🎭 Rôles attribués à l'arrivée", 10),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            toggle("welcomeEnabled", cfg?.welcomeEnabled, "Bienvenue"),
            toggle("leaveEnabled",   cfg?.leaveEnabled,   "Départ"),
            modalBtn("welcome_messages", "✏️ Modifier messages", ButtonStyle.Primary),
            back,
          ),
        ],
      };
    }

    // ── 📋 LOGS ───────────────────────────────────────────────────────────────
    case "logs": {
      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("📋  Configuration des Logs")
        .addFields(
          { name: "📋 Log général",    value: fmtCh(cfg?.logChannel),         inline: true },
          { name: "🛡️ Log modération", value: fmtCh(cfg?.modLogChannel),      inline: true },
          { name: "💬 Log messages",   value: fmtCh(cfg?.messageLogChannel),  inline: true },
          { name: "👥 Log membres",    value: fmtCh(cfg?.memberLogChannel),   inline: true },
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          chRow("setup_ch:logChannel",        "📋 Log général"),
          chRow("setup_ch:modLogChannel",     "🛡️ Log modération"),
          chRow("setup_ch:messageLogChannel", "💬 Log messages"),
          chRow("setup_ch:memberLogChannel",  "👥 Log membres"),
          new ActionRowBuilder<ButtonBuilder>().addComponents(back),
        ],
      };
    }

    // ── 🛡️ MODÉRATION ────────────────────────────────────────────────────────
    case "moderation": {
      const active = await db.infraction.count({ where: { active: true } });
      const embed  = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("🛡️  Modération & Automod")
        .addFields(
          { name: "🤖 Automod",       value: cfg?.automodEnabled ? "✅" : "❌", inline: true },
          { name: "📨 Anti-spam",     value: cfg?.antiSpam       ? "✅" : "❌", inline: true },
          { name: "🔗 Anti-liens",    value: cfg?.antiLinks      ? "✅" : "❌", inline: true },
          { name: "🔠 Anti-caps",     value: cfg?.antiCaps       ? "✅" : "❌", inline: true },
          { name: "📢 Anti-mentions", value: cfg?.antiMentions   ? "✅" : "❌", inline: true },
          { name: "🚨 Anti-raid",     value: cfg?.antiRaid       ? "✅" : "❌", inline: true },
          { name: "🛡️ Rôles mod",    value: fmtRoles(cfg?.modRoles   ?? "[]"), inline: false },
          { name: "👑 Rôles admin",   value: fmtRoles(cfg?.adminRoles ?? "[]"), inline: false },
          { name: "📊 Sanctions act.", value: `**${active}**`,                  inline: true  },
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          roleRow("setup_role:modRoles",   "🛡️ Rôles modérateurs",    10),
          roleRow("setup_role:adminRoles", "👑 Rôles administrateurs",  5),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            toggle("automodEnabled", cfg?.automodEnabled, "Automod"),
            toggle("antiSpam",       cfg?.antiSpam,       "Spam"),
            toggle("antiLinks",      cfg?.antiLinks,      "Liens"),
            toggle("antiCaps",       cfg?.antiCaps,       "Caps"),
          ),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            toggle("antiMentions", cfg?.antiMentions, "Mentions"),
            toggle("antiRaid",     cfg?.antiRaid,     "Raid"),
            modalBtn("automod_config", "⚙️ Seuils", ButtonStyle.Secondary),
            back,
          ),
        ],
      };
    }

    // ── 🎫 TICKETS ────────────────────────────────────────────────────────────
    case "tickets": {
      const panels = await db.ticketPanel.findMany({ take: 25, orderBy: { createdAt: "asc" } });
      const [open, closed, total] = await Promise.all([
        db.ticket.count({ where: { status: { in: ["open","claimed","in_progress"] } } }),
        db.ticket.count({ where: { status: "closed" } }),
        db.ticket.count(),
      ]);

      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("🎫  Gestion des Tickets")
        .setDescription(
          panels.length === 0
            ? "**Aucun panel.** Cliquez **✨ Créer** pour commencer."
            : panels.map(p =>
                `${p.isActive ? "🟢" : "🔴"} **${p.name}** · Forum: ${p.commandesForumId ? "✅" : "❌"}`
              ).join("\n")
        )
        .addFields(
          { name: "🟢 Ouverts",  value: `**${open}**`,   inline: true },
          { name: "🔒 Fermés",   value: `**${closed}**`, inline: true },
          { name: "📊 Total",    value: `**${total}**`,   inline: true },
          { name: "📂 Catégorie", value: fmtCh(cfg?.ticketCategory),   inline: true },
          { name: "📄 Logs",      value: fmtCh(cfg?.ticketLogChannel), inline: true },
        )
        .setFooter({ text: `${panels.length} panel(s)` })
        .setTimestamp();

      const components: ActionRowBuilder<any>[] = [];

      if (panels.length > 0) {
        components.push(
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId("setup_nav:tickets")
              .setPlaceholder("⚙️  Gérer un panel…")
              .addOptions(panels.map(p => ({
                label:       p.name.slice(0, 100),
                value:       p.id,
                emoji:       p.isActive ? "🟢" : "🔴",
                description: p.isActive ? "Actif" : "Inactif",
              })))
          )
        );
      }

      components.push(
        chRow("setup_ch:ticketCategory",   "📂 Catégorie des tickets"),
        chRow("setup_ch:ticketLogChannel", "📄 Salon logs & transcripts"),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          modalBtn("ticket_create", "✨ Créer un panel", ButtonStyle.Success, "➕"),
          back,
        ),
      );

      return { embeds: [embed], components };
    }

    // ── 🎭 RÔLES RÉACTIONS ────────────────────────────────────────────────────
    case "roles": {
      const rrs   = await db.reactionRole.findMany({ take: 15 });
      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("🎭  Rôles Réactions")
        .setDescription(
          rrs.length === 0
            ? "Aucun rôle réaction.\n\nUtilisez `/util roles rolereaction` pour en ajouter."
            : `**${rrs.length}** rôle(s) réaction :\n` +
              rrs.map(r=>`${r.emoji} → <@&${r.roleId}> · msg \`${r.messageId.slice(-6)}\``).join("\n")
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(back)],
      };
    }

    // ── ⭐ STARBOARD ──────────────────────────────────────────────────────────
    case "starboard": {
      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("⭐  Starboard")
        .addFields(
          { name: "État",      value: cfg?.starboardEnabled ? "✅ Activé" : "❌ Désactivé",    inline: true },
          { name: "📣 Salon",  value: fmtCh(cfg?.starboardChannel),                             inline: true },
          { name: "⭐ Emoji",  value: cfg?.starboardEmoji   ?? "⭐",                             inline: true },
          { name: "🔢 Seuil",  value: `${cfg?.starboardThreshold ?? 3} réaction(s)`,            inline: true },
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          chRow("setup_ch:starboardChannel", "📣 Salon starboard"),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            toggle("starboardEnabled", cfg?.starboardEnabled, "Starboard"),
            modalBtn("starboard_config", "✏️ Emoji & Seuil", ButtonStyle.Primary),
            back,
          ),
        ],
      };
    }

    // ── ⚙️ GÉNÉRAL ────────────────────────────────────────────────────────────
    case "general": {
      const embed = new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle("⚙️  Configuration Générale")
        .addFields(
          { name: "Préfixe",          value: `\`${cfg?.prefix ?? "!"}\``,          inline: true },
          { name: "Langue",           value: cfg?.language ?? "fr",                 inline: true },
          { name: "\u200B",           value: "\u200B",                              inline: true },
          { name: "👑 Rôles admin",   value: fmtRoles(cfg?.adminRoles ?? "[]"),    inline: false },
          { name: "🛡️ Rôles mod",    value: fmtRoles(cfg?.modRoles   ?? "[]"),    inline: false },
          { name: "📣 Suggestions",   value: fmtCh(cfg?.suggestionChannel),        inline: true },
          { name: "🔢 Comptage",      value: fmtCh(cfg?.countingChannel),          inline: true },
        )
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          roleRow("setup_role:modRoles",   "🛡️ Rôles modérateurs",    10),
          roleRow("setup_role:adminRoles", "👑 Rôles administrateurs",  5),
          chRow("setup_ch:suggestionChannel", "📣 Salon suggestions"),
          chRow("setup_ch:countingChannel",   "🔢 Salon comptage"),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            modalBtn("general_config", "✏️ Préfixe & Langue", ButtonStyle.Primary),
            back,
          ),
        ],
      };
    }

    // ── 🤖 BOT SANTÉ ─────────────────────────────────────────────────────────
    case "bot": {
      const [health, openTickets, totalTickets, totalAvis, totalInfractions] =
        await Promise.all([
          client?.healthCheck() ?? Promise.resolve({ ws: 0, db: 0, uptime: 0 }),
          db.ticket.count({ where: { status: { in: ["open","claimed","in_progress"] } } }),
          db.ticket.count(),
          db.avis.count(),
          db.infraction.count({ where: { active: true } }),
        ]);

      const wsLabel  = health.ws < 100 ? "🟢 Excellent" : health.ws < 250 ? "🟡 Bon" : health.ws < 500 ? "🟠 Moyen" : "🔴 Lent";
      const dbLabel  = health.db <  50 ? "🟢 Rapide"   : health.db < 150 ? "🟡 OK"   : "🔴 Lent";
      const botName  = client?.user?.username ?? "AdVision Studio Assistant";

      const embed = new EmbedBuilder()
        .setColor(health.ws < 300 ? COLORS.green : COLORS.orange)
        .setTitle("🤖  Santé & Statistiques")
        .addFields(
          { name: "📡 Latence Discord", value: `${wsLabel} · \`${health.ws}ms\``,      inline: true },
          { name: "🗄️ Latence DB",     value: `${dbLabel} · \`${health.db}ms\``,       inline: true },
          { name: "⏱️ Uptime",          value: health.uptime > 0 ? dur(health.uptime) : "—", inline: true },
          { name: "👥 Membres",          value: `**${(client?.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client?.guilds.cache.first())?.memberCount ?? 0}**`, inline: true },
          { name: "🎫 Tickets ouverts", value: `**${openTickets}** / ${totalTickets}`,  inline: true },
          { name: "⭐ Avis reçus",       value: `**${totalAvis}**`,                     inline: true },
          { name: "🚨 Sanctions act.",   value: `**${totalInfractions}**`,              inline: true },
          { name: "⚙️ Node.js",          value: `\`${process.version}\``,              inline: true },
        )
        .setFooter({ text: `🤖 ${botName} • V3.1 — Données en temps réel` })
        .setTimestamp();

      return {
        embeds: [embed],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId("setup_btn:back:bot").setLabel("🔄 Rafraîchir").setStyle(ButtonStyle.Primary),
            backBtn(),
          ),
        ],
      };
    }

    default:
      return buildMainMenu(client);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// SOUS-NAV PANEL TICKET
// ═══════════════════════════════════════════════════════════════════════════════
async function handleSubNav(interaction: StringSelectMenuInteraction, mod: string, value: string): Promise<void> {
  if (mod !== "tickets") return;

  const panel = await db.ticketPanel.findUnique({ where: { id: value } });
  if (!panel) {
    await interaction.reply({ embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription("❌ Panel introuvable.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const staffRoles = parseJson<string[]>(panel.supportRoles, []);

  const embed = new EmbedBuilder()
    .setColor(panel.isActive ? COLORS.green : COLORS.gray)
    .setTitle(`🎫  Panel — ${panel.name}`)
    .setDescription(panel.isActive ? "🟢 **Actif**" : "🔴 **Inactif**")
    .addFields(
      { name: "🔘 Bouton",            value: `${panel.buttonEmoji} ${panel.buttonLabel}`,                             inline: true  },
      { name: "📝 Nom format",        value: `\`${panel.nameFormat}\``,                                               inline: true  },
      { name: "👤 Max/user",          value: `**${panel.maxPerUser}**`,                                               inline: true  },
      { name: "🔔 Ping staff",        value: panel.pingSupport ? "✅" : "❌",                                         inline: true  },
      { name: "⏱️ Fermeture auto",    value: panel.autoCloseHours ? `${panel.autoCloseHours}h` : "❌",               inline: true  },
      { name: "📂 Catégorie",         value: fmtCh(panel.categoryId),                                                inline: true  },
      { name: "📄 Transcripts",       value: fmtCh(panel.transcriptChannel),                                         inline: true  },
      { name: "🏪 Forum commandes",   value: fmtCh(panel.commandesForumId),                                          inline: true  },
      { name: "👥 Rôles staff",       value: staffRoles.length > 0 ? staffRoles.map(r=>`<@&${r}>`).join(", ") : "`Aucun`", inline: false },
      { name: "💬 Message ouverture", value: `\`\`\`${panel.openMessage.slice(0,120)}\`\`\``,                        inline: false },
    )
    .setFooter({ text: `ID: ${panel.id}` })
    .setTimestamp();

  await interaction.update({
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        modalBtn(`ticket_edit:${panel.id}`,     "✏️ Modifier",   ButtonStyle.Primary),
        modalBtn(`ticket_roles:${panel.id}`,    "👥 Rôles staff",ButtonStyle.Secondary),
        modalBtn(`ticket_channels:${panel.id}`, "📂 Salons",     ButtonStyle.Secondary),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`setup_toggle_panel:${panel.id}`)
          .setLabel(panel.isActive ? "❌ Désactiver" : "✅ Activer")
          .setStyle(panel.isActive ? ButtonStyle.Danger : ButtonStyle.Success),
        backBtn("tickets"),
        backBtn(),
      ),
    ],
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODALS
// ═══════════════════════════════════════════════════════════════════════════════
async function showSetupModal(interaction: ButtonInteraction, key: string): Promise<void> {
  const cfg              = await db.config.findFirst();
  const [baseKey, param] = key.split(":");

  // Panel-specific modals
  if (baseKey === "ticket_edit" && param) {
    const p = await db.ticketPanel.findUnique({ where: { id: param } });
    if (!p) return;
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`setup_save:ticket_edit:${param}`)
      .setTitle("Modifier le panel")
      .addComponents(
        mrow("name",       "Nom du panel",           TextInputStyle.Short,     p.name,        true),
        mrow("embedTitle", "Titre de l'embed",        TextInputStyle.Short,     p.embedTitle,  true),
        mrow("embedDesc",  "Description de l'embed", TextInputStyle.Paragraph, p.embedDesc,   true),
        mrow("btnLabel",   "Texte du bouton",         TextInputStyle.Short,     p.buttonLabel, true),
        mrow("openMsg",    "Message d'ouverture",     TextInputStyle.Paragraph, p.openMessage, true),
      ));
    return;
  }

  if (baseKey === "ticket_roles" && param) {
    const p = await db.ticketPanel.findUnique({ where: { id: param } });
    if (!p) return;
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`setup_save:ticket_roles:${param}`)
      .setTitle("Rôles staff du panel")
      .addComponents(
        mrow("roles", "IDs des rôles (séparés par ,)", TextInputStyle.Paragraph, parseJson<string[]>(p.supportRoles, []).join(", "), false, "ex: 123456789, 987654321"),
      ));
    return;
  }

  if (baseKey === "ticket_channels" && param) {
    const p = await db.ticketPanel.findUnique({ where: { id: param } });
    if (!p) return;
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`setup_save:ticket_channels:${param}`)
      .setTitle("Salons & Forum du panel")
      .addComponents(
        mrow("categoryId",        "ID catégorie Discord",             TextInputStyle.Short, p.categoryId        ?? "", false, "Clic droit catégorie → Copier l'ID"),
        mrow("transcriptChannel", "ID salon transcripts",             TextInputStyle.Short, p.transcriptChannel ?? "", false, "Clic droit salon → Copier l'ID"),
        mrow("commandesForumId",  "ID forum commandes",               TextInputStyle.Short, p.commandesForumId  ?? "", false, "Clic droit forum → Copier l'ID"),
        mrow("nameFormat",        "Format nom ticket",                TextInputStyle.Short, p.nameFormat,              true,  "{number} ou {username}"),
        mrow("maxPerUser",        "Max tickets ouverts par user",     TextInputStyle.Short, String(p.maxPerUser),       true,  "ex: 1"),
      ));
    return;
  }

  // Modals standards
  const modals: Record<string, () => ModalBuilder> = {
    welcome_messages: () => new ModalBuilder()
      .setCustomId("setup_save:welcome_messages")
      .setTitle("Messages Bienvenue & Départ")
      .addComponents(
        mrow("welcomeMessage", "Message de bienvenue", TextInputStyle.Paragraph, cfg?.welcomeMessage ?? "", true,  "Variables: {user} {server} {count}"),
        mrow("leaveMessage",   "Message de départ",    TextInputStyle.Paragraph, cfg?.leaveMessage   ?? "", true,  "Variables: {username} {server}"),
      ),

    ticket_create: () => new ModalBuilder()
      .setCustomId("setup_save:ticket_create")
      .setTitle("Créer un panel de tickets")
      .addComponents(
        mrow("name",       "Nom du panel",                  TextInputStyle.Short,     "",                               true,  "ex: Support Général"),
        mrow("embedTitle", "Titre de l'embed",              TextInputStyle.Short,     "🎫 Support",                     false),
        mrow("embedDesc",  "Description de l'embed",        TextInputStyle.Paragraph, "Cliquez pour ouvrir un ticket.", false),
        mrow("btnLabel",   "Texte du bouton",               TextInputStyle.Short,     "Ouvrir un ticket",               false),
        mrow("openMsg",    "Message d'ouverture du ticket", TextInputStyle.Paragraph, "Bonjour {user} ! 👋",            false),
      ),

    starboard_config: () => new ModalBuilder()
      .setCustomId("setup_save:starboard_config")
      .setTitle("Configuration Starboard")
      .addComponents(
        mrow("starboardEmoji",     "Emoji (ex: ⭐)",        TextInputStyle.Short, cfg?.starboardEmoji          ?? "⭐", true),
        mrow("starboardThreshold", "Réactions nécessaires", TextInputStyle.Short, String(cfg?.starboardThreshold ?? 3), true),
      ),

    automod_config: () => new ModalBuilder()
      .setCustomId("setup_save:automod_config")
      .setTitle("Seuils de l'Automod")
      .addComponents(
        mrow("spamThreshold", "Seuil anti-spam (messages)",   TextInputStyle.Short, String(cfg?.spamThreshold  ?? 5),  true, "Nb messages avant sanction"),
        mrow("spamWindow",    "Fenêtre anti-spam (secondes)", TextInputStyle.Short, String(cfg?.spamWindow     ?? 5),  true),
        mrow("capsThreshold", "Seuil anti-caps (%)",          TextInputStyle.Short, String(cfg?.capsThreshold  ?? 70), true, "% de majuscules"),
        mrow("maxMentions",   "Max mentions par message",      TextInputStyle.Short, String(cfg?.maxMentions    ?? 5),  true),
        mrow("raidThreshold", "Anti-raid : arrivées en 10 s",     TextInputStyle.Short, String(cfg?.raidThreshold  ?? 5),  true, "Nb de nouveaux membres en 10 s avant alerte"),
      ),

    general_config: () => new ModalBuilder()
      .setCustomId("setup_save:general_config")
      .setTitle("Configuration Générale")
      .addComponents(
        mrow("prefix",   "Préfixe legacy", TextInputStyle.Short, cfg?.prefix   ?? "!", true, "ex: !"),
        mrow("language", "Langue (fr/en)", TextInputStyle.Short, cfg?.language ?? "fr", true),
      ),
  };

  const builder = modals[baseKey ?? ""];
  if (builder) await interaction.showModal(builder());
}

// ═══════════════════════════════════════════════════════════════════════════════
// SAUVEGARDES
// ═══════════════════════════════════════════════════════════════════════════════
export async function handleSetupSave(interaction: ModalSubmitInteraction): Promise<void> {
  if (!interaction.memberPermissions?.has("Administrator")) {
    await interaction.reply({ embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription("❌ Administrateur requis.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const id              = interaction.customId.replace("setup_save:", "");
  const [key, ...parts] = id.split(":");
  const param           = parts.join(":");

  const g   = (field: string): string => { try { return interaction.fields.getTextInputValue(field).trim(); } catch { return ""; } };
  const ok  = (msg: string) => new EmbedBuilder().setColor(COLORS.green).setDescription(`✅  ${msg}`);
  const err = (msg: string) => new EmbedBuilder().setColor(COLORS.red).setDescription(`❌  ${msg}`);

  switch (key) {

    case "welcome_messages":
      await db.config.updateMany({ data: { welcomeMessage: g("welcomeMessage"), leaveMessage: g("leaveMessage") } });
      invalidateConfigCache();
      await interaction.reply({ embeds: [ok("Messages bienvenue & départ mis à jour !")], flags: MessageFlags.Ephemeral });
      return;

    case "ticket_create": {
      const name = g("name");
      if (!name) { await interaction.reply({ embeds: [err("Le nom du panel est obligatoire.")], flags: MessageFlags.Ephemeral }); return; }
      const panel = await db.ticketPanel.create({
        data: {
          name,
          embedTitle:  g("embedTitle")  || "🎫 Support",
          embedDesc:   g("embedDesc")   || "Cliquez pour ouvrir un ticket.",
          buttonLabel: g("btnLabel")    || "Ouvrir un ticket",
          openMessage: g("openMsg")     || "Bonjour {user} ! 👋",
          channelId:   interaction.channelId ?? "",
        },
      });
      invalidatePanelsCache();
      await interaction.reply({
        embeds: [new EmbedBuilder().setColor(COLORS.green)
          .setTitle("✅  Panel créé !")
          .setDescription(
            `**${name}** · ID: \`${panel.id}\`\n\n` +
            "**Prochaines étapes :**\n" +
            "> • Allez dans **Tickets** → sélectionnez le panel\n" +
            "> • Configurez rôles staff, formulaire, catégorie, forum\n" +
            "> • Déployez avec `/config tickets deploy`"
          )],
      });
      return;
    }

    case "ticket_edit": {
      if (!param) return;
      const name = g("name");
      if (!name) { await interaction.reply({ embeds: [err("Nom obligatoire.")], flags: MessageFlags.Ephemeral }); return; }
      await db.ticketPanel.update({
        where: { id: param },
        data:  { name, embedTitle: g("embedTitle"), embedDesc: g("embedDesc"), buttonLabel: g("btnLabel"), openMessage: g("openMsg") },
      });
      invalidatePanelsCache();
      await interaction.reply({ embeds: [ok("Panel mis à jour !")], flags: MessageFlags.Ephemeral });
      return;
    }

    case "ticket_roles": {
      if (!param) return;
      const rawRoles = g("roles").split(",").map(r => r.trim().replace(/\D/g, "")).filter(r => r.length > 0);
      await db.ticketPanel.update({ where: { id: param }, data: { supportRoles: JSON.stringify(rawRoles) } });
      await interaction.reply({ embeds: [ok(`**${rawRoles.length}** rôle(s) staff défini(s).`)], flags: MessageFlags.Ephemeral });
      return;
    }

    case "ticket_channels": {
      if (!param) return;
      const catId   = g("categoryId").replace(/\D/g, "")        || null;
      const trCh    = g("transcriptChannel").replace(/\D/g, "") || null;
      const forumId = g("commandesForumId").replace(/\D/g, "")  || null;
      const fmt     = g("nameFormat") || "ticket-{number}";
      const maxPU   = Math.max(1, parseInt(g("maxPerUser")) || 1);
      await db.ticketPanel.update({
        where: { id: param },
        data:  { categoryId: catId, transcriptChannel: trCh, commandesForumId: forumId, nameFormat: fmt, maxPerUser: maxPU },
      });
      invalidatePanelsCache();
      await interaction.reply({ embeds: [ok("Salons & forum mis à jour !")], flags: MessageFlags.Ephemeral });
      return;
    }

    case "starboard_config": {
      const emoji     = g("starboardEmoji") || "⭐";
      const threshold = Math.max(1, parseInt(g("starboardThreshold")) || 3);
      await db.config.updateMany({ data: { starboardEmoji: emoji, starboardThreshold: threshold } });
      invalidateConfigCache();
      await interaction.reply({ embeds: [ok(`Starboard : ${emoji} · seuil **${threshold}** réaction(s)`)], flags: MessageFlags.Ephemeral });
      return;
    }

    case "automod_config": {
      await db.config.updateMany({ data: {
        spamThreshold: Math.max(1, parseInt(g("spamThreshold"))  || 5),
        spamWindow:    Math.max(1, parseInt(g("spamWindow"))     || 5),
        capsThreshold: Math.min(100, Math.max(1, parseInt(g("capsThreshold")) || 70)),
        maxMentions:   Math.max(1, parseInt(g("maxMentions"))    || 5),
        raidThreshold: Math.max(2, parseInt(g("raidThreshold"))  || 5),
      }});
      invalidateConfigCache();
      await interaction.reply({ embeds: [ok("Seuils automod mis à jour !")], flags: MessageFlags.Ephemeral });
      return;
    }

    case "general_config":
      await db.config.updateMany({ data: { prefix: g("prefix") || "!", language: g("language") || "fr" } });
      invalidateConfigCache();
      await interaction.reply({ embeds: [ok("Configuration générale sauvegardée !")], flags: MessageFlags.Ephemeral });
      return;

    default:
      await interaction.reply({ embeds: [ok("Sauvegardé !")], flags: MessageFlags.Ephemeral });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ASSISTANT DE CONFIGURATION — écrans « accueil / salons / panels » (composants V2, identifiants « setupx: »)
// Réservé aux administrateurs. Le choix d'un salon est enregistré immédiatement (aucune variable à créer sur Render).
// Les réglages détaillés (bienvenue, logs, modération, tickets…) restent accessibles par « Réglages avancés ».
// ═══════════════════════════════════════════════════════════════════════════════
const PANEL_WHAT: Record<PanelKey, string> = {
  central: "Le panel principal : commander, devis, services, ticket, avis, contact.",
  services: "Le catalogue des catégories de services (menu déroulant).",
  prestations: "Le catalogue des prestations, avec filtre par catégorie.",
  tickets: "Ouvrir un ticket privé avec l'équipe (menu des catégories).",
  avis: "Les avis clients : note moyenne, mode d'emploi, derniers avis, bouton « Laisser un avis ».",
  service: "Prise et fin de service du staff : deux boutons, réservé à l'équipe.",
  absences: "Déclaration d'absence du staff (réservé à l'équipe).",
};
const ID_OK = (v: unknown): v is string => typeof v === "string" && /^\d{15,25}$/.test(v);

async function loadSetupState(client?: BotClient): Promise<SetupState> {
  const [cfg, st, rows] = await Promise.all([db.config.findFirst(), getSettings(), db.studioPanel.findMany()]);
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  // État réel de chaque panel (présent / absent / défectueux) : vérifié sur Discord quand le client est disponible
  const { adoptExistingPanels, inspectPanel } = await import("../studio/panels/build.js");
  const health: Record<string, "ok" | "absent" | "broken" | "unknown"> = {};
  if (client) {
    await adoptExistingPanels(client).catch(() => []);
    await Promise.all(PANEL_KEYS.map(async k => { health[k] = (await inspectPanel(client, k).catch(() => null))?.health ?? "unknown"; }));
  }
  const n = (v: string | null | undefined) => { const a = parseJson<unknown[]>(v ?? "[]", []); return Array.isArray(a) ? a.length : 0; };
  return {
    channels: [
      { field: "notify", title: "Notifications du studio", usage: "Reçoit : nouvelles demandes du site, avis à modérer (avec boutons Approuver / Refuser), changements de statut, récap du lundi.", current: st.notifyChannelId ?? cfg?.logChannel ?? null, env: "NOTIFY_CHANNEL_ID", allowForum: false, how: "Sans choix : salon de logs du bot, puis variable Render, puis salon dont le nom contient « notification », « demande » ou « staff »." },
      { field: "avis", title: "Avis publiés", usage: "Reçoit chaque avis APPROUVÉ (qu'il vienne du site ou de Discord). Salon texte ou forum.", current: cfg?.avisChannel ?? null, env: null, allowForum: true, how: null },
      { field: "annonces", title: "Annonces", usage: "Reçoit chaque annonce publiée avec /annonce (elle apparaît aussi sur le site).", current: st.annoncesChannelId, env: null, allowForum: false, how: "Sans choix : salon dont le nom contient « annonces »." },
      { field: "realisations", title: "Réalisations", usage: "Reçoit chaque réalisation publiée depuis Discord ou le panel Admin du site. Salon texte ou forum.", current: st.realisationsChannelId, env: "REALISATIONS_CHANNEL_ID", allowForum: true, how: null },
      { field: "absences", title: "Absences du staff", usage: "Chaque absence déclarée devient un message (ou un post de forum) pour les responsables.", current: st.absencesChannelId, env: null, allowForum: true, how: null },
      { field: "memberlog", title: "Journal des membres et des rôles", usage: "Arrivées, départs, changements de rôles (alerte si un rôle sensible est attribué). À réserver à la direction.", current: cfg?.memberLogChannel ?? null, env: null, allowForum: false, how: null },
      { field: "modlog", title: "Journal de modération", usage: "Avertissements, exclusions, bannissements et autres sanctions.", current: cfg?.modLogChannel ?? null, env: null, allowForum: false, how: null },
    ],
    panels: PANEL_KEYS.map(k => ({ key: k, label: PANEL_LABELS[k], what: PANEL_WHAT[k], channelId: by[k]?.channelId ?? null, health: health[k] ?? "unknown", updatedAt: by[k] ? Math.floor(by[k]!.updatedAt.getTime() / 1000) : null })),
    roles: { admin: n(cfg?.adminRoles), mod: n(cfg?.modRoles), support: n(cfg?.ticketSupportRoles) },
    site: !!st.siteUrl, mail: mailerConfigured(),
    google: !!(process.env["GOOGLE_CLIENT_ID"] && process.env["GOOGLE_CLIENT_SECRET"]),
    discordLogin: !!(process.env["DISCORD_CLIENT_ID"] && process.env["DISCORD_CLIENT_SECRET"]),
  };
}

export type SetupScreen = "home" | "channels" | "panels";
export async function buildSetupHome(screen: SetupScreen = "home", note?: string, client?: BotClient) {
  const s = await loadSetupState(client);
  return v2(screen === "channels" ? setupChannelsLayout(s, note) : screen === "panels" ? setupPanelsLayout(s, note) : setupHomeLayout(s, note));
}

export async function handleSetupHome(i: ButtonInteraction | ChannelSelectMenuInteraction, client: BotClient): Promise<void> {
  if (!i.memberPermissions?.has("Administrator")) {
    await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription("❌  Administrateur requis.")], flags: MessageFlags.Ephemeral });
    return;
  }
  const [, action = "", arg = ""] = i.customId.split(":");

  if (i.isButton() && (action === "home" || action === "channels" || action === "panels")) { await i.update(await buildSetupHome(action, undefined, client)); return; }
  if (i.isButton() && action === "adv") { await i.reply({ ...(await buildMainMenu(client)), flags: MessageFlags.Ephemeral }); return; }

  // ── Choix d'un salon : enregistré tout de suite ──
  if (i.isChannelSelectMenu() && action === "ch") {
    const id = i.values[0];
    const field = arg as SetupChannelField;
    const ch = id ? i.guild?.channels.cache.get(id) : null;
    if (!id || !ch || !ID_OK(id)) { await i.update(await buildSetupHome("channels", "❌ Salon introuvable : le bot doit pouvoir le voir.")); return; }
    const cfg = await db.config.findFirst();
    const st = await getSettings();
    switch (field) {
      case "notify":       await saveSettings({ ...st, notifyChannelId: id }); break;
      case "realisations": await saveSettings({ ...st, realisationsChannelId: id }); break;
      case "absences":     await saveSettings({ ...st, absencesChannelId: id }); break;
      case "annonces":     await saveSettings({ ...st, annoncesChannelId: id }); break;
      case "avis":         if (cfg) await db.config.update({ where: { id: cfg.id }, data: { avisChannel: id } }); break;
      case "memberlog":    if (cfg) await db.config.update({ where: { id: cfg.id }, data: { memberLogChannel: id } }); break;
      case "modlog":       if (cfg) await db.config.update({ where: { id: cfg.id }, data: { modLogChannel: id } }); break;
      default: await i.update(await buildSetupHome("channels", "❌ Réglage inconnu.")); return;
    }
    invalidateConfigCache();
    await i.update(await buildSetupHome("channels", `✅ Enregistré : <#${id}>`));
    return;
  }

  // ── Publication / actualisation d'un panel (ou de tous) ──
  if (i.isButton() && action === "pub") {
    await i.deferUpdate();
    const keys = (arg === "all" ? [...PANEL_KEYS] : (PANEL_KEYS as readonly string[]).includes(arg) ? [arg as PanelKey] : []) as PanelKey[];
    const out: string[] = [];
    for (const key of keys) {
      try {
        const known = await db.studioPanel.findUnique({ where: { key } });
        const r = await publishPanel(client, key, known?.channelId ?? i.channelId, i.user.id, i.channelId);
        out.push(`✅ ${PANEL_LABELS[key]} ${r.action} dans <#${r.channelId}>`);
      } catch (e) {
        out.push(`❌ ${PANEL_LABELS[key]} : ${e instanceof Error ? e.message : "erreur inconnue"} *(le bot doit voir le salon et y envoyer des messages, des liens et des boutons)*`);
      }
    }
    await i.editReply(await buildSetupHome("panels", out.length ? out.join("\n") : "❌ Panel inconnu.", client));
    return;
  }
  await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.red).setDescription("❌  Cette action n'est plus disponible : relancez /setup.")], flags: MessageFlags.Ephemeral });
}
