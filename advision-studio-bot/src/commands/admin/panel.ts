// ═══════════════════════════════════════════════════════════════════════════════
// /panel — Publication, actualisation et déplacement des panels AdVision Studio
// Republier ne crée JAMAIS de doublon : le message existant est modifié (ou déplacé si le salon change).
// ═══════════════════════════════════════════════════════════════════════════════
import { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import type { BotClient } from "../../client/BotClient.js";
import { db } from "../../services/database.js";
import { em, COLORS } from "../../utils/helpers.js";
import { PANEL_KEYS, PANEL_LABELS, publishPanel, type PanelKey } from "../../studio/panels/build.js";

const SUBS: Record<string, [PanelKey, string]> = {
  publier:     ["central", "Publier ou actualiser le panel central"],
  services:    ["services", "Publier ou actualiser le panel des services"],
  prestations: ["prestations", "Publier ou actualiser le catalogue des prestations"],
  tickets:     ["tickets", "Publier ou actualiser le panel des tickets"],
  avis:        ["avis", "Publier ou actualiser le panel des avis"],
  service:     ["service", "Publier ou actualiser le panel de prise de service (staff)"],
  absences:    ["absences", "Publier ou actualiser le panel des absences"],
};

const data = new SlashCommandBuilder().setName("panel").setDescription("Panels AdVision Studio (administration)").setDMPermission(false).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
for (const [name, [, desc]] of Object.entries(SUBS))
  data.addSubcommand(s => s.setName(name).setDescription(desc).addChannelOption(o => o.setName("salon").setDescription("Salon cible (défaut : salon déjà utilisé, sinon salon actuel)").addChannelTypes(ChannelType.GuildText)));
data.addSubcommand(s => s.setName("tout").setDescription("Publier ou actualiser TOUS les panels d'un coup (nouveaux panels : dans ce salon)"));
data.addSubcommand(s => s.setName("statut").setDescription("Voir quels panels sont publiés, et où"));

export default {
  data,
  async execute(i: ChatInputCommandInteraction, client: BotClient) {
    // Contrôle côté serveur, indépendamment des permissions affichées par Discord
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await i.reply({ embeds: [em.err("Commande réservée aux administrateurs.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const sub = i.options.getSubcommand();
    if (sub === "statut") {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const { adoptExistingPanels, inspectPanel } = await import("../../studio/panels/build.js");
      await adoptExistingPanels(client).catch(() => []);
      const states = Object.fromEntries(await Promise.all(PANEL_KEYS.map(async k => [k, await inspectPanel(client, k)] as const)));
      const rows = await db.studioPanel.findMany();
      const by = Object.fromEntries(rows.map(r => [r.key, r]));
      const names: Record<string, string> = { central: "publier", services: "services", prestations: "prestations", tickets: "tickets", avis: "avis", service: "service", absences: "absences" };
      const missing = PANEL_KEYS.filter(k => states[k]!.health !== "ok");
      await i.editReply({
        embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("Panels AdVision Studio")
          .setDescription(PANEL_KEYS.map(k => {
            const st = states[k]!;
            if (st.health === "ok") return `✅ **${PANEL_LABELS[k]}** — <#${st.channelId}> *(actualisé <t:${Math.floor(by[k]!.updatedAt.getTime() / 1000)}:R>)*`;
            if (st.health === "broken") return `⚠️ **${PANEL_LABELS[k]}** — défectueux : ${st.detail} → \`/panel ${names[k]}\``;
            return `❌ **${PANEL_LABELS[k]}** — absent → \`/panel ${names[k]}\``;
          }).join("\n"))
          .setFooter({ text: missing.length ? `${missing.length} panel(s) à publier ou réparer. /panel tout les traite d'un coup, /setup guide pas à pas.` : "Tous les panels sont en place." })],
      });
      return;
    }
    if (sub === "tout") {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const out: string[] = [];
      for (const key of PANEL_KEYS) {
        try {
          const known = await db.studioPanel.findUnique({ where: { key } });
          const r = await publishPanel(client, key, known?.channelId ?? i.channelId, i.user.id, i.channelId);
          out.push(`✅ ${PANEL_LABELS[key]} ${r.action} dans <#${r.channelId}>`);
        } catch (e) { out.push(`❌ ${PANEL_LABELS[key]} : ${e instanceof Error ? e.message : "erreur inconnue"}`); }
      }
      await i.editReply({ embeds: [new EmbedBuilder().setColor(COLORS.green).setTitle("Publication des panels").setDescription(out.join("\n").slice(0, 3900))
        .setFooter({ text: "Les panels déjà publiés sont mis à jour dans leur salon ; les autres sont publiés ici." })] });
      return;
    }
    const entry = SUBS[sub];
    if (!entry) { await i.reply({ embeds: [em.err("Sous-commande inconnue.")], flags: MessageFlags.Ephemeral }); return; }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const chosen = i.options.getChannel("salon")?.id ?? null;
      const known = await db.studioPanel.findUnique({ where: { key: entry[0] } });
      const r = await publishPanel(client, entry[0], chosen ?? known?.channelId ?? i.channelId, i.user.id, chosen ? null : i.channelId);
      await i.editReply({ embeds: [em.ok(`${PANEL_LABELS[entry[0]]} ${r.action} dans <#${r.channelId}>.`)] });
    } catch (e) {
      await i.editReply({ embeds: [em.err(`Publication impossible : ${e instanceof Error ? e.message : "erreur inconnue"} (vérifiez les permissions du bot : voir le salon, envoyer des messages, intégrer des liens).`)] });
    }
  },
} as unknown as Command;
