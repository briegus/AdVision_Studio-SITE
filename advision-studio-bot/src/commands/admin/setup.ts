import { MessageFlags, SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import type { Command } from "../../client/BotClient.js";
import { buildSetupHome } from "../../utils/setupPanel.js";
import { em } from "../../utils/helpers.js";

export default {
  data: new SlashCommandBuilder()
    .setName("setup")
    .setDescription("🎬 Assistant de configuration : salons, panels, rôles — étape par étape")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(i, _client) {
    if (!i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await i.reply({ embeds: [em.err("Vous devez être **Administrateur** pour utiliser cette commande.")], flags: MessageFlags.Ephemeral });
      return;
    }
    const panel = await buildSetupHome("home");
    await i.reply({ ...panel, flags: panel.flags | MessageFlags.Ephemeral });
  },
} satisfies Command;
