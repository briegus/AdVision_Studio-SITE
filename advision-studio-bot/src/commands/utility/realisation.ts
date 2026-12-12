// ═══════════════════════════════════════════════════════════════════════════════
// /realisation — Portfolio AdVision Studio (Discord + site officiel)
//
// Le staff ajoute ici de VRAIES réalisations. Elles sont stockées en base, publiées
// (optionnellement) dans le salon réalisations, et exposées au site via
// GET /api/public/realisations. Aucune donnée de démonstration n'est jamais créée.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  EmbedBuilder, MessageFlags, SlashCommandBuilder,
  type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import type { BotClient } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, isStaffMember } from "../../utils/helpers.js";
import { REALISATION_TYPES, REALISATION_TYPES_ACTIVE, TYPE_LABEL, isHttps, createRealisation, updateRealisation, deleteRealisation } from "../../studio/realisations.js";

export { REALISATION_TYPES, buildRealisationEmbed } from "../../studio/realisations.js";

async function requireStaff(i: ChatInputCommandInteraction): Promise<boolean> {
  const ok = await isStaffMember(i.member as GuildMember | null, i.memberPermissions);
  if (!ok) await i.reply({ embeds: [em.err("Commande réservée à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
  return ok;
}

export default {
  data: new SlashCommandBuilder()
    .setName("realisation")
    .setDescription("🎬 Gérer les réalisations affichées sur Discord et sur le site")
    .addSubcommand(s => s.setName("ajouter").setDescription("Ajouter une réalisation (réelle)")
      .addStringOption(o => o.setName("titre").setDescription("Titre de la réalisation").setRequired(true).setMaxLength(120))
      .addStringOption(o => o.setName("type").setDescription("Service concerné").setRequired(true)
        .addChoices(...REALISATION_TYPES_ACTIVE.map(t => ({ name: t.name, value: t.value }))))
      .addStringOption(o => o.setName("marque").setDescription("Marque ou client présenté (affichage public)").setMaxLength(120))
      .addStringOption(o => o.setName("description").setDescription("Description courte").setMaxLength(600))
      .addStringOption(o => o.setName("video").setDescription("Lien https de la vidéo (YouTube, Vimeo ou .mp4)"))
      .addStringOption(o => o.setName("image").setDescription("Lien https de la miniature / visuel"))
      .addStringOption(o => o.setName("format").setDescription("Format").addChoices(
        { name: "Vertical", value: "vertical" }, { name: "Horizontal", value: "horizontal" }, { name: "Carré", value: "carre" }))
      .addStringOption(o => o.setName("duree").setDescription("Durée (ex : 15 s)").setMaxLength(20))
      .addStringOption(o => o.setName("origine").setDescription("Démonstration interne ou projet réellement réalisé pour un client").addChoices(
        { name: "Démonstration interne", value: "demo" }, { name: "Projet client réel", value: "client" }))
      .addBooleanOption(o => o.setName("vedette").setDescription("Mettre en avant sur le site"))
      .addBooleanOption(o => o.setName("poster").setDescription("Poster aussi dans le salon réalisations (défaut : oui)")))
    .addSubcommand(s => s.setName("liste").setDescription("Lister les réalisations"))
    .addSubcommand(s => s.setName("vedette").setDescription("Mettre en avant / retirer de la mise en avant")
      .addStringOption(o => o.setName("id").setDescription("Réalisation").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName("visibilite").setDescription("Afficher / masquer sur le site")
      .addStringOption(o => o.setName("id").setDescription("Réalisation").setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName("retirer").setDescription("Supprimer définitivement une réalisation")
      .addStringOption(o => o.setName("id").setDescription("Réalisation").setRequired(true).setAutocomplete(true))),

  async execute(i: ChatInputCommandInteraction, client: BotClient) {
    if (!(await requireStaff(i))) return;
    // Discord impose 3 s pour répondre : créer un post de forum après un réveil de Neon peut les dépasser.
    // On accuse réception tout de suite (réponse privée), puis on répond via editReply.
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const sub = i.options.getSubcommand();

    if (sub === "ajouter") {
      const video = i.options.getString("video");
      const image = i.options.getString("image");
      if ((video && !isHttps(video)) || (image && !isHttps(image))) {
        await i.editReply({ embeds: [em.err("Les liens vidéo et image doivent commencer par `https://`.")] });
        return;
      }
      const { realisation: r, discord } = await createRealisation(client, {
        titre:       i.options.getString("titre", true),
        type:        i.options.getString("type", true),
        marque:      i.options.getString("marque"),
        description: i.options.getString("description"),
        videoUrl:    video,
        imageUrl:    image,
        format:      i.options.getString("format"),
        duree:       i.options.getString("duree"),
        origine:     i.options.getString("origine") ?? "demo",
        featured:    i.options.getBoolean("vedette") ?? false,
      }, { source: "discord", authorId: i.user.id, by: i.user.tag, postToDiscord: i.options.getBoolean("poster") ?? true });
      await i.editReply({
        embeds: [em.ok(`Réalisation **${r.titre}** ajoutée et visible sur le site.` + (discord === "posted" ? " Postée dans le salon réalisations." : discord === "failed" ? " ⚠️ Aucun salon réalisations accessible : non postée." : ""))],
      });
      return;
    }

    if (sub === "liste") {
      const rows = await db.realisation.findMany({ orderBy: [{ featured: "desc" }, { createdAt: "desc" }], take: 25 });
      await i.editReply({
        embeds: [new EmbedBuilder().setColor(COLORS.blue).setTitle("🎬 Réalisations")
          .setDescription(rows.length
            ? rows.map(r => `${r.featured ? "⭐" : "▫️"} ${r.published ? "🟢" : "⚫"} **${r.titre}** — ${TYPE_LABEL[r.type] ?? "Autre"}${r.marque ? ` · ${r.marque}` : ""}`).join("\n")
            : "Aucune réalisation enregistrée pour le moment.")
          .setFooter({ text: "⭐ en vedette · 🟢 visible · ⚫ masquée" })],
      });
      return;
    }

    const id = i.options.getString("id", true);
    const r  = await db.realisation.findUnique({ where: { id } });
    if (!r) { await i.editReply({ embeds: [em.err("Réalisation introuvable.")] }); return; }

    if (sub === "vedette") {
      await updateRealisation(client, id, { featured: !r.featured }, { by: i.user.tag });
      await i.editReply({ embeds: [em.ok(`**${r.titre}** : ${r.featured ? "retirée de" : "ajoutée à"} la mise en avant.`)] });
    } else if (sub === "visibilite") {
      await updateRealisation(client, id, { published: !r.published }, { by: i.user.tag, repost: true });
      await i.editReply({ embeds: [em.ok(`**${r.titre}** : ${r.published ? "masquée du" : "visible sur le"} site.`)] });
    } else if (sub === "retirer") {
      await deleteRealisation(client, id, i.user.tag);
      await i.editReply({ embeds: [em.ok(`**${r.titre}** supprimée.`)] });
    }
  },

  async autocomplete(i: AutocompleteInteraction) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) { await i.respond([]); return; }
    const q = i.options.getFocused().toLowerCase();
    const rows = await db.realisation.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    await i.respond(rows.filter(r => r.titre.toLowerCase().includes(q)).slice(0, 25)
      .map(r => ({ name: `${r.titre}`.slice(0, 100), value: r.id })));
  },
} as unknown as Command;
