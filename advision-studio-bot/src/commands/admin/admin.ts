import { MessageFlags, SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { db, getCachedConfig } from "../../services/database.js";
import { em, COLORS } from "../../utils/helpers.js";
import { getSettings } from "../../studio/settings.js";
import { installAllEmojis } from "../../studio/emojis.js";

export default {
  data: new SlashCommandBuilder()
    .setName("admin")
    .setDescription("👑 Commandes d'administration")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)

    // ── Commandes personnalisées ──────────────────────────────────────────────
    .addSubcommandGroup(g => g.setName("cmd").setDescription("💬 Commandes personnalisées")
      .addSubcommand(s => s.setName("add").setDescription("Créer/modifier une commande")
        .addStringOption(o => o.setName("nom").setDescription("Nom (sans préfixe)").setRequired(true))
        .addStringOption(o => o.setName("reponse").setDescription("Réponse").setRequired(true))
        .addBooleanOption(o => o.setName("embed").setDescription("Répondre en embed ?"))
        .addStringOption(o => o.setName("titre").setDescription("Titre de l'embed")))
      .addSubcommand(s => s.setName("remove").setDescription("Supprimer une commande")
        .addStringOption(o => o.setName("nom").setDescription("Nom").setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName("list").setDescription("Lister les commandes")))

    // ── Config serveur ────────────────────────────────────────────────────────
    .addSubcommandGroup(g => g.setName("serveur").setDescription("🏠 Configuration serveur")
      .addSubcommand(s => s.setName("counting").setDescription("Salon de comptage")
        .addChannelOption(o => o.setName("salon").setDescription("Salon (vide = désactiver)")))
      .addSubcommand(s => s.setName("suggestions").setDescription("Salon de suggestions")
        .addChannelOption(o => o.setName("salon").setDescription("Salon (vide = désactiver)")))
      .addSubcommand(s => s.setName("stats").setDescription("Statistiques du bot"))
      .addSubcommand(s => s.setName("emojis").setDescription("Installer d'un coup tout le jeu d'emojis AdVision (blanc sur noir)")
        .addBooleanOption(o => o.setName("simulation").setDescription("Voir ce qui serait installé, sans rien téléverser"))))

    // ── AdVision Studio ───────────────────────────────────────────────────────
    .addSubcommandGroup(g => g.setName("studio").setDescription("🎬 Suivi AdVision Studio")
      .addSubcommand(s => s.setName("resume").setDescription("Résumé des demandes, projets et avis"))
      .addSubcommand(s => s.setName("dashboard").setDescription("Lien du panel d'administration (site)"))),

  async execute(i, _client) {
    const group = i.options.getSubcommandGroup(true);
    const sub   = i.options.getSubcommand(true);
    const cfg   = await getCachedConfig();

    // ── EMOJIS : installation du jeu complet d'un coup (emojis d'application du bot) ──
    if (group === "serveur" && sub === "emojis") {
      if (!i.memberPermissions?.has(PermissionFlagsBits.Administrator)) { await i.reply({ embeds: [em.err("Réservé aux administrateurs.")], flags: MessageFlags.Ephemeral }); return; }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const dry = i.options.getBoolean("simulation") ?? false;
      try {
        const r = await installAllEmojis(_client, { dryRun: dry });
        await i.editReply({ embeds: [em.info(dry ? "Simulation — rien n'a été téléversé" : "Emojis AdVision installés",
          `**${r.created.length}** ${dry ? "à installer" : "installés"} · **${r.existing.length}** déjà présents · **${r.failed.length}** en erreur · ${r.total} au total.\n` +
          (r.failed.length ? `\nErreurs : ${r.failed.slice(0, 5).map(f => `\`${f.name}\` (${f.error})`).join(", ")}\n` : "") +
          (dry ? "\nRelancez sans « simulation » pour les téléverser." : "\nIls sont actifs immédiatement dans tous les serveurs où le bot est présent."))] });
      } catch (err) { await i.editReply({ embeds: [em.err("Installation impossible : " + (err instanceof Error ? err.message.slice(0, 200) : "erreur inconnue"))] }); }
      return;
    }

    // ── STUDIO ───────────────────────────────────────────────────────────────
    if (group === "studio") {
      if (sub === "dashboard") {
        // Le dashboard hébergé par le bot n'existe plus : l'administration se fait dans le panel Admin du SITE.
        const site = ((await getSettings().catch(() => null))?.siteUrl ?? "").replace(/\/$/, "");
        await i.reply({
          embeds: [em.info("🎬 Administration AdVision Studio", site
            ? `${site}/#/admin\n\nConnexion avec le mot de passe défini dans \`ADMIN_PASSWORD\`.`
            : "Ouvrez votre site puis `/#/admin` (ex. `https://votre-site.netlify.app/#/admin`).\nAstuce : renseignez l'URL du site dans Admin → Réglages pour qu'elle s'affiche ici.")],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (sub === "resume") {
        const [dNew, dTotal, pActive, pDone, ticketsOpen, avisPending] = await Promise.all([
          db.demande.count({ where: { archived: false, statut: "nouvelle" } }),
          db.demande.count({ where: { archived: false } }),
          db.projet.count({ where: { archived: false, statut: { notIn: ["termine", "annule"] } } }),
          db.projet.count({ where: { archived: false, statut: "termine" } }),
          db.ticket.count({ where: { status: { in: ["open", "claimed", "in_progress"] } } }),
          db.avis.count({ where: { status: "pending" } }),
        ]);
        await i.reply({
          embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("🎬 AdVision Studio — Résumé")
            .addFields(
              { name: "📥 Demandes", value: `${dNew} nouvelle(s) · ${dTotal} au total`, inline: true },
              { name: "🎞️ Projets", value: `${pActive} actif(s) · ${pDone} terminé(s)`, inline: true },
              { name: "🎫 Tickets ouverts", value: String(ticketsOpen), inline: true },
              { name: "⭐ Avis à modérer", value: String(avisPending), inline: true },
            ).setFooter({ text: "Données réelles de la base — 0 si rien n'est enregistré" }).setTimestamp()],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    }

    // ── CMD ──────────────────────────────────────────────────────────────────
    if (group === "cmd") {
      if (sub === "add") {
        const name    = i.options.getString("nom", true).toLowerCase().replace(/\s+/g, "-");
        const reponse = i.options.getString("reponse", true);
        const embed   = i.options.getBoolean("embed") ?? false;
        const titre   = i.options.getString("titre");
        await db.customCommand.upsert({
          where:  { name },
          create: { name, response: reponse, embedEnabled: embed, embedTitle: titre },
          update: { response: reponse, embedEnabled: embed, embedTitle: titre },
        });
        await i.reply({ embeds: [em.ok(`Commande \`${cfg?.prefix ?? "!"}${name}\` créée.`)], flags: MessageFlags.Ephemeral });
        return;
      }
      if (sub === "remove") {
        const name = i.options.getString("nom", true);
        const del  = await db.customCommand.deleteMany({ where: { name } });
        if (del.count === 0) { await i.reply({ embeds: [em.err("Commande introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await i.reply({ embeds: [em.ok(`Commande \`${name}\` supprimée.`)], flags: MessageFlags.Ephemeral });
        return;
      }
      if (sub === "list") {
        const cmds = await db.customCommand.findMany({ where: { isActive: true } });
        await i.reply({
          embeds: [new EmbedBuilder().setColor(COLORS.blue).setTitle("💬 Commandes personnalisées")
            .setDescription(cmds.length > 0
              ? cmds.map(c => `\`${cfg?.prefix ?? "!"}${c.name}\` · **${c.usageCount}** utilisations`).join("\n")
              : "Aucune commande.")],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    }

    // ── SERVEUR ──────────────────────────────────────────────────────────────
    if (group === "serveur") {
      if (sub === "counting") {
        const salon = i.options.getChannel("salon");
        await db.config.updateMany({ data: { countingChannel: salon?.id ?? null, countingCurrent: 0, countingRecord: 0 } });
        await i.reply({ embeds: [em.ok(salon ? `Salon de comptage : ${salon}` : "Comptage désactivé.")], flags: MessageFlags.Ephemeral });
        return;
      }
      if (sub === "suggestions") {
        const salon = i.options.getChannel("salon");
        await db.config.updateMany({ data: { suggestionChannel: salon?.id ?? null } });
        await i.reply({ embeds: [em.ok(salon ? `Salon de suggestions : ${salon}` : "Suggestions désactivées.")], flags: MessageFlags.Ephemeral });
        return;
      }
      if (sub === "stats") {
        const [tickets, ticketsOuverts, infractions, cmdsCount, avisCount, giveawaysActifs] = await Promise.all([
          db.ticket.count(),
          db.ticket.count({ where: { status: { not: "closed" } } }),
          db.infraction.count({ where: { active: true } }),
          db.customCommand.count({ where: { isActive: true } }),
          db.avis.count(),
          db.giveaway.count({ where: { isActive: true } }),
        ]);
        await i.reply({
          embeds: [new EmbedBuilder()
            .setColor(COLORS.green)
            .setTitle("📊 Statistiques — AdVision Studio")
            .addFields(
              { name: "🎫 Tickets total",       value: String(tickets),         inline: true },
              { name: "🟢 Tickets ouverts",     value: String(ticketsOuverts),  inline: true },
              { name: "🛡️ Sanctions actives",   value: String(infractions),     inline: true },
              { name: "💬 Cmd. custom",          value: String(cmdsCount),       inline: true },
              { name: "⭐ Avis reçus",           value: String(avisCount),       inline: true },
              { name: "🎉 Giveaways actifs",     value: String(giveawaysActifs), inline: true },
            )
            .setFooter({ text: "AdVision Studio" })
            .setTimestamp()],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    }
  },

  async autocomplete(i) {
    if (i.options.getSubcommandGroup() === "cmd" && i.options.getSubcommand() === "remove") {
      const val  = i.options.getFocused().toLowerCase();
      const cmds = await db.customCommand.findMany({ take: 25 });
      await i.respond(cmds.filter(c => c.name.includes(val)).map(c => ({ name: c.name, value: c.name })));
    }
  },
} satisfies Command;
