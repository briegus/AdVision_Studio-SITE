// ═══════════════════════════════════════════════════════════════════════════════
// /avis — Donner son avis (tout le monde) + modération (staff)
// Les avis arrivent en attente de modération ; seuls les avis APPROUVÉS sont visibles
// sur le site et dans le salon public. Le staff ne peut ni créer ni modifier un avis.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  EmbedBuilder, MessageFlags, SlashCommandBuilder,
  type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember,
} from "discord.js";
import type { Command } from "../../client/BotClient.js";
import type { BotClient } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS, isStaffMember } from "../../utils/helpers.js";
import { moderateAvis, type AvisAction } from "../../tickets/avis.js";
import { logAudit } from "../../studio/notify.js";
import { notifyStudio } from "../../studio/notify.js";

const label = (a: { note: number; commentaire: string | null }) =>
  `${"⭐".repeat(a.note)} — ${(a.commentaire ?? "(sans commentaire)").replace(/\s+/g, " ")}`.slice(0, 100);
const STATUS_ICON: Record<string, string> = { pending: "🕓", approved: "🟢", rejected: "🔴" };

const avisOpt = (o: import("discord.js").SlashCommandStringOption) => o.setName("avis").setDescription("Avis").setRequired(true).setAutocomplete(true);

export default {
  data: new SlashCommandBuilder()
    .setName("avis")
    .setDescription("⭐ Donner un avis sur AdVision Studio (ou modérer les avis)")
    .addSubcommand(s => s.setName("donner").setDescription("Transmettre un avis à l'équipe (publié après vérification)")
      .addIntegerOption(o => o.setName("note").setDescription("Note de 1 à 5").setRequired(true).setMinValue(1).setMaxValue(5))
      .addStringOption(o => o.setName("commentaire").setDescription("Votre commentaire").setRequired(true).setMinLength(5).setMaxLength(400)))
    .addSubcommand(s => s.setName("moderer").setDescription("[Staff] Panel de modération : avis en attente"))
    .addSubcommand(s => s.setName("liste").setDescription("[Staff] Derniers avis et leur statut"))
    .addSubcommand(s => s.setName("approuver").setDescription("[Staff] Approuver et publier un avis").addStringOption(avisOpt))
    .addSubcommand(s => s.setName("refuser").setDescription("[Staff] Refuser un avis").addStringOption(avisOpt))
    .addSubcommand(s => s.setName("depublier").setDescription("[Staff] Retirer un avis de la publication").addStringOption(avisOpt))
    .addSubcommand(s => s.setName("vedette").setDescription("[Staff] Mettre en avant / retirer la mise en avant").addStringOption(avisOpt))
    .addSubcommand(s => s.setName("masquer").setDescription("[Staff] Masquer / réafficher sur le site").addStringOption(avisOpt)),

  async execute(i: ChatInputCommandInteraction, client: BotClient) {
    const sub = i.options.getSubcommand();

    if (sub === "donner") {
      const pending = await db.avis.count({ where: { userId: i.user.id, status: "pending" } });
      if (pending >= 1) { await i.reply({ embeds: [em.warn("Tu as déjà un avis en attente de vérification. Merci de patienter !")], flags: MessageFlags.Ephemeral }); return; }
      const note = i.options.getInteger("note", true);
      const commentaire = i.options.getString("commentaire", true);
      try {
        const a = await db.avis.create({ data: { ticketId: `cmd-${i.user.id}-${Date.now()}`, userId: i.user.id, note, commentaire, status: "pending" } });
        await logAudit({ action: "avis.soumis", objetType: "avis", objetId: a.id, auteur: i.user.id, details: `${note}/5 via /avis` });
        await notifyStudio(client, "avis", {
          title: `⭐ Nouvel avis à modérer — ${"⭐".repeat(note)}${"☆".repeat(5 - note)}`, description: `Par <@${i.user.id}> (via /avis donner)`,
          fields: [{ name: "Commentaire", value: commentaire.slice(0, 900), inline: false }], dedupeKey: a.id,
        });
        await i.reply({ embeds: [em.ok("Merci pour ton avis ! Il sera publié après vérification par l'équipe. 🙏")], flags: MessageFlags.Ephemeral });
      } catch (e) {
        console.error("[AVIS donner]", e);
        await i.reply({ embeds: [em.err("Ton avis n'a pas pu être enregistré. Réessaie plus tard.")], flags: MessageFlags.Ephemeral });
      }
      return;
    }

    // ── Sous-commandes staff (vérification côté serveur) ──
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
      await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
      return;
    }
    if (sub === "moderer") { const { avisModerate } = await import("../../studio/panels/router.js"); await avisModerate(i); return; }
    if (sub === "liste") {
      const rows = await db.avis.findMany({ orderBy: { createdAt: "desc" }, take: 15 });
      await i.reply({
        embeds: [new EmbedBuilder().setColor(COLORS.blue).setTitle("⭐ Avis clients")
          .setDescription(rows.length ? rows.map(a => `${STATUS_ICON[a.status] ?? "▫️"} ${a.featured ? "🌟" : ""}${a.hidden ? "⚫" : ""} ${label(a)}`).join("\n") : "Aucun avis pour le moment.")
          .setFooter({ text: "🕓 en attente · 🟢 approuvé · 🔴 refusé · 🌟 vedette · ⚫ masqué" })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const id = i.options.getString("avis", true);
    const found = await db.avis.findUnique({ where: { id } });
    if (!found) { await i.reply({ embeds: [em.err("Avis introuvable.")], flags: MessageFlags.Ephemeral }); return; }
    const map: Record<string, AvisAction> = {
      approuver: "approve", refuser: "reject", depublier: "unpublish",
      vedette: found.featured ? "unfeature" : "feature", masquer: found.hidden ? "show" : "hide",
    };
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await moderateAvis(client, id, map[sub]!, i.user.id);
      const extra = r.publishedOnDiscord === false ? " ⚠️ Publication dans le salon avis refusée par Discord (vérifie les permissions du bot)." : "";
      await i.editReply({ embeds: [em.ok(`Avis mis à jour (${map[sub]}).${extra}`)] });
    } catch (e) {
      await i.editReply({ embeds: [em.err(e instanceof Error ? e.message : "Action impossible.")] });
    }
  },

  async autocomplete(i: AutocompleteInteraction) {
    if (!(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) { await i.respond([]); return; }
    const q = i.options.getFocused().toLowerCase();
    const rows = await db.avis.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    await i.respond(rows.filter(a => label(a).toLowerCase().includes(q)).slice(0, 25).map(a => ({ name: `${STATUS_ICON[a.status] ?? ""} ${label(a)}`.slice(0, 100), value: a.id })));
  },
} as unknown as Command;
