import { MessageFlags, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { COLORS } from "../../utils/helpers.js";

const CATS = [
  { v: "advision",   i: "🎬",  l: "AdVision Studio", cmds: [
    "/services",         "Découvrir les services",
    "/prestations",      "Prestations actuellement proposées",
    "/projet",           "Commencer une demande de projet",
    "/ticket ouvrir",    "Ouvrir un ticket",
    "/avis donner",      "Transmettre un avis (publié après vérification)",
    "/assistant",        "Poser une question à l'assistant",
    "/status",           "État du bot (équipe)",
    "/panel …",          "Publier / actualiser les panels (administrateurs)",
    "/avis moderer",     "Modérer les avis en attente (équipe)",
    "/realisation · /annonce", "Contenus du site (équipe)",
    "/admin studio …",   "Résumé d'activité et lien du panel admin (admin)",
  ]},
  { v: "setup",      i: "⚙️",  l: "Configuration", cmds: [
    "/setup",             "Panneau de configuration interactif",
    "/admin cmd add",     "Créer une commande personnalisée",
    "/admin serveur stats","Statistiques du bot",
    "/panel statut",      "État de chaque panel : en place, absent ou défectueux",
    "/panel tout",        "Publier ou réparer tous les panels d'un coup",
  ]},
  { v: "demandes",   i: "📦",  l: "Demandes clients", cmds: [
    "/statut prestation prise_en_charge", "Prendre en charge une demande",
    "/statut prestation en_cours",        "Passer une demande en cours de réalisation",
    "/statut prestation terminee",        "Marquer une prestation comme terminée",
    "/statut prestation refusee",         "Refuser une demande",
    "/statut partenariat accepte",        "Accepter un partenariat",
    "/statut partenariat refuse",         "Refuser un partenariat",
    "/statut ticket demander_fermeture",  "Demander au client de fermer son ticket",
  ]},
  { v: "staff",      i: "👔",  l: "Staff & grades", cmds: [
    "/promotion donner",        "Attribuer un grade à un membre du staff",
    "/promotion retirer",       "Rétrograder ou retirer le grade d'un membre",
    "/promotion voir",          "Voir le dossier d'un membre",
    "/promotion liste",         "Voir les promotions récentes",
    "/promotion licencier",     "Retirer un membre du staff",
    "/moi",                     "Voir son dashboard staff",
    "/service panel",           "Poster le panel de prise de service",
    "/service actifs",          "Voir qui est en service actuellement",
    "/absence panel",           "Poster le panel de déclaration d'absence",
    "/absence liste",           "Voir les absences en cours",
    "/absence terminer",        "Marquer une absence comme terminée",
  ]},
  { v: "tickets",    i: "🎫",  l: "Tickets", cmds: [
    "/ticket list",             "Lister les tickets ouverts",
    "/panel deploy",            "Déployer le panel tickets",
  ]},
  { v: "moderation", i: "🛡️", l: "Modération", cmds: [
    "/mod sanctions ban",       "Bannir un membre",
    "/mod sanctions tempban",   "Bannir temporairement",
    "/mod sanctions kick",      "Expulser un membre",
    "/mod sanctions mute",      "Mettre en timeout",
    "/mod sanctions unmute",    "Retirer le timeout",
    "/mod avertissements warn", "Avertir un membre",
    "/mod avertissements infractions", "Voir l'historique des sanctions",
    "/mod salon clear",         "Supprimer des messages",
    "/mod salon lock",          "Verrouiller un salon",
    "/mod salon unlock",        "Déverrouiller un salon",
    "/mod sanctions unban",     "Débannir un membre",
  ]},
  { v: "utility",    i: "🔧",  l: "Utilitaires", cmds: [
    "/sondage",              "Créer un sondage avec boutons",
    "/util outils announce", "Poster une annonce stylée",
    "/util outils remind",   "Créer un rappel",
    "/util animation giveaway", "Lancer un giveaway",
    "/util outils afk",      "Mode AFK",
    "/util outils sticky",   "Message collant dans un salon",
    "/util infos userinfo",  "Informations sur un membre",
    "/util infos serverinfo","Informations sur le serveur",
    "/util infos avatar",    "Voir l'avatar d'un membre",
  ]},
] as const;

export default {
  data: new SlashCommandBuilder()
    .setName("aide")
    .setDescription("❓ Aide — toutes les commandes d'AdVision Studio Assistant")
    .addStringOption(o => o.setName("categorie").setDescription("Catégorie").setAutocomplete(true)),

  async execute(i) {
    const catKey = i.options.getString("categorie");
    const cat    = catKey ? CATS.find(c => c.v === catKey) : null;

    if (cat) {
      const pairs: string[] = [];
      for (let j = 0; j < cat.cmds.length; j += 2) {
        pairs.push(`\`${cat.cmds[j]}\`\n> ${cat.cmds[j + 1]}`);
      }
      await i.reply({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`${cat.i}  ${cat.l}`)
          .setDescription(pairs.join("\n\n"))
          .setFooter({ text: "AdVision Studio • /aide pour le menu" })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Menu principal
    const embed = new EmbedBuilder()
      .setColor(COLORS.green)
      .setTitle("🎬 AdVision Studio Assistant — Aide")
      .setDescription(
        "Voici toutes les catégories de commandes disponibles.\n\n" +
        CATS.map(c => {
          const count = Math.floor(c.cmds.length / 2);
          return `${c.i}  **${c.l}** — ${count} commande(s)`;
        }).join("\n")
      )
      .addFields(
        { name: "🚀 Démarrer",       value: "`/setup` pour tout configurer",        inline: true },
        { name: "🎫 Tickets",         value: "`/panel deploy` pour poster le panel", inline: true },
        { name: "📦 Demandes",       value: "`/statut prestation` pour suivre une demande", inline: true },
      )
      .setFooter({ text: "Sélectionnez une catégorie ↓ • AdVision Studio" })
      .setTimestamp();

    const select = new StringSelectMenuBuilder()
      .setCustomId("aide:select")
      .setPlaceholder("📋  Choisir une catégorie…")
      .addOptions(CATS.map(c => ({
        label:       c.l,
        value:       c.v,
        emoji:       c.i,
        description: `${Math.floor(c.cmds.length / 2)} commande(s)`,
      })));

    await i.reply({
      embeds:     [embed],
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)],
      flags:      MessageFlags.Ephemeral,
    });
  },

  async autocomplete(i) {
    const val = i.options.getFocused().toLowerCase();
    await i.respond(
      CATS.filter(c => c.l.toLowerCase().includes(val) || c.v.includes(val))
          .map(c => ({ name: `${c.i} ${c.l}`, value: c.v }))
    );
  },
} as unknown as Command;
