import { MessageFlags,
  Events,
  type Interaction,
  type ButtonInteraction,
  type StringSelectMenuInteraction,
  ModalBuilder,
  ActionRowBuilder,
  TextInputBuilder,
  TextInputStyle,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  EmbedBuilder,
  type GuildTextBasedChannel,
  type TextChannel,
  type ColorResolvable,
  type MessageMentionTypes,
  PermissionFlagsBits,
} from "discord.js";
import { db } from "../services/database.js";
import { em, checkCooldown, safeJsonParse as parseJson, rateLimit, isStaffMember, COLORS, PRIORITY_LABEL, BOT_LOGO } from "../utils/helpers.js";
import { closeTicket } from "../tickets/ticketConstants.js";
import { routeTicket2Interaction } from "../tickets/ticketManager.js";
import { handleGenericStatusButton, handleGenericStatusModal } from "../tickets/genericStatusPanel.js";
import {
  handlePromotionPanelButton,
  handlePromotionPanelModal,
  handlePromotionPanelUserSelect,
  handlePromotionPanelGradeSelect,
} from "../tickets/promotionPanel.js";
import { handleAvisButton, handleAvisStarButton, handleAvisModal } from "../tickets/avis.js";
import { handleAvisModButton } from "../tickets/avis.js";
import { handleRaidButton } from "../services/protectionRuntime.js";
import { handleServiceButton } from "../commands/utility/service.js";
import { handleAbsenceButton, handleAbsenceModal } from "../commands/utility/absence.js";
import { takePendingModel, canMentionAll } from "../commands/utility/annonce.js";
import { getTemplate, renderTemplate, TemplateError } from "../studio/annonceTemplates.js";
import { handleModButton } from "../commands/moderation/mod.js";
import { withKeyedLock } from "../utils/keyedLock.js";
import { handleSetup, handleSetupHome, handleSetupSave, buildModulePanel } from "../utils/setupPanel.js";
import { routeAdvision } from "../studio/panels/router.js";
import type { BotClient } from "../client/BotClient.js";


// ── Stockage temporaire des aperçus d'annonces (TTL 10min) ───────────────────
const announcePreviewStore = new Map<string, {
  embeds:         EmbedBuilder[];
  pingContent:    string | undefined;
  allowedMentions: { parse: MessageMentionTypes[] };
  expiresAt:      number;
  components?:    ActionRowBuilder<ButtonBuilder>[];
  /** Présent pour une annonce issue d'un modèle : enregistrée dans la table Annonce (visible sur le site) à la confirmation. */
  annonce?:       { titre: string; contenu: string; categorie: string; imageUrl: string | null; lien: string | null };
}>();

// Nettoyage automatique toutes les 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of announcePreviewStore) {
    if (val.expiresAt < now) announcePreviewStore.delete(key);
  }
}, 5 * 60 * 1000);

export default {
  name: Events.InteractionCreate,

  async execute(interaction: Interaction, client: BotClient) {

    // ═══ SLASH COMMANDS ══════════════════════════════════════════════════════
    if (interaction.isChatInputCommand()) {
      const cmd = client.commands.get(interaction.commandName);
      if (!cmd) return;

      const cd = checkCooldown(`${interaction.user.id}:${interaction.commandName}`, cmd.cooldown ?? 3);
      if (cd > 0) {
        await interaction.reply({ embeds: [em.err(`⏱️  Cooldown : **${cd}s** avant de réutiliser cette commande.`)], flags: MessageFlags.Ephemeral });
        return;
      }

      try {
        await cmd.execute(interaction, client);
      } catch (err) {
        console.error(`[CMD:${interaction.commandName}]`, err);
        const b = em.err("Une erreur interne est survenue. Réessayez dans quelques secondes.");
        if (interaction.replied || interaction.deferred)
          await interaction.editReply({ embeds: [b] }).catch(() => {});
        else
          await interaction.reply({ embeds: [b], flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      return;
    }

    // ═══ AUTOCOMPLETE ════════════════════════════════════════════════════════
    if (interaction.isAutocomplete()) {
      const cmd = client.commands.get(interaction.commandName);
      await cmd?.autocomplete?.(interaction, client).catch(() => {});
      return;
    }

    // ═══ BUTTONS ═════════════════════════════════════════════════════════════
    if (interaction.isButton()) {
      const id = interaction.customId;

      // Anti-spam global : évite les doubles-clics accidentels et le spam
      // volontaire de boutons (prise en charge, prise de service, etc.) qui
      // pourrait créer des conditions de course ou des actions dupliquées en DB.
      // Exclu : navigation /setup (un admin clique vite entre panels, c'est normal).
      if (!id.startsWith("setup_") && !id.startsWith("setupx:") && rateLimit(`btn:${interaction.user.id}`, 500)) {
        await interaction.reply({
          embeds: [em.warn("⏱️ Trop rapide, patientez un instant.")],
          flags:  MessageFlags.Ephemeral,
        }).catch(() => {});
        return;
      }

      try {
        if (id.startsWith("adv:"))    { if (await routeAdvision(interaction, client)) return; }
        if (id.startsWith("tkt2:"))   { const h = await routeTicket2Interaction(interaction, client); if (h) return; }
        if (id.startsWith("gspanel:")) { const h = await handleGenericStatusButton(interaction); if (h) return; }
        if (id.startsWith("promopanel:")) { const h = await handlePromotionPanelButton(interaction); if (h) return; }
        if (id.startsWith("mod:")) { const h = await handleModButton(interaction); if (h) return; }
        if (id.startsWith("raid:")) { const h = await handleRaidButton(interaction); if (h) return; }
        if (id.startsWith("avismod:")) { const h = await handleAvisModButton(interaction); if (h) return; }
        if (id.startsWith("avis:note:")) { const h = await handleAvisButton(interaction); if (h) return; }
        if (id.startsWith("avis:star:")) { const h = await handleAvisStarButton(interaction); if (h) return; }
        if (id.startsWith("service:"))  { const h = await handleServiceButton(interaction); if (h) return; }
        if (id === "absence:declarer")  { const h = await handleAbsenceButton(interaction); if (h) return; }

        if (id.startsWith("announce_confirm:")) {
          const channelId = id.split(":")[1] ?? "";
          const previewKey = `${interaction.user.id}:announce`;
          const stored = announcePreviewStore.get(previewKey);
          if (!stored) { await interaction.reply({ embeds: [em.err("❌ L'aperçu a expiré. Refaites `/annonce`.")], flags: MessageFlags.Ephemeral }); return; }
          const targetCh = (interaction.guild?.channels.cache.get(channelId) ?? interaction.channel) as TextChannel;
          if (!targetCh) { await interaction.reply({ embeds: [em.err("Salon introuvable.")], flags: MessageFlags.Ephemeral }); return; }
          announcePreviewStore.delete(previewKey);
          const sentMsg = await targetCh.send({ content: stored.pingContent, embeds: stored.embeds, allowedMentions: stored.allowedMentions, ...(stored.components ? { components: stored.components } : {}) });
          if (stored.annonce) await db.annonce.create({ data: { ...stored.annonce, authorId: interaction.user.id, messageId: sentMsg.id } }).catch((e) => console.error("[ANNONCE] enregistrement impossible :", e));
          await interaction.update({ content: `✅ Annonce publiée dans <#${targetCh.id}> !`, embeds: [], components: [] });

          // ── Log dans le salon staff ──────────────────────────────────
          try {
            const cfg = await db.config.findFirst({ where: { guildId: interaction.guildId! } });
            const logChId = cfg?.logChannel;
            if (logChId) {
              const logCh = interaction.guild?.channels.cache.get(logChId) as TextChannel | undefined;
              if (logCh) {
                await logCh.send({ embeds: [new EmbedBuilder()
                  .setColor(0x9B59B6)
                  .setTitle("📢 Annonce publiée")
                  .addFields(
                    { name: "Staff",   value: `${interaction.user} (${interaction.user.displayName})`, inline: true },
                    { name: "Salon",   value: `<#${targetCh.id}>`,                                     inline: true },
                    { name: "Lien",    value: `[Voir l'annonce](${sentMsg.url})`,                       inline: true },
                  )
                  .setTimestamp()] });
              }
            }
          } catch { /* log optionnel, on ignore les erreurs */ }
          return;
        }

        if (id === "announce_cancel") {
          announcePreviewStore.delete(`${interaction.user.id}:announce`);
          await interaction.update({ content: "❌ Annonce annulée.", embeds: [], components: [] });
          return;
        }

        if (id.startsWith("setup_toggle_panel:")) {
          if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ embeds: [em.err("Administrateur requis.")], flags: MessageFlags.Ephemeral }); return;
          }
          const panelId = id.replace("setup_toggle_panel:", "");
          const panel   = await db.ticketPanel.findUnique({ where: { id: panelId } });
          if (!panel) return;
          await db.ticketPanel.update({ where: { id: panelId }, data: { isActive: !panel.isActive } });
          await interaction.reply({ embeds: [em.ok(`Panel **${panel.name}** ${!panel.isActive ? "activé" : "désactivé"}.`)], flags: MessageFlags.Ephemeral });
          return;
        }

        if (id.startsWith("setupx:")) { await handleSetupHome(interaction, client); return; }
        if (id.startsWith("setup_")) { await handleSetup(interaction, client); return; }


        if (id.startsWith("config_delete_panel:")) {
          // V3 : Vérif admin stricte avant suppression de panel
          if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ embeds: [em.err("Administrateur requis.")], flags: MessageFlags.Ephemeral }); return;
          }
          const panelId = id.replace("config_delete_panel:", "");
          const panel   = await db.ticketPanel.findUnique({ where: { id: panelId } });
          if (!panel) { await interaction.reply({ embeds: [em.err("Panel introuvable.")], flags: MessageFlags.Ephemeral }); return; }
          await db.ticketPanel.delete({ where: { id: panelId } });
          await interaction.update({ embeds: [new EmbedBuilder().setColor(0xC9CDD4).setDescription(`✅ Panel **${panel.name}** supprimé.`)], components: [] });
          return;
        }

        if (id === "config_cancel") {
          await interaction.update({ embeds: [new EmbedBuilder().setColor(0x8A93A0).setDescription("❌ Action annulée.")], components: [] });
          return;
        }

        if (id.startsWith("gw:enter:")) {
          if (rateLimit(`gw:${interaction.user.id}`, 2_000)) { await interaction.reply({ embeds: [em.warn("⏱️ Trop vite !")], flags: MessageFlags.Ephemeral }); return; }
          const gwId = id.replace("gw:enter:", "");
          await withKeyedLock(`gw:${gwId}`, () => handleGiveawayEnter(interaction, gwId)); return;
        }
        if (id.startsWith("sondage:")) {
          if (rateLimit(`sondage:${interaction.user.id}`, 1_500)) { await interaction.reply({ embeds: [em.warn("⏱️ Trop vite !")], flags: MessageFlags.Ephemeral }); return; }
          await withKeyedLock(`sondage:${id.split(":")[2] ?? ""}`, () => handleSondageButton(interaction)); return;
        }

      } catch (err) {
        console.error("[BTN]", interaction.customId, err);
        const b = em.err("Une erreur interne est survenue sur ce bouton.");
        if (interaction.replied || interaction.deferred) await interaction.editReply({ embeds: [b] }).catch(() => {});
        else await interaction.reply({ embeds: [b], flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      return;
    }
    // ═══ SELECT MENUS (STRING) ═══════════════════════════════════════════════
    if (interaction.isStringSelectMenu()) {
      const id = interaction.customId;
      try {
        if (id.startsWith("adv:"))    { if (await routeAdvision(interaction, client)) return; }
        if (id.startsWith("tkt2:"))   { const h = await routeTicket2Interaction(interaction, client); if (h) return; }
        if (id.startsWith("setup_"))  { await handleSetup(interaction, client); return; }
        if (id === "aide:select")     { await handleAideSelect(interaction); return; }
        if (id.startsWith("promopanel:")) { const h = await handlePromotionPanelGradeSelect(interaction); if (h) return; }
        if (id.startsWith("tkt_priority:")) {
          const ticketId = id.replace("tkt_priority:", "");
          const priority = interaction.values[0]!;
          await db.ticket.update({ where: { id: ticketId }, data: { priority } });
          await interaction.update({ content: `Priorité mise à jour : **${PRIORITY_LABEL[priority] ?? priority}**`, components: [] });
          return;
        }
      } catch (err) {
        console.error("[SELECT]", interaction.customId, err);
        const b = em.err("Une erreur interne est survenue.");
        if (interaction.replied || interaction.deferred) await interaction.editReply({ embeds: [b] }).catch(() => {});
        else await interaction.reply({ embeds: [b], flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      return;
    }

    // ═══ CHANNEL / ROLE SELECT (setup) ══════════════════════════════════════
    if (interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu()) {
      if (interaction.isChannelSelectMenu() && interaction.customId.startsWith("setupx:")) {
        await handleSetupHome(interaction, client);
        return;
      }
      if (interaction.customId.startsWith("setup_")) {
        await handleSetup(interaction, client);
        return;
      }
    }

    // ═══ USER SELECT (panel promotion) ═══════════════════════════════════════
    if (interaction.isUserSelectMenu()) {
      try {
        if (interaction.customId.startsWith("promopanel:")) { await handlePromotionPanelUserSelect(interaction); }
      } catch (err) {
        console.error("[USER_SELECT]", interaction.customId, err);
      }
      return;
    }

    // ═══ MODALS ══════════════════════════════════════════════════════════════
    if (interaction.isModalSubmit()) {
      const id = interaction.customId;

      try {
        if (id.startsWith("adv:")) { if (await routeAdvision(interaction, client)) return; }

        // ── tkt2 ────────────────────────────────────────────────────────
        if (id.startsWith("tkt2:")) {
          const handled = await routeTicket2Interaction(interaction, client);
          if (handled) return;
        }

        // ── Panel statut (modal raison refus) ──────────────────────────────
        if (id.startsWith("gspanelmodal:")) {
          const handled = await handleGenericStatusModal(interaction);
          if (handled) return;
        }
        if (id.startsWith("promopanelmodal:")) {
          const handled = await handlePromotionPanelModal(interaction);
          if (handled) return;
        }
        if (id.startsWith("avismodal:")) {
          const handled = await handleAvisModal(interaction);
          if (handled) return;
        }
        if (id === "absence:modal") {
          const handled = await handleAbsenceModal(interaction, client);
          if (handled) return;
        }

        // ── Annonce issue d'un modèle : rendu → aperçu identique au résultat → confirmation ──
        if (id.startsWith("annmodel:")) {
          const tpl = getTemplate(id.slice("annmodel:".length));
          const opt = takePendingModel(interaction.user.id);
          if (!tpl || !opt) { await interaction.reply({ embeds: [em.err("Formulaire expiré : relancez `/annonce modele`.")], flags: MessageFlags.Ephemeral }); return; }
          const values: Record<string, string> = {};
          for (const fl of tpl.fields) { try { values[fl.key] = interaction.fields.getTextInputValue(fl.key).trim(); } catch { /* champ absent du formulaire */ } }
          let r;
          try { r = renderTemplate(tpl, values, opt.lien); }
          catch (e) { await interaction.reply({ embeds: [em.err(e instanceof TemplateError ? e.message : "Modèle invalide.")], flags: MessageFlags.Ephemeral }); return; }
          const pingOk = !!opt.ping && canMentionAll(interaction);
          const pingContent = pingOk ? `@${opt.ping}` : undefined;
          const annCh = (await (await import("../studio/settings.js")).getSettings()).annoncesChannelId;
          const targetCh = (annCh ? interaction.guild?.channels.cache.get(annCh) : null) ?? interaction.channel;
          if (!targetCh) { await interaction.reply({ embeds: [em.err("Salon d'annonces introuvable : choisissez-le dans /setup.")], flags: MessageFlags.Ephemeral }); return; }
          const e = new EmbedBuilder().setColor(0xC9CDD4).setAuthor({ name: "AdVision Studio", iconURL: BOT_LOGO })
            .setTitle(r.titre).setDescription(r.description).setFooter({ text: tpl.categorie }).setTimestamp();
          if (opt.image) e.setImage(opt.image);
          const link = r.lien ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setLabel(r.lienLabel).setStyle(ButtonStyle.Link).setURL(r.lien))] : undefined;
          const cat = ({ nouveaute: "nouveaute", promotion: "offre", information_importante: "info", incident: "info", maintenance: "info", disponibilite: "info", retablissement: "info" } as Record<string, string>)[tpl.key] ?? "annonce";
          announcePreviewStore.set(`${interaction.user.id}:announce`, {
            embeds: [e], pingContent, allowedMentions: { parse: (pingOk ? [opt.ping as "everyone"] : []) as MessageMentionTypes[] },
            expiresAt: Date.now() + 10 * 60 * 1000, ...(link ? { components: link } : {}),
            annonce: { titre: r.titre, contenu: r.description, categorie: cat, imageUrl: opt.image, lien: r.lien },
          });
          await interaction.reply({
            content: `**Aperçu** — publication dans <#${targetCh.id}>${pingContent ? ` avec ${pingContent}` : ""}. Rien n'est publié avant confirmation.${opt.ping && !pingOk ? "\n⚠️ Mention ignorée : permission insuffisante." : ""}`,
            embeds: [e],
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId(`announce_confirm:${targetCh.id}:${opt.ping ?? "none"}`).setLabel("Publier").setStyle(ButtonStyle.Success),
              new ButtonBuilder().setCustomId("announce_cancel").setLabel("Annuler").setStyle(ButtonStyle.Danger))],
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        // ── Annonce modal ─────────────────────────────────────────────────
        if (id.startsWith("announce_modal:")) {
          const parts      = id.split(":");
          const announceCh = parts[1] ?? "";
          const pingMode   = parts[2] ?? "none";
          const template   = parts[3] ?? "classic";

          const g = (field: string) => {
            try { return interaction.fields.getTextInputValue(field).trim(); } catch { return ""; }
          };

          const targetCh = interaction.guild?.channels.cache.get(announceCh) as TextChannel | undefined
                         ?? interaction.channel as TextChannel | undefined;
          if (!targetCh) {
            await interaction.reply({ embeds: [em.err("Salon introuvable.")], flags: MessageFlags.Ephemeral });
            return;
          }

          const pingContent    = pingMode === "everyone" ? "@everyone" : pingMode === "here" ? "@here" : undefined;
          const allowedMentions = pingContent ? { parse: ["everyone"] as MessageMentionTypes[] } : { parse: [] as MessageMentionTypes[] };
          const staffTag       = interaction.user.displayName;
          const staffAva       = interaction.user.displayAvatarURL({ size: 64, extension: "png", forceStatic: true });
          const embeds: EmbedBuilder[] = [];

          // ── RÈGLEMENT ─────────────────────────────────────────────────
          if (template === "reglement") {
            const titre    = g("titre") || "📋 Règlement du serveur";
            const contenu  = g("regles");
            const imageUrl = g("image");
            const thumbUrl = g("thumbnail");

            const e = new EmbedBuilder()
              .setColor(0xC9CDD4)
              .setTitle(titre)
              .setDescription(contenu.slice(0, 4000) || "—")
              .setFooter({ text: `AdVision Studio • Règlement mis à jour par ${staffTag}`, iconURL: staffAva })
              .setTimestamp();
            if (imageUrl?.startsWith("http")) e.setImage(imageUrl);
            if (thumbUrl?.startsWith("http")) e.setThumbnail(thumbUrl);
            embeds.push(e);

          // ── RECRUTEMENT ───────────────────────────────────────────────
          } else if (template === "recrutement") {
            const titre       = g("titre") || "👥 Recrutements ouverts";
            const contenu     = g("postes");
            const candidature = g("candidature").trim();
            const imagesRaw   = g("images");
            const [imageUrl, thumbUrl] = imagesRaw.split("|").map((s: string) => s.trim());

            const e = new EmbedBuilder()
              .setColor(0xF2F2F2)
              .setTitle(titre)
              .setDescription(contenu.slice(0, 4000) || "—");

            // Lien de candidature cliquable si c'est une URL, sinon texte brut
            if (candidature) {
              const isUrl  = /^https?:\/\//.test(candidature);
              const valeur = isUrl ? `[Postuler ici](${candidature})` : candidature;
              e.addFields({ name: "📩 Comment postuler ?", value: valeur.slice(0, 300), inline: false });
            }
            e.setFooter({ text: `AdVision Studio • Recrutement ouvert`, iconURL: staffAva }).setTimestamp();
            if (imageUrl?.startsWith("http")) e.setImage(imageUrl);
            if (thumbUrl?.startsWith("http")) e.setThumbnail(thumbUrl);
            embeds.push(e);

          // ── PRÉSENTATION ENTREPRISE ───────────────────────────────────
          } else if (template === "entreprise") {
            const titre     = g("titre") || "🎬 AdVision Studio";
            const contenu   = g("description");
            const contact   = g("contact").trim();
            const imagesRaw = g("images");
            const [imageUrl, thumbUrl] = imagesRaw.split("|").map((s: string) => s.trim());

            const e = new EmbedBuilder()
              .setColor(0xC9CDD4)
              .setTitle(titre)
              .setDescription(contenu.slice(0, 4000) || "—");

            // Contact cliquable si URL
            if (contact) {
              const isUrl  = /^https?:\/\//.test(contact);
              const valeur = isUrl ? `[Rejoindre le serveur](${contact})` : contact;
              e.addFields({ name: "📬 Nous contacter", value: valeur.slice(0, 300), inline: false });
            }
            e.setFooter({ text: "AdVision Studio • Présentation officielle", iconURL: staffAva }).setTimestamp();
            if (imageUrl?.startsWith("http")) e.setImage(imageUrl);
            if (thumbUrl?.startsWith("http")) e.setThumbnail(thumbUrl);
            embeds.push(e);

          // ── PARTENARIAT ───────────────────────────────────────────────
          } else if (template === "partenariat") {
            const titre     = g("titre") || "🤝 Nos partenaires";
            const contenu   = g("partenaire");
            const lien      = g("lien").trim();
            const imagesRaw = g("images");
            const [imageUrl, thumbUrl] = imagesRaw.split("|").map((s: string) => s.trim());

            // Lien cliquable intégré directement dans la description
            const lienLine  = lien && /^https?:\/\//.test(lien)
              ? `\n\n🔗 **Rejoindre :** [Cliquez ici](${lien})`
              : "";

            const e = new EmbedBuilder()
              .setColor(0x9AA0AA)
              .setTitle(titre)
              .setDescription((contenu + lienLine).slice(0, 4000) || "—");

            e.setFooter({ text: `AdVision Studio • Partenariat officiel • ${staffTag}`, iconURL: staffAva }).setTimestamp();
            if (imageUrl?.startsWith("http")) e.setImage(imageUrl);
            if (thumbUrl?.startsWith("http")) e.setThumbnail(thumbUrl);
            embeds.push(e);

          // ── NOUVELLE RÉALISATION ─────────────────────────────────────
          } else if (template === "realisation") {
            const titre   = (g("titre") || "🎬 Nouvelle réalisation AdVision Studio !").slice(0, 256);
            const contenu = g("description");
            const imgUrl  = g("image_url").trim();

            const e = new EmbedBuilder()
              .setColor(COLORS.gold)
              .setAuthor({ name: "🎬 AdVision Studio", iconURL: BOT_LOGO })
              .setTitle(titre)
              .setThumbnail(BOT_LOGO)
              .setDescription(contenu.slice(0, 4000) || "—")
              .setFooter({ text: "AdVision Studio • Réalisations", iconURL: staffAva })
              .setTimestamp();

            if (imgUrl && /^https?:\/\//.test(imgUrl)) e.setImage(imgUrl);
            embeds.push(e);

          // ── GUIDE STAFF ───────────────────────────────────────────────
          } else if (template === "guide_employe") {
            // Embed 1 — Tickets & prise en charge
            const e1 = new EmbedBuilder()
              .setColor(COLORS.gold)
              .setAuthor({ name: "📘 Guide Staff — AdVision Studio", iconURL: BOT_LOGO })
              .setTitle("🎫 Traiter les tickets")
              .setThumbnail(BOT_LOGO)
              .setDescription(
                "Toute demande (montage vidéo, création de serveur Discord, partenariat, recrutement, question, support…) arrive sous forme de **ticket** dans la catégorie support."
              )
              .addFields(
                {
                  name: "✋ Prendre en charge",
                  value: "Clique sur **Prendre en charge** dans le ticket, ou utilise `/statut prestation prise_en_charge`.",
                  inline: false,
                },
                {
                  name: "💡 Rappels importants",
                  value: [
                    "• Réponds rapidement, même pour accuser réception.",
                    "• Reste courtois et clair : AdVision Studio doit rester accessible, fiable et professionnel. Ne promets jamais de tarif, de délai ou de résultat qui n'a pas été confirmé.",
                    "• Utilise les boutons du panel de suivi ou `/statut` pour rester synchronisé avec le client.",
                  ].join("\n"),
                  inline: false,
                },
              )
              .setFooter({ text: "AdVision Studio • Guide staff — Étape 1/4 · Tickets" })
              .setTimestamp();

            // Embed 2 — Suivi de statut
            const e2 = new EmbedBuilder()
              .setColor(0xF2F2F2)
              .setTitle("📊 Suivre une demande")
              .setDescription(
                "Le client suit l'avancement de sa demande directement dans son ticket, grâce à des embeds mis à jour à chaque étape."
              )
              .addFields(
                {
                  name: "Flux de traitement",
                  value: [
                    "**1.** `/statut prestation prise_en_charge` — la demande est prise en charge.",
                    "**2.** `/statut prestation en_cours` — la prestation est en cours de réalisation.",
                    "**3.** `/statut prestation terminee` — la prestation est livrée au client.",
                    "**4.** Si besoin → `/statut prestation refusee` avec une raison.",
                  ].join("\n"),
                  inline: false,
                },
                {
                  name: "🤝 Partenariats & recrutement",
                  value: "`/statut partenariat` et `/statut recrutement` fonctionnent sur le même principe (accepté / refusé / en attente).",
                  inline: false,
                },
                {
                  name: "⭐ Après la prestation",
                  value: "Le client reçoit un bouton pour laisser un avis (1 à 5 étoiles), affiché ensuite dans le salon avis.",
                  inline: false,
                },
              )
              .setFooter({ text: "AdVision Studio • Guide staff — Étape 2/4 · Suivi" })
              .setTimestamp();

            // Embed 3 — Grades & promotions
            const e3 = new EmbedBuilder()
              .setColor(0x9AA0AA)
              .setTitle("⭐ Grades & Évolution")
              .setDescription(
                "Ton grade évolue selon ton implication, ton sérieux et les décisions de l'équipe fondatrice."
              )
              .addFields(
                {
                  name: "Hiérarchie",
                  value: [
                    "🆕 **Membre débutant** — Période d'intégration, accompagné(e) par l'équipe.",
                    "✅ **Membre confirmé** — Autonomie complète, peut former les nouveaux.",
                    "🏅 **Responsable** — Encadrement d'un pôle (création et montage vidéo, serveurs Discord, relation client…).",
                    "🤝 **Co-fondateur** — Direction adjointe, représente AdVision Studio.",
                    "👑 **Fondateur** — Direction générale d'AdVision Studio.",
                  ].join("\n"),
                  inline: false,
                },
                {
                  name: "📩 Promotion",
                  value: "Un DM automatique est envoyé lors d'une promotion, avec mise à jour immédiate du rôle Discord.",
                  inline: true,
                },
                {
                  name: "📊 Mon profil",
                  value: "`/moi` — grade actuel, demandes traitées, note moyenne reçue des clients ⭐.",
                  inline: true,
                },
              )
              .setFooter({ text: "AdVision Studio • Guide staff — Étape 3/4 · Grades" })
              .setTimestamp();

            // Embed 4 — Traiter le recrutement
            const e4 = new EmbedBuilder()
              .setColor(0xC9CDD4)
              .setTitle("📬 Traiter une candidature")
              .setDescription(
                "Les candidatures arrivent via un ticket **Recrutement**, avec un formulaire déjà rempli (âge, expérience, disponibilités, motivations)."
              )
              .addFields(
                {
                  name: "✅ Ce qu'il faut vérifier",
                  value: [
                    "• **Sérieux** — motivations claires, réponses détaillées et pas bâclées.",
                    "• **Disponibilité réelle** — cohérente avec l'implication attendue.",
                    "• **Savoir-être** — comportement déjà observé sur le serveur si le candidat y est actif.",
                  ].join("\n"),
                  inline: false,
                },
                {
                  name: "🖱️ Répondre au candidat",
                  value: [
                    "Utilise les boutons du panel de suivi dans le ticket, ou `/statut recrutement` :",
                    "• **Accepter** → message de bienvenue automatique dans le ticket.",
                    "• **En attente** → si la candidature est encore à l'étude.",
                    "• **Refuser** → toujours accompagné d'une raison, même brève.",
                  ].join("\n"),
                  inline: false,
                },
                {
                  name: "🎉 Après une acceptation",
                  value: "Attribue le grade de départ avec `/promotion donner` (généralement **Membre débutant**). Le candidat reçoit un DM automatique de promotion et son rôle Discord est mis à jour immédiatement.",
                  inline: false,
                },
              )
              .setFooter({ text: `AdVision Studio • Guide staff — Étape 4/4 · Posté par ${staffTag}`, iconURL: staffAva })
              .setTimestamp();

            embeds.push(e1, e2, e3, e4);

          // ── TEMPLATES GÉNÉRIQUES ──────────────────────────────────────
          } else {
            const titre    = g("titre");
            const desc     = g("description");
            const colorRaw = g("couleur");
            const imageUrl = g("image");
            const thumbRaw = g("thumbnail");
            const [thumbFirst, footerSecond] = thumbRaw.split("|").map((x: string) => x.trim());
            const thumbUrl  = thumbFirst?.startsWith("http") ? thumbFirst : "";
            const footerRaw = footerSecond || (!thumbUrl ? thumbFirst : "");

            const templateData: Record<string, { icon: string; color: number; footer: string }> = {
              classic:     { icon: "📢", color: 0xC9CDD4, footer: "Annonce officielle"       },
              important:   { icon: "🚨", color: 0xE74C3C, footer: "Information importante"   },
              maintenance: { icon: "🛠️", color: 0xF39C12, footer: "Maintenance / mise à jour" },
              event:       { icon: "🎉", color: 0x9B59B6, footer: "Événement"                },
              shop:        { icon: "🛒", color: 0x3498DB, footer: "Boutique"                 },
            };
            const tpl      = templateData[template] ?? templateData["classic"]!;
            const colorNum = parseInt(colorRaw.replace("#", ""), 16);
            const color    = isNaN(colorNum) ? tpl.color : colorNum;

            const e = new EmbedBuilder()
              .setColor(isNaN(color) ? 0xC9CDD4 : color as ColorResolvable)
              .setTitle(`${tpl.icon}  ${titre || "Annonce"}`)
              .setDescription(desc.slice(0, 4000) || "—")
              .setFooter({ text: `${footerRaw || tpl.footer} • ${staffTag}`, iconURL: staffAva })
              .setTimestamp();

            if (imageUrl?.startsWith("http")) e.setImage(imageUrl);
            if (thumbUrl) e.setThumbnail(thumbUrl);
            embeds.push(e);
          }

          // ── Aperçu avant envoi ────────────────────────────────────────
          const previewKey = `${interaction.user.id}:announce`;
          announcePreviewStore.set(previewKey, {
            embeds,
            pingContent,
            allowedMentions,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });

          const previewRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`announce_confirm:${announceCh}:${pingMode}`)
              .setLabel("✅ Publier l'annonce")
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId("announce_cancel")
              .setLabel("❌ Annuler")
              .setStyle(ButtonStyle.Danger),
          );

          await interaction.reply({
            content: `**📋 Aperçu de l'annonce** — Vérifiez avant publication dans <#${targetCh.id}>${pingContent ? ` avec ${pingContent}` : ""} :`,
            embeds,
            components: [previewRow],
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        // ── Setup save ───────────────────────────────────────────────────
        if (id.startsWith("setup_save:")) {
          await handleSetupSave(interaction);
          return;
        }

        // ── Ticket close ─────────────────────────────────────────────────
        if (id.startsWith("tkt_close:")) {
          const ticketId = id.replace("tkt_close:", "");
          const reason   = (() => { try { return interaction.fields.getTextInputValue("reason").trim(); } catch { return ""; } })();
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          try {
            await closeTicket({ ticketId, reason: reason || "Aucune raison fournie", guild: interaction.guild!, closerId: interaction.user.id });
            await interaction.editReply({ embeds: [em.ok("Ticket fermé.")] });
          } catch (e) {
            console.error("[TICKET CLOSE]", e);
            await interaction.editReply({ embeds: [em.err("Erreur lors de la fermeture du ticket.")] });
          }
          return;
        }

      } catch (err) {
        console.error("[MODAL]", interaction.customId, err);
        const b = em.err("Une erreur interne est survenue. Réessayez dans quelques secondes.");
        if (interaction.replied || interaction.deferred)
          await interaction.editReply({ embeds: [b] }).catch(() => {});
        else
          await interaction.reply({ embeds: [b], flags: MessageFlags.Ephemeral }).catch(() => {});
      }
    }
  },
};

// ── Giveaway enter/leave ──────────────────────────────────────────────────────
async function handleGiveawayEnter(interaction: ButtonInteraction, gwId: string): Promise<void> {
  const gw = await db.giveaway.findUnique({ where: { id: gwId } });
  if (!gw?.isActive) {
    await interaction.reply({ embeds: [em.err("Ce giveaway est terminé.")], flags: MessageFlags.Ephemeral });
    return;
  }
  const parts: string[] = parseJson(gw.participants, []);
  const idx             = parts.indexOf(interaction.user.id);
  if (idx >= 0) {
    parts.splice(idx, 1);
    await db.giveaway.update({ where: { id: gwId }, data: { participants: JSON.stringify(parts) } });
    await interaction.reply({ embeds: [em.warn(`❌  Participation retirée. (**${parts.length}** participants)`)], flags: MessageFlags.Ephemeral });
  } else {
    parts.push(interaction.user.id);
    await db.giveaway.update({ where: { id: gwId }, data: { participants: JSON.stringify(parts) } });
    await interaction.reply({ embeds: [em.ok(`🎉  Participation enregistrée ! (**${parts.length}** participants)`)], flags: MessageFlags.Ephemeral });
  }
}

// ── Aide select ───────────────────────────────────────────────────────────────
async function handleAideSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  const catKey = interaction.values[0] as string;
  const embed = new EmbedBuilder()
    .setColor(COLORS.blue)
    .setTitle(`❓ Aide — ${catKey}`)
    .setDescription("Consultez `/aide` pour voir toutes les commandes disponibles.")
    .setFooter({ text: "AdVision Studio • /aide pour le menu" });
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

// ── Handler votes sondage ─────────────────────────────────────────────────────
async function handleSondageButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, sondageId, optIdxStr] = interaction.customId.split(":");
  const sondage = await db.sondage.findUnique({ where: { id: sondageId } });
  if (!sondage) {
    await interaction.reply({ embeds: [em.err("Sondage introuvable.")], flags: MessageFlags.Ephemeral });
    return;
  }
  if (sondage.ended) {
    await interaction.reply({ embeds: [em.warn("Ce sondage est terminé.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const options: string[]                = parseJson<string[]>(sondage.options, []);
  const votes:   Record<string,string[]> = parseJson<Record<string,string[]>>(sondage.votes, {});
  const userId   = interaction.user.id;

  if (action === "results") {
    const FILLED = "█", EMPTY = "░";
    const total    = Object.values(votes).reduce((a, v) => a + v.length, 0);
    const maxCount = Math.max(...options.map((_: string, idx: number) => votes[String(idx)]?.length ?? 0), 0);
    const MEDALS   = ["🥇","🥈","🥉"];
    const sorted   = [...options.map((_: string, idx: number) => votes[String(idx)]?.length ?? 0).entries()].sort((a,b) => b[1]-a[1]);
    const rankMap  = new Map(sorted.map(([idx], rank) => [idx, rank]));

    const lines = options.map((opt: string, idx: number) => {
      const count  = votes[String(idx)]?.length ?? 0;
      const pct    = total > 0 ? Math.round((count / total) * 100) : 0;
      const fill   = Math.round(pct / 10);
      const bar    = FILLED.repeat(fill) + EMPTY.repeat(10 - fill);
      const rank   = rankMap.get(idx) ?? 99;
      const medal  = count > 0 && rank < 3 ? MEDALS[rank] + " " : "　";
      const winner = count === maxCount && count > 0 ? " ✨" : "";
      const myVote = votes[String(idx)]?.includes(userId) ? " ← **ton vote**" : "";
      return `${medal}**${opt}**${winner}\n\`${bar}\` **${pct}%** — ${count} vote(s)${myVote}`;
    });
    const e = new EmbedBuilder()
      .setColor(COLORS.blue)
      .setTitle(`📊 ${sondage.question}`)
      .setDescription(lines.join("\n\n"))
      .addFields({ name: "🗳️ Total", value: String(total), inline: true })
      .setTimestamp();
    await interaction.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === "retract") {
    let removed = false;
    for (const key of Object.keys(votes)) {
      const idx = votes[key]!.indexOf(userId);
      if (idx >= 0) { votes[key]!.splice(idx, 1); removed = true; }
    }
    if (!removed) {
      await interaction.reply({ embeds: [em.warn("Vous n'avez pas encore voté.")], flags: MessageFlags.Ephemeral });
      return;
    }
    await db.sondage.update({ where: { id: sondageId }, data: { votes: JSON.stringify(votes) } });
    await updateSondageMessage(interaction, sondage, options, votes);
    await interaction.reply({ embeds: [em.ok("↩️ Vote retiré.")], flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === "vote") {
    const optIdx = parseInt(optIdxStr ?? "0");
    if (isNaN(optIdx) || optIdx < 0 || optIdx >= options.length) return;
    for (const key of Object.keys(votes)) {
      const idx = votes[key]!.indexOf(userId);
      if (idx >= 0) votes[key]!.splice(idx, 1);
    }
    if (!votes[String(optIdx)]) votes[String(optIdx)] = [];
    votes[String(optIdx)]!.push(userId);
    await db.sondage.update({ where: { id: sondageId }, data: { votes: JSON.stringify(votes) } });
    await updateSondageMessage(interaction, sondage, options, votes);
    const label = sondage.anonymous ? "voté anonymement" : `voté pour **${options[optIdx]}**`;
    await interaction.reply({ embeds: [em.ok(`✅ Vous avez ${label}.`)], flags: MessageFlags.Ephemeral });
    return;
  }
}

async function updateSondageMessage(
    interaction: ButtonInteraction,
  sondage:     { messageId: string | null; channelId: string; question: string; anonymous: boolean; ended: boolean; endsAt: Date | null },
  options:     string[],
  votes:       Record<string, string[]>,
): Promise<void> {
  if (!sondage.messageId) return;
  const ch  = interaction.guild?.channels.cache.get(sondage.channelId) as TextChannel | undefined;
  const msg = ch ? await ch.messages.fetch(sondage.messageId).catch(() => null) : null;
  if (!msg) return;

  const FILLED = "█", EMPTY = "░";
  const total    = Object.values(votes).reduce((a: number, v: string[]) => a + v.length, 0);
  const maxCount = Math.max(...options.map((_: string, idx: number) => votes[String(idx)]?.length ?? 0), 0);
  const MEDALS   = ["🥇","🥈","🥉"];
  const sorted   = [...options.map((_: string, idx: number) => votes[String(idx)]?.length ?? 0).entries()].sort((a,b)=>b[1]-a[1]);
  const rankMap  = new Map(sorted.map(([idx], rank) => [idx, rank]));

  const lines = options.map((opt: string, idx: number) => {
    const count  = votes[String(idx)]?.length ?? 0;
    const pct    = total > 0 ? Math.round((count / total) * 100) : 0;
    const fill   = Math.round(pct / 10);
    const bar    = FILLED.repeat(fill) + EMPTY.repeat(10 - fill);
    const rank   = rankMap.get(idx) ?? 99;
    const medal  = count > 0 && rank < 3 ? MEDALS[rank] + " " : "　";
    const winner = count === maxCount && count > 0 ? " ✨" : "";
    return `${medal}**${opt}**${winner}\n\`${bar}\` **${pct}%** — ${count} vote(s)`;
  });

  const embed = new EmbedBuilder()
    .setColor(COLORS.blue)
    .setTitle(`📊 ${sondage.question}`)
    .setDescription(lines.join("\n\n"))
    .addFields(
      { name: "🗳️ Total votes", value: String(total), inline: true },
      { name: "👁️ Type",        value: sondage.anonymous ? "Anonyme" : "Public", inline: true },
      { name: sondage.ended ? "✅ Terminé" : "⏰ Se termine", value: sondage.endsAt ? `<t:${Math.floor(new Date(sondage.endsAt).getTime()/1000)}:R>` : "Pas de limite", inline: true },
    )
    .setFooter({ text: "Sondage AdVision Studio" })
    .setTimestamp();

  await msg.edit({ embeds: [embed] }).catch(() => {});
}
