/**
 * /config — Configuration avancée des modules
 * Tickets : deploy, formulaire, gérer les panels
 * Tickets Tool-style : panels avec formulaires dynamiques
 */
import { MessageFlags,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  type TextChannel,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db, getCachedConfig } from "../../services/database.js";
import { em, COLORS, parseJson } from "../../utils/helpers.js";
import { buildPremiumPanelEmbed, buildPremiumSelectRow } from "../../tickets/ticketManager.js";
import { CATEGORY_BY_ID } from "../../tickets/ticketConstants.js";
import type { FormField } from "../../client/BotClient.js";

export default {
  data: new SlashCommandBuilder()
    .setName("config")
    .setDescription("⚙️ Configuration avancée du bot")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)

    // ── TICKETS ──────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("tickets")
      .setDescription("🎫 Gestion des panels de tickets")
      .addSubcommand(s => s.setName("create")
        .setDescription("➕ Créer un nouveau panel de tickets")
        .addStringOption(o => o.setName("nom").setDescription("Nom du panel").setRequired(true).setMaxLength(50))
        .addStringOption(o => o.setName("titre").setDescription("Titre de l'embed (défaut : 🎫 Centre de support)").setMaxLength(256))
        .addStringOption(o => o.setName("description").setDescription("Description de l'embed").setMaxLength(500)))
      .addSubcommand(s => s.setName("list")
        .setDescription("📋 Lister tous les panels"))
      .addSubcommand(s => s.setName("deploy")
        .setDescription("📤 Publier le panel de tickets (menu de catégories)")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel (8 premiers caractères)").setRequired(true).setAutocomplete(true))
        .addChannelOption(o => o.setName("salon").setDescription("Salon où publier").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true)))
      .addSubcommand(s => s.setName("redeploy")
        .setDescription("🔄 Republier un panel (mise à jour du message)")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName("roles")
        .setDescription("👥 Définir les rôles staff d'un panel")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addRoleOption(o => o.setName("role1").setDescription("Rôle staff 1").setRequired(true))
        .addRoleOption(o => o.setName("role2").setDescription("Rôle staff 2"))
        .addRoleOption(o => o.setName("role3").setDescription("Rôle staff 3"))
        .addRoleOption(o => o.setName("role4").setDescription("Rôle staff 4"))
        .addRoleOption(o => o.setName("role5").setDescription("Rôle staff 5")))
      .addSubcommand(s => s.setName("category")
        .setDescription("📂 Définir la catégorie d'un panel")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addChannelOption(o => o.setName("categorie").setDescription("Catégorie Discord").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
      .addSubcommand(s => s.setName("transcripts")
        .setDescription("📄 Définir le salon transcripts d'un panel")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addChannelOption(o => o.setName("salon").setDescription("Salon pour les transcripts").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true)))
      .addSubcommand(s => s.setName("forum-commandes")
        .setDescription("📦 Définir le salon Forum pour les posts de commandes")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel commande").setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName("forum_id").setDescription("ID du salon Forum Discord (clic droit → Copier ID)").setRequired(true)))      .addSubcommand(s => s.setName("autoclose")
        .setDescription("⏱️ Fermeture automatique pour inactivité")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addIntegerOption(o => o.setName("heures").setDescription("Heures d'inactivité (0 = désactiver)").setMinValue(0).setMaxValue(720).setRequired(true)))
      .addSubcommand(s => s.setName("maxperuser")
        .setDescription("🔢 Max tickets ouverts par utilisateur")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addIntegerOption(o => o.setName("max").setDescription("Nombre maximum (1-10)").setMinValue(1).setMaxValue(10).setRequired(true)))
      .addSubcommand(s => s.setName("nameformat")
        .setDescription("✏️ Format du nom des tickets")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName("format").setDescription("Format : {number} {username}. Ex: support-{number}").setRequired(true).setMaxLength(50)))
      .addSubcommand(s => s.setName("toggle")
        .setDescription("🔄 Activer/désactiver un panel")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName("delete")
        .setDescription("🗑️ Supprimer définitivement un panel")
        .addStringOption(o => o.setName("panel_id").setDescription("ID du panel").setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName("stats")
        .setDescription("📊 Statistiques des tickets")
        .addStringOption(o => o.setName("panel_id").setDescription("ID d'un panel spécifique (optionnel)").setAutocomplete(true))))

    // ── AUTOMOD ──────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g
      .setName("automod")
      .setDescription("🤖 Configuration de l'automod")
      .addSubcommand(s => s.setName("exempt_role")
        .setDescription("🛡️ Ajouter/retirer un rôle exempté de l'automod")
        .addRoleOption(o => o.setName("role").setDescription("Rôle").setRequired(true)))),

  async execute(i, client) {
    const group = i.options.getSubcommandGroup(true);
    const sub   = i.options.getSubcommand(true);

    // ═══════════════════════════════════════════════════════════════════════
    // TICKETS
    // ═══════════════════════════════════════════════════════════════════════
    if (group === "tickets") {

      // ── CREATE ────────────────────────────────────────────────────────
      if (sub === "create") {
        const nom   = i.options.getString("nom", true);
        const titre = i.options.getString("titre") ?? "🎫 Centre de support";
        const desc  = i.options.getString("description") ?? "Sélectionnez une catégorie ci-dessous pour ouvrir un ticket.";

        const panel = await db.ticketPanel.create({
          data: {
            name:        nom,
            embedTitle:  titre,
            embedDesc:   desc,
            embedColor:  "#C9CDD4",
            embedFooter: "AdVision Studio · Support",
            buttonLabel: "Ouvrir un ticket",
            buttonEmoji: "🎫",
            channelId:   i.channelId!,
            nameFormat:  "ticket-{number}",
            openMessage: "Bonjour {user} ! 👋 Notre équipe va traiter votre demande prochainement.",
          },
        });

        await i.reply({
          embeds: [new EmbedBuilder()
            .setColor(COLORS.green)
            .setTitle("✅ Panel créé !")
            .setDescription(
              `**${nom}** \`ID: ${panel.id.slice(0, 8)}\`\n\n` +
              "**Étapes suivantes :**\n" +
              `> 1. \`/config tickets roles ${panel.id.slice(0,8)}\` — définir les rôles staff\n` +
              `> 2. \`/config tickets category ${panel.id.slice(0,8)}\` — catégorie Discord des tickets\n` +
              `> 3. \`/config tickets transcripts ${panel.id.slice(0,8)}\` — salon des transcripts\n` +
              `> 4. \`/config tickets deploy\` — publier le panel dans un salon`
            )
            .setFooter({ text: "AdVision Studio • Tickets" })],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      // ── LIST ──────────────────────────────────────────────────────────
      if (sub === "list") {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const panels = await db.ticketPanel.findMany({ orderBy: { createdAt: "asc" } });
        if (panels.length === 0) {
          await i.editReply({ embeds: [em.info("🎫 Aucun panel", "Créez un panel via `/setup` → Tickets → ➕ Créer un panel")] });
          return;
        }
        const e = new EmbedBuilder().setColor(COLORS.blue)
          .setTitle(`🎫 Panels de tickets (${panels.length})`)
          .setDescription(panels.map(p => {
            const fields: FormField[] = parseJson(p.formFields, []);
            const roles: string[]  = parseJson(p.supportRoles, []);
            return [
              `${p.isActive ? "✅" : "❌"} **${p.name}** \`${p.id.slice(0,8)}\``,
              `> Bouton: "${p.buttonLabel}" · Formulaire: ${p.formEnabled ? `✅ (${fields.length} champs)` : "❌"}`,
              `> Staff: ${roles.length > 0 ? roles.map(r=>`<@&${r}>`).join(", ") : "Non défini"} · Max/user: ${p.maxPerUser}`,
              `> Catégorie: ${p.categoryId ? `<#${p.categoryId}>` : "—"} · Transcripts: ${p.transcriptChannel ? `<#${p.transcriptChannel}>` : "—"}`,
            ].join("\n");
          }).join("\n\n"))
          .setFooter({ text: "Utilisez /config tickets deploy pour publier un panel" });
        await i.editReply({ embeds: [e] });
        return;
      }

      // ── DEPLOY / REDEPLOY (menu de catégories — seul système de panel) ──
      if (sub === "deploy" || sub === "redeploy") {
        const panelId = i.options.getString("panel_id", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }

        const channel = sub === "deploy"
          ? i.options.getChannel("salon", true) as TextChannel
          : await client.channels.fetch(panel.channelId).catch(() => null) as TextChannel | null;

        if (!channel) { await i.reply({ embeds: [em.err("Salon introuvable.")], flags: MessageFlags.Ephemeral }); return; }

        await i.deferReply({ flags: MessageFlags.Ephemeral });

        // Supprimer l'ancien message si redeploy
        if (sub === "redeploy" && panel.messageId) {
          const oldMsg = await channel.messages.fetch(panel.messageId).catch(() => null);
          await oldMsg?.delete().catch(() => {});
        }

        const msg = await channel.send({
          embeds:     [buildPremiumPanelEmbed(panel)],
          components: [buildPremiumSelectRow(panel.id)],
        });

        await db.ticketPanel.update({
          where: { id: panel.id },
          data:  { channelId: channel.id, messageId: msg.id, formEnabled: false },
        });

        const categoriesList = Object.values(CATEGORY_BY_ID).filter(c => !c.hidden).map(c => `${c.emoji} ${c.label}`).join(" · ");
        await i.editReply({
          embeds: [em.ok(
            `✅ Panel **${panel.name}** publié dans ${channel}\n\n` +
            `Catégories : ${categoriesList}`,
          )],
        });
        return;
      }

      // ── ROLES ─────────────────────────────────────────────────────────
      if (sub === "roles") {
        const panelId = i.options.getString("panel_id", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const roles = [
          i.options.getRole("role1")?.id,
          i.options.getRole("role2")?.id,
          i.options.getRole("role3")?.id,
          i.options.getRole("role4")?.id,
          i.options.getRole("role5")?.id,
        ].filter(Boolean) as string[];
        await db.ticketPanel.update({ where: { id: panel.id }, data: { supportRoles: JSON.stringify(roles) } });
        await i.reply({ embeds: [em.ok(`✅ **${roles.length}** rôle(s) staff défini(s) pour **${panel.name}** :\n${roles.map(r=>`<@&${r}>`).join(", ")}`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── CATEGORY ──────────────────────────────────────────────────────
      if (sub === "category") {
        const panelId  = i.options.getString("panel_id", true);
        const category = i.options.getChannel("categorie", true);
        const panel    = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { categoryId: category.id } });
        await i.reply({ embeds: [em.ok(`✅ Catégorie de **${panel.name}** → **${category.name}**`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── TRANSCRIPTS ───────────────────────────────────────────────────
      if (sub === "transcripts") {
        const panelId = i.options.getString("panel_id", true);
        const channel = i.options.getChannel("salon", true) as TextChannel;
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { transcriptChannel: channel.id } });
        await i.reply({ embeds: [em.ok(`✅ Transcripts de **${panel.name}** → ${channel}`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── FORUM COMMANDES ───────────────────────────────────────────────
      if (sub === "forum-commandes") {
        const panelId = i.options.getString("panel_id", true);
        const forumId = i.options.getString("forum_id", true).trim();
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        // Vérifier que le salon existe et est bien un Forum
        const ch = i.guild?.channels.cache.get(forumId);
        if (!ch) {
          await i.reply({ embeds: [em.err(`Salon \`${forumId}\` introuvable. Vérifiez l'ID.`)], flags: MessageFlags.Ephemeral });
          return;
        }
        if (ch.type !== 15) { // ChannelType.GuildForum = 15
          await i.reply({ embeds: [em.err(`<#${forumId}> n'est pas un salon **Forum**. Sélectionnez le bon salon.`)], flags: MessageFlags.Ephemeral });
          return;
        }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { commandesForumId: forumId } });
        await i.reply({ embeds: [em.ok(`✅ Posts commandes de **${panel.name}** → <#${forumId}>\n\nChaque nouveau ticket 📦 Commande créera automatiquement un post dans ce forum.`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── AUTOCLOSE ─────────────────────────────────────────────────────
      if (sub === "autoclose") {
        const panelId = i.options.getString("panel_id", true);
        const heures  = i.options.getInteger("heures", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { autoCloseHours: heures === 0 ? null : heures } });
        await i.reply({ embeds: [em.ok(heures === 0 ? `✅ Fermeture automatique désactivée pour **${panel.name}**` : `✅ Fermeture automatique après **${heures}h** d'inactivité pour **${panel.name}**`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── MAX PER USER ──────────────────────────────────────────────────
      if (sub === "maxperuser") {
        const panelId = i.options.getString("panel_id", true);
        const max     = i.options.getInteger("max", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { maxPerUser: max } });
        await i.reply({ embeds: [em.ok(`✅ Max **${max}** ticket(s) ouvert(s) par utilisateur pour **${panel.name}**`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── NAME FORMAT ───────────────────────────────────────────────────
      if (sub === "nameformat") {
        const panelId = i.options.getString("panel_id", true);
        const format  = i.options.getString("format", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { nameFormat: format } });
        const preview = format.replace("{number}", "0001").replace("{username}", "membre");
        await i.reply({ embeds: [em.ok(`✅ Format du nom pour **${panel.name}** → \`${format}\`\nAperçu : \`${preview}\``)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── TOGGLE ────────────────────────────────────────────────────────
      if (sub === "toggle") {
        const panelId = i.options.getString("panel_id", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await db.ticketPanel.update({ where: { id: panel.id }, data: { isActive: !panel.isActive } });
        await i.reply({ embeds: [em.ok(`Panel **${panel.name}** : ${!panel.isActive ? "✅ activé" : "❌ désactivé"}`)] , flags: MessageFlags.Ephemeral });
        return;
      }

      // ── DELETE ────────────────────────────────────────────────────────
      if (sub === "delete") {
        const panelId = i.options.getString("panel_id", true);
        const panel   = await db.ticketPanel.findFirst({ where: { OR: [{ id: panelId }, { id: { startsWith: panelId } }] } });
        if (!panel) { await i.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        // Confirmation
        await i.reply({
          embeds: [new EmbedBuilder().setColor(COLORS.red)
            .setTitle("⚠️ Supprimer le panel ?")
            .setDescription(`Panel **${panel.name}** + tous ses tickets seront supprimés de la base de données.\n\n**Cette action est irréversible.**`)],
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`config_delete_panel:${panel.id}`).setLabel("Supprimer définitivement").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId("config_cancel").setLabel("Annuler").setStyle(ButtonStyle.Secondary),
          )],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      // ── STATS ─────────────────────────────────────────────────────────
      if (sub === "stats") {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const panelIdFilter = i.options.getString("panel_id");
        const panel = panelIdFilter ? await db.ticketPanel.findFirst({ where: { OR: [{ id: panelIdFilter }, { id: { startsWith: panelIdFilter } }] } }) : null;

        const where = panel ? { panelId: panel.id } : {};
        const [total, open, claimed, closed] = await Promise.all([
          db.ticket.count({ where }),
          db.ticket.count({ where: { ...where, status: "open"    } }),
          db.ticket.count({ where: { ...where, status: "claimed" } }),
          db.ticket.count({ where: { ...where, status: "closed"  } }),
        ]);

        // Temps moyen de résolution
        const closedTickets = await db.ticket.findMany({
          where: { ...where, status: "closed", closedAt: { not: null } },
          select: { openedAt: true, closedAt: true },
          take: 100,
          orderBy: { closedAt: "desc" },
        });
        let avgMs = 0;
        if (closedTickets.length > 0) {
          const sum = closedTickets.reduce((acc, t) => acc + (t.closedAt!.getTime() - t.openedAt.getTime()), 0);
          avgMs = sum / closedTickets.length;
        }

        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`📊 Statistiques tickets${panel ? ` — ${panel.name}` : " (tous panels)"}`)
          .addFields(
            { name: "📥 Total",         value: String(total),           inline: true },
            { name: "🟢 Ouverts",       value: String(open),            inline: true },
            { name: "✋ En cours",      value: String(claimed),         inline: true },
            { name: "🔒 Fermés",        value: String(closed),          inline: true },
            { name: "⏱️ Temps moy.",   value: avgMs > 0 ? formatDur(avgMs) : "—", inline: true },
          )
          .setTimestamp();

        if (!panel) {
          const panels = await db.ticketPanel.findMany();
          const panelStats = await Promise.all(panels.map(async p => {
            const c = await db.ticket.count({ where: { panelId: p.id } });
            return `${p.isActive ? "✅" : "❌"} **${p.name}** — ${c} ticket(s)`;
          }));
          if (panelStats.length > 0) e.addFields({ name: "📋 Par panel", value: panelStats.join("\n"), inline: false });
        }

        await i.editReply({ embeds: [e] });
        return;
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // AUTOMOD
    // ═══════════════════════════════════════════════════════════════════════
    if (group === "automod") {
      if (sub === "exempt_role") {
        const role = i.options.getRole("role", true);
        const cfg  = await getCachedConfig();
        if (!cfg) { await i.reply({ embeds: [em.err("Bot non configuré.")], flags: MessageFlags.Ephemeral }); return; }
        const exempt: string[] = parseJson(cfg.automodExempt, []);
        const idx = exempt.indexOf(role.id);
        if (idx >= 0) {
          exempt.splice(idx, 1);
          await db.config.updateMany({ data: { automodExempt: JSON.stringify(exempt) } });
          await i.reply({ embeds: [em.ok(`✅ ${role} **retiré** des exemptions automod.`)] , flags: MessageFlags.Ephemeral });
        } else {
          exempt.push(role.id);
          await db.config.updateMany({ data: { automodExempt: JSON.stringify(exempt) } });
          await i.reply({ embeds: [em.ok(`✅ ${role} **ajouté** aux exemptions automod.`)] , flags: MessageFlags.Ephemeral });
        }
        return;
      }
    }
  },

  async autocomplete(i) {
    const focused = i.options.getFocused().toLowerCase();
    const sub     = i.options.getSubcommand();

    // Autocomplete panels de tickets
    const ticketSubs = ["deploy","redeploy","formulaire","roles","category","transcripts","forum-commandes","autoclose","maxperuser","nameformat","toggle","delete","stats"];
    if (ticketSubs.includes(sub)) {
      const panels = await db.ticketPanel.findMany({ take: 25 });
      await i.respond(
        panels
          .filter(p => p.name.toLowerCase().includes(focused) || p.id.startsWith(focused))
          .map(p => ({ name: `${p.isActive?"✅":"❌"} ${p.name} (${p.id.slice(0,8)})`, value: p.id.slice(0,8) }))
      );
    }
  },
} satisfies Command;

function formatDur(ms: number): string {
  const s = Math.floor(ms/1000), m = Math.floor(s/60), h = Math.floor(m/60);
  if (h > 0) return `${h}h ${m%60}min`;
  if (m > 0) return `${m}min`;
  return `${s}s`;
}
