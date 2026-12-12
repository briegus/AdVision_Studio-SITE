// /protection — Anti-spam / anti-raid : état RÉEL (réglages + permissions effectives du bot), activation, fin d'alerte raid
import { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type GuildMember } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import type { BotClient } from "../../client/BotClient.js";
import { db, invalidateConfigCache } from "../../services/database.js";
import { em, COLORS, isStaffMember } from "../../utils/helpers.js";
import { endRaidMode, protectionStatus } from "../../services/protectionRuntime.js";

const ok = (b: boolean) => (b ? "✅" : "❌");

export default {
  data: new SlashCommandBuilder()
    .setName("protection")
    .setDescription("🛡️ Anti-spam / anti-raid : état, activation, fin d'alerte (équipe)")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand(s => s.setName("statut").setDescription("Réglages et permissions réelles du bot"))
    .addSubcommand(s => s.setName("activer").setDescription("Active la modération automatique, l'anti-spam et l'anti-raid"))
    .addSubcommand(s => s.setName("fin-raid").setDescription("Termine le mode raid et lève les sourdines des suspects")),

  async execute(i, client: BotClient) {
    if (!i.guild || !(await isStaffMember(i.member as GuildMember | null, i.memberPermissions))) {
      await i.reply({ embeds: [em.err("Réservé à l'équipe AdVision Studio.")], flags: MessageFlags.Ephemeral });
      return;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const sub = i.options.getSubcommand();

    if (sub === "activer") {
      await db.config.updateMany({ data: { automodEnabled: true, antiSpam: true, antiRaid: true } });
      invalidateConfigCache();
      await i.editReply({ embeds: [em.ok("Modération automatique, **anti-spam** et **anti-raid** activés. Vérifiez avec `/protection statut`.")] });
      return;
    }

    if (sub === "fin-raid") {
      const r = await endRaidMode(i.guild, true);
      await i.editReply({ embeds: [em.ok(`Mode raid terminé — ${r.lifted}/${r.total} sourdine(s) levée(s).`)] });
      return;
    }

    const s = await protectionStatus(client, i.guild);
    const allPerms = s.perms.manageMessages && s.perms.moderateMembers && s.perms.kickMembers;
    const everythingOn = s.flags.automod && s.flags.antiSpam && s.flags.antiRaid;
    await i.editReply({ embeds: [new EmbedBuilder()
      .setColor(everythingOn && allPerms ? COLORS.green : COLORS.red)
      .setTitle("🛡️ Protection du serveur")
      .addFields(
        { name: "Modération automatique", value: ok(s.flags.automod), inline: true },
        { name: "Anti-spam", value: `${ok(s.flags.antiSpam)} ${s.spam.threshold} messages / ${s.spam.windowSec} s (+ messages répétés)`, inline: true },
        { name: "Anti-raid", value: `${ok(s.flags.antiRaid)} ${s.raid.count} arrivées / ${s.raid.windowSec} s`, inline: true },
        { name: "Mode raid", value: s.raid.active ? `🚨 ACTIF — ${s.raid.remainingMin} min restantes, ${s.raid.suspects} suspect(s)` : "inactif", inline: false },
        { name: "Permissions du bot", value: `${ok(s.perms.manageMessages)} Gérer les messages (supprimer le spam)\n${ok(s.perms.moderateMembers)} Mettre les membres en sourdine (sanctions)\n${ok(s.perms.kickMembers)} Expulser des membres (bouton « Expulser les suspects »)`, inline: false },
        { name: "Salon des alertes", value: s.alertChannel ?? "❌ aucun — définissez un salon de logs de modération (/setup) ou de notifications (Admin du site → Réglages)", inline: false },
        { name: "Pour tester", value: "Les membres avec la permission **Gérer les messages** (dont les **administrateurs**) sont **exemptés** de l'anti-spam : testez avec un **compte normal**. Le rôle du bot doit être **au-dessus** du rôle du membre testé (sinon Discord refuse la sourdine).", inline: false },
        ...(everythingOn ? [] : [{ name: "Action", value: "Tapez `/protection activer`.", inline: false }]),
      ).setTimestamp()] });
  },
} as unknown as Command;
