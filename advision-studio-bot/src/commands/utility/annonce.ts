// ═══════════════════════════════════════════════════════════════════════════════
// /annonce — Annonces officielles AdVision Studio (Discord + site officiel)
// Publie un embed dans le salon annonces ET l'enregistre pour GET /api/public/annonces.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  ActionRowBuilder, ChannelType, EmbedBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
  type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember, type TextChannel,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import type { BotClient } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { getSettings } from "../../studio/settings.js";
import { em, COLORS, BOT_LOGO, isStaffMember } from "../../utils/helpers.js";
import { channelNameMatches, isTextLikeType } from "../../utils/channelName.js";
import { CHANNEL_KEYWORDS } from "../../studio/channelRegistry.js";
import { activeTemplates, getTemplate } from "../../studio/annonceTemplates.js";

/** Options de /annonce modele, conservées quelques minutes le temps de remplir le formulaire (le customId d'un modal est limité à 100 caractères). */
const pendingModel = new Map<string, { lien: string | null; image: string | null; ping: string | null; exp: number }>();
export function takePendingModel(userId: string) { const v = pendingModel.get(userId); pendingModel.delete(userId); return v && v.exp > Date.now() ? v : null; }
/** Mention @everyone / @here : réservée à ceux qui peuvent gérer le serveur (avant : tout membre de l'équipe). */
export const canMentionAll = (i: { memberPermissions: { has(p: bigint): boolean } | null }): boolean =>
  !!i.memberPermissions?.has(PermissionFlagsBits.MentionEveryone) || !!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || !!i.memberPermissions?.has(PermissionFlagsBits.Administrator);

const CATS = {
  annonce:   { label: "Annonce",   emoji: "📢" },
  nouveaute: { label: "Nouveauté", emoji: "✨" },
  offre:     { label: "Offre",     emoji: "🎁" },
  info:      { label: "Info",      emoji: "ℹ️" },
} as const;
type CatKey = keyof typeof CATS;
const isHttps = (u: string | null): u is string => !!u && /^https:\/\/\S+$/i.test(u);

export default {
  data: new SlashCommandBuilder()
    .setName("annonce")
    .setDescription("📢 Publier / gérer les annonces (Discord + site)")
    .addSubcommand(s => s.setName("publier").setDescription("Publier une annonce officielle")
      .addStringOption(o => o.setName("titre").setDescription("Titre").setRequired(true).setMaxLength(120))
      .addStringOption(o => o.setName("contenu").setDescription("Contenu de l'annonce").setRequired(true).setMaxLength(1500))
      .addStringOption(o => o.setName("categorie").setDescription("Catégorie").addChoices(
        { name: "Annonce", value: "annonce" }, { name: "Nouveauté", value: "nouveaute" },
        { name: "Offre", value: "offre" }, { name: "Info", value: "info" }))
      .addStringOption(o => o.setName("image").setDescription("Lien https d'une image (optionnel)"))
      .addStringOption(o => o.setName("lien").setDescription("Lien https d'un bouton « En savoir plus » (optionnel)"))
      .addBooleanOption(o => o.setName("epingler").setDescription("Épingler en haut sur le site"))
      .addStringOption(o => o.setName("ping").setDescription("Mentionner le serveur").addChoices(
        { name: "@everyone", value: "everyone" }, { name: "@here", value: "here" })))
    .addSubcommand(s => s.setName("modele").setDescription("Publier à partir d'un modèle rédigé (aperçu avant envoi)")
      .addStringOption(o => o.setName("modele").setDescription("Modèle").setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName("lien").setDescription("Lien https vers la page d'origine (bouton)"))
      .addStringOption(o => o.setName("image").setDescription("Lien https d'une bannière (optionnel)"))
      .addStringOption(o => o.setName("ping").setDescription("Mentionner le serveur (direction uniquement)").addChoices(
        { name: "@everyone", value: "everyone" }, { name: "@here", value: "here" })))
    .addSubcommand(s => s.setName("liste").setDescription("Lister les annonces récentes"))
    .addSubcommand(s => s.setName("epingler").setDescription("Épingler / désépingler sur le site")
      .addStringOption(o => o.setName("id").setDescription("Annonce").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName("supprimer").setDescription("Supprimer une annonce (site + message Discord)")
      .addStringOption(o => o.setName("id").setDescription("Annonce").setRequired(true).setAutocomplete(true))),

  async execute(i: ChatInputCommandInteraction, client: BotClient) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
      await i.reply({ embeds: [em.err("Commande réservée à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const sub   = i.options.getSubcommand();
    const guild = (client.guilds.cache.get(process.env["DISCORD_GUILD_ID"] ?? "") ?? client.guilds.cache.first());
    const chosenId = (await getSettings()).annoncesChannelId;
    const chosen = chosenId ? await client.channels.fetch(chosenId).catch(() => null) : null;
    const annCh = (chosen && isTextLikeType(chosen.type) ? chosen as TextChannel : null)
      ?? guild?.channels.cache.find(c => isTextLikeType(c.type) && channelNameMatches(c.name, ...CHANNEL_KEYWORDS.annonces)) as TextChannel | undefined;

    if (sub === "publier") {
      const image = i.options.getString("image");
      const lien  = i.options.getString("lien");
      if ((image && !isHttps(image)) || (lien && !isHttps(lien))) {
        await i.reply({ embeds: [em.err("Les liens doivent commencer par `https://`.")], flags: MessageFlags.Ephemeral });
        return;
      }
      if (i.options.getString("ping") && !canMentionAll(i)) {
        await i.reply({ embeds: [em.err("Les mentions @everyone / @here sont réservées à la direction (permission de gérer le serveur).")], flags: MessageFlags.Ephemeral });
        return;
      }
      const cat = (i.options.getString("categorie") ?? "annonce") as CatKey;
      const a = await db.annonce.create({
        data: {
          titre: i.options.getString("titre", true), contenu: i.options.getString("contenu", true),
          categorie: cat, imageUrl: image, lien, pinned: i.options.getBoolean("epingler") ?? false, authorId: i.user.id,
        },
      });
      let posted = false;
      if (annCh) {
        const e = new EmbedBuilder().setColor(COLORS.green)
          .setAuthor({ name: `${CATS[cat].emoji} AdVision Studio — ${CATS[cat].label}`, iconURL: BOT_LOGO })
          .setTitle(a.titre).setDescription(a.contenu)
          .setFooter({ text: "AdVision Studio • Your story, edited. Your community, built." }).setTimestamp();
        if (image) e.setImage(image);
        if (lien) e.addFields({ name: "🔗 En savoir plus", value: lien });
        const ping = i.options.getString("ping");
        const msg = await annCh.send({
          content: ping ? `@${ping}` : undefined, embeds: [e],
          allowedMentions: ping ? { parse: [ping as "everyone"] } : { parse: [] },
        }).catch(() => null);
        if (msg) { posted = true; await db.annonce.update({ where: { id: a.id }, data: { messageId: msg.id } }); }
      }
      await i.reply({
        embeds: [em.ok(`Annonce **${a.titre}** enregistrée (visible sur le site).${posted ? " Publiée dans le salon annonces." : " ⚠️ Salon annonces introuvable : non postée sur Discord."}`)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === "modele") {
      const tpl = getTemplate(i.options.getString("modele", true));
      const image = i.options.getString("image"), lien = i.options.getString("lien"), ping = i.options.getString("ping");
      if (!tpl || tpl.archived) { await i.reply({ embeds: [em.err("Modèle introuvable.")], flags: MessageFlags.Ephemeral }); return; }
      if ((image && !isHttps(image)) || (lien && !isHttps(lien))) { await i.reply({ embeds: [em.err("Les liens doivent commencer par `https://`.")], flags: MessageFlags.Ephemeral }); return; }
      if (ping && !canMentionAll(i)) { await i.reply({ embeds: [em.err("Les mentions @everyone / @here sont réservées à la direction.")], flags: MessageFlags.Ephemeral }); return; }
      pendingModel.set(i.user.id, { lien, image, ping, exp: Date.now() + 15 * 60_000 });
      // Discord limite un formulaire à 5 champs : les 5 premiers (les champs obligatoires sont toujours dans ces 5, vérifié par test)
      const fields = tpl.fields.filter(x => x.key !== "signature").slice(0, 5);
      const modal = new ModalBuilder().setCustomId(`annmodel:${tpl.key}`).setTitle(tpl.categorie.slice(0, 45));
      for (const x of fields) modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId(x.key).setLabel(x.label.slice(0, 45)).setRequired(x.required).setMaxLength(1000)
          .setStyle(x.example.length > 80 || x.key === "details" || x.key === "points" ? TextInputStyle.Paragraph : TextInputStyle.Short)
          .setPlaceholder(x.example.slice(0, 100))));
      await i.showModal(modal);
      return;
    }

    if (sub === "liste") {
      const rows = await db.annonce.findMany({ where: { origine: "classique", idExterne: null }, orderBy: [{ pinned: "desc" }, { createdAt: "desc" }], take: 20 });   // les actualités synchronisées avec un site se gèrent depuis le site
      await i.reply({
        embeds: [new EmbedBuilder().setColor(COLORS.blue).setTitle("📢 Annonces")
          .setDescription(rows.length ? rows.map(a => `${a.pinned ? "📌" : "▫️"} ${CATS[a.categorie as CatKey]?.emoji ?? "📢"} **${a.titre}**`).join("\n") : "Aucune annonce pour le moment.")],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const id = i.options.getString("id", true);
    const a  = await db.annonce.findFirst({ where: { id, ...{ origine: "classique", idExterne: null } } });
    if (!a) { await i.reply({ embeds: [em.err("Annonce introuvable.")], flags: MessageFlags.Ephemeral }); return; }

    if (sub === "epingler") {
      await db.annonce.update({ where: { id }, data: { pinned: !a.pinned } });
      await i.reply({ embeds: [em.ok(`**${a.titre}** : ${a.pinned ? "désépinglée" : "épinglée"} sur le site.`)], flags: MessageFlags.Ephemeral });
    } else if (sub === "supprimer") {
      if (a.messageId && annCh) await annCh.messages.delete(a.messageId).catch(() => {});
      await db.annonce.delete({ where: { id } });
      await i.reply({ embeds: [em.ok(`**${a.titre}** supprimée.`)], flags: MessageFlags.Ephemeral });
    }
  },

  async autocomplete(i: AutocompleteInteraction) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) { await i.respond([]); return; }
    const q = i.options.getFocused().toLowerCase();
    if (i.options.getFocused(true).name === "modele") {
      await i.respond(activeTemplates().filter(t => t.categorie.toLowerCase().includes(q)).slice(0, 25).map(t => ({ name: `${t.recommended ? "★ " : ""}${t.categorie}`.slice(0, 100), value: t.key })));
      return;
    }
    const rows = await db.annonce.findMany({ where: { origine: "classique", idExterne: null }, orderBy: { createdAt: "desc" }, take: 50 });
    await i.respond(rows.filter(a => a.titre.toLowerCase().includes(q)).slice(0, 25).map(a => ({ name: a.titre.slice(0, 100), value: a.id })));
  },
} as unknown as Command;
