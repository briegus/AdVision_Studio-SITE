import { MessageFlags,
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  ChannelType,
  type Role,
  type GuildMember,
  type TextChannel,
  type GuildChannel,
} from "discord.js";
import { clock } from "../../studio/mailRetry.js";
import type { Command } from "../../client/BotClient.js";
import { db, getCachedConfig } from "../../services/database.js";
import { em, parseDuration, COLORS, num, tsR , safeJsonParse } from "../../utils/helpers.js";

export default {
  data: new SlashCommandBuilder()
    .setName("util")
    .setDescription("🔧 Commandes utilitaires")
    .setDMPermission(false)

    // ═══ 🔧 OUTILS ═══════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("outils").setDescription("🔧 Outils divers")
      .addSubcommand(s => s.setName("remind")
        .setDescription("⏰ Créer un rappel")
        .addStringOption(o => o.setName("durée").setDescription("Dans combien de temps. Ex: 30m, 2h, 1d").setRequired(true))
        .addStringOption(o => o.setName("message").setDescription("Message du rappel").setRequired(true).setMaxLength(500)))
      .addSubcommand(s => s.setName("announce")
        .setDescription("📢 Créer une annonce embed via formulaire")
        .addChannelOption(o => o.setName("salon").setDescription("Salon cible (défaut: salon actuel)").addChannelTypes(ChannelType.GuildText))
        .addStringOption(o => o.setName("modele").setDescription("Style de l'annonce").addChoices(
          { name: "📢 Classique",               value: "classic"      },
          { name: "🚨 Important",               value: "important"    },
          { name: "🛠️ Maintenance",             value: "maintenance"  },
          { name: "🎉 Événement",               value: "event"        },
          { name: "📜 Règlement",               value: "reglement"    },
          { name: "📬 Recrutement",             value: "recrutement"  },
          { name: "🏢 Présentation AdVision Studio",    value: "entreprise"   },
          { name: "🤝 Partenariat",             value: "partenariat"  },
          { name: "🖼️ Nouvelle réalisation",    value: "realisation"  },
          { name: "👔 Guide staff (panel)",     value: "guide_employe"},
        ))
        .addBooleanOption(o => o.setName("ping_everyone").setDescription("Pinger @everyone ?"))
        .addBooleanOption(o => o.setName("ping_here").setDescription("Pinger @here ?")))
      .addSubcommand(s => s.setName("afk")
        .setDescription("💤 Passer en mode AFK")
        .addStringOption(o => o.setName("raison").setDescription("Raison AFK").setMaxLength(200)))
      .addSubcommand(s => s.setName("afk_remove")
        .setDescription("👋 Retirer manuellement votre AFK"))
      .addSubcommand(s => s.setName("suggest")
        .setDescription("💡 Faire une suggestion")
        .addStringOption(o => o.setName("suggestion").setDescription("Votre suggestion").setRequired(true).setMaxLength(1000)))
      .addSubcommand(s => s.setName("sticky")
        .setDescription("📌 Créer un message collant dans ce salon")
        .addStringOption(o => o.setName("message").setDescription("Message à coller").setRequired(true).setMaxLength(2000)))
      .addSubcommand(s => s.setName("unsticky")
        .setDescription("📌 Retirer le message collant de ce salon")))

    // ═══ 🎉 ANIMATION ════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("animation").setDescription("🎉 Sondages, giveaways, compteur")
      .addSubcommand(s => s.setName("poll")
        .setDescription("📊 Créer un sondage")
        .addStringOption(o => o.setName("question").setDescription("Question").setRequired(true).setMaxLength(256))
        .addStringOption(o => o.setName("options").setDescription("Options séparées par | (max 10). Ex: Oui|Non|Peut-être").setRequired(true))
        .addStringOption(o => o.setName("durée").setDescription("Durée optionnelle. Ex: 1h, 24h, 7d")))
      .addSubcommand(s => s.setName("giveaway")
        .setDescription("🎉 Lancer un giveaway")
        .addStringOption(o => o.setName("lot").setDescription("Lot à gagner").setRequired(true).setMaxLength(200))
        .addStringOption(o => o.setName("durée").setDescription("Durée. Ex: 1h, 24h, 7d").setRequired(true))
        .addIntegerOption(o => o.setName("gagnants").setDescription("Nombre de gagnants").setMinValue(1).setMaxValue(20))
        .addStringOption(o => o.setName("description").setDescription("Description optionnelle").setMaxLength(1000)))
      .addSubcommand(s => s.setName("giveaway_reroll")
        .setDescription("🎲 Retirer au sort d'un giveaway")
        .addStringOption(o => o.setName("message_id").setDescription("ID du message giveaway").setRequired(true)))
      .addSubcommand(s => s.setName("counting_reset")
        .setDescription("🔢 Remettre le compteur à zéro")))

    // ═══ 👤 INFOS ════════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("infos").setDescription("👤 Informations utilisateur / serveur")
      .addSubcommand(s => s.setName("userinfo")
        .setDescription("👤 Informations sur un utilisateur")
        .addUserOption(o => o.setName("membre").setDescription("Membre")))
      .addSubcommand(s => s.setName("serverinfo")
        .setDescription("🏠 Informations sur le serveur"))
      .addSubcommand(s => s.setName("avatar")
        .setDescription("🖼️ Voir l'avatar en grand")
        .addUserOption(o => o.setName("membre").setDescription("Membre")))
      .addSubcommand(s => s.setName("roleinfo")
        .setDescription("🎭 Informations sur un rôle")
        .addRoleOption(o => o.setName("role").setDescription("Rôle").setRequired(true))))

    // ═══ 🎭 RÔLES ════════════════════════════════════════════════════════
    .addSubcommandGroup(g => g.setName("roles").setDescription("🎭 Rôles-réactions")
      .addSubcommand(s => s.setName("rolereaction")
        .setDescription("🎭 Ajouter un rôle réaction sur un message")
        .addStringOption(o => o.setName("message_id").setDescription("ID du message").setRequired(true))
        .addStringOption(o => o.setName("emoji").setDescription("Emoji").setRequired(true))
        .addRoleOption(o => o.setName("role").setDescription("Rôle à attribuer").setRequired(true)))
      .addSubcommand(s => s.setName("rolereaction_remove")
        .setDescription("🎭 Supprimer un rôle réaction")
        .addStringOption(o => o.setName("message_id").setDescription("ID du message").setRequired(true))
        .addStringOption(o => o.setName("emoji").setDescription("Emoji").setRequired(true)))),

  async execute(i, _client) {
    const sub = i.options.getSubcommand();
    const cfg = await getCachedConfig();

    switch (sub) {

      // ── POLL ─────────────────────────────────────────────────────────────
      case "poll": {
        await i.deferReply();
        const question = i.options.getString("question", true);
        const rawOpts  = i.options.getString("options", true).split("|").map(s => s.trim()).filter(Boolean).slice(0, 10);
        const durStr   = i.options.getString("durée");
        const endsAt   = durStr ? new Date(Date.now() + (parseDuration(durStr) ?? 0)) : undefined;
        if (rawOpts.length < 2) {
          await i.editReply({ embeds: [em.err("Fournissez au moins 2 options séparées par `|`.")]});
          return;
        }
        const emojis = ["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣","7️⃣","8️⃣","9️⃣","🔟"];
        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`📊 ${question}`)
          .setDescription(rawOpts.map((o, idx) => `${emojis[idx]} ${o}`).join("\n"))
          .setFooter({ text: `Sondage par ${i.user.username}${endsAt ? ` • Se termine ${endsAt.toLocaleString("fr-FR")}` : ""}` })
          .setTimestamp();
        const msg = await i.editReply({ embeds: [e] });
        for (let idx = 0; idx < rawOpts.length; idx++) {
          await msg.react(emojis[idx]!).catch(() => {});
        }
        await db.poll.create({
          data: { channelId: i.channelId!, authorId: i.user.id, question, options: JSON.stringify(rawOpts), messageId: msg.id, endsAt },
        });
        break;
      }

      // ── REMIND ───────────────────────────────────────────────────────────
      case "remind": {
        const durStr  = i.options.getString("durée", true);
        const message = i.options.getString("message", true);
        const ms      = parseDuration(durStr);
        if (!ms || ms < 10_000) {
          await i.reply({ embeds: [em.err("Durée invalide ou trop courte (min 10s). Exemples : `30m`, `2h`, `1d`")], flags: MessageFlags.Ephemeral });
          return;
        }
        const remindAt = new Date(Date.now() + ms);
        await db.reminder.create({ data: { userId: i.user.id, channelId: i.channelId!, message, remindAt } });
        clock.reminders.note(remindAt);
        await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.green)
          .setTitle("⏰ Rappel créé !")
          .setDescription(`Je vous rappellerai ${tsR(remindAt)}\n\n> *${message}*`)
          .setFooter({ text: "AdVision Studio • Rappels" })
          .setTimestamp()], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── ANNOUNCE ─────────────────────────────────────────────────────────
      case "announce": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const announceSalon   = i.options.getChannel("salon")?.id ?? i.channelId ?? "";
        const announcePingAll = i.options.getBoolean("ping_everyone") ?? false;
        const announcePingHere= i.options.getBoolean("ping_here") ?? false;
        const announceTemplate= i.options.getString("modele") ?? "classic";
        if ((announcePingAll || announcePingHere) && !(i.memberPermissions?.has(PermissionFlagsBits.MentionEveryone) || i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || i.memberPermissions?.has(PermissionFlagsBits.Administrator))) {
          await i.reply({ embeds: [em.err("Les mentions @everyone / @here sont réservées à la direction (permission de gérer le serveur).")], flags: MessageFlags.Ephemeral });
          return;
        }

        // Encoder les options dans le customId pour les retrouver au submit
        const pingMode = announcePingAll ? "everyone" : announcePingHere ? "here" : "none";
        const modalId  = `announce_modal:${announceSalon}:${pingMode}:${announceTemplate}`;

        const modal = new ModalBuilder().setCustomId(modalId);

        // ── Modals dédiés selon le template ──────────────────────────────
        if (announceTemplate === "reglement") {
          modal.setTitle("📜 Publier le règlement");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre").setStyle(TextInputStyle.Short)
                .setValue("📋 Règlement du serveur").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("regles").setLabel("Contenu du règlement").setStyle(TextInputStyle.Paragraph)
                .setValue("*Applicable à tous les membres. Rester sur le serveur vaut acceptation.*\n\n**1️⃣ · Respect** — Aucune insulte, harcèlement ou discrimination. Chaque membre mérite un environnement sain et bienveillant.\n**2️⃣ · Contenu** — Ni spam, ni publicité non autorisée, ni contenu NSFW ou inapproprié sous quelque forme que ce soit.\n**3️⃣ · Salons** — Respectez le thème de chaque salon et évitez le flood ou les messages répétitifs.\n**4️⃣ · Identité** — Pseudo et avatar corrects en toutes circonstances. Le staff peut imposer une modification.\n**5️⃣ · Vie privée** — Ne partagez jamais d\'informations personnelles, les vôtres ou celles des autres membres.\n**6️⃣ · Modération** — Les décisions du staff sont définitives. Toute contestation se fait uniquement via ticket.\n**7️⃣ · Sanctions** — Avertissement › Mute › Kick › Ban selon la gravité et la récidive.\n\n> ✅ Une question ? Un problème ? Ouvrez un ticket, nous sommes là.\n*🌐 L\'équipe — AdVision Studio*").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("image").setLabel("URL bannière (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://...").setRequired(false).setMaxLength(500)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("thumbnail").setLabel("URL miniature (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://...").setRequired(false).setMaxLength(500)
            ),
          );

        } else if (announceTemplate === "recrutement") {
          modal.setTitle("👥 Ouvrir le recrutement");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre").setStyle(TextInputStyle.Short)
                .setValue("👥 Recrutements ouverts").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("postes").setLabel("Contenu du recrutement").setStyle(TextInputStyle.Paragraph)
                .setValue("*AdVision Studio recherche des personnes motivées et investies, prêtes à s\'engager sur la durée.*\n\nNous croyons en l\'évolution interne — chaque membre a la possibilité de progresser et de prendre des responsabilités au fil du temps.\n\n**🏆 Direction**\n> 👑 **Co-fondateur** — Participe aux décisions et représente AdVision Studio.\n> 🏅 **Responsable** — Encadre les équipes et assure le bon fonctionnement.\n\n**⚙️ Terrain**\n> ⭐ **Membre confirmé** — Pilier de l\'équipe, référent pour les nouveaux.\n> 🌱 **Membre débutant** — Accompagné et formé dès son arrivée.\n\n**📌 Nous recherchons des personnes qui respectent leurs engagements, souhaitent progresser et s\'investissent dans l\'équipe.**").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("candidature").setLabel("Comment postuler ?").setStyle(TextInputStyle.Short)
                .setPlaceholder("Lien d'invitation Discord ou instructions").setRequired(false).setMaxLength(300)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("images").setLabel("Images — grande | miniature (séparées par |)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://banniere.png | https://logo.png").setRequired(false).setMaxLength(500)
            ),
          );

        } else if (announceTemplate === "entreprise") {
          modal.setTitle("🏢 Présentation entreprise");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre").setStyle(TextInputStyle.Short)
                .setValue("🎬 AdVision Studio").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("description").setLabel("Contenu de la présentation").setStyle(TextInputStyle.Paragraph)
                .setValue("*AdVision Studio propose du montage vidéo et la création de serveurs Discord, pour les entreprises, les marques, les créateurs et les communautés.*\n\n**🎬 Nos prestations**\nMontage vidéo · Création de serveurs Discord\n\n> 💬 Chaque projet est étudié individuellement : tarif, délai et faisabilité sont confirmés après étude. Ouvrez un ticket pour nous présenter votre projet !").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("contact").setLabel("Lien / contact (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("Lien d'invitation Discord ou autre contact").setRequired(false).setMaxLength(300)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("images").setLabel("Images — grande | miniature (séparées par |)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://banniere.png | https://logo.png").setRequired(false).setMaxLength(500)
            ),
          );

        } else if (announceTemplate === "realisation") {
          modal.setTitle("🖼️ Nouvelle réalisation");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre").setStyle(TextInputStyle.Short)
                .setValue("🖼️ Nouvelle réalisation AdVision Studio !").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("description").setLabel("Contenu").setStyle(TextInputStyle.Paragraph)
                .setValue("Une nouvelle réalisation vient d'être ajoutée à notre salon 🖼️・réalisations !\n\nDécouvrez ce que notre équipe a créé pour ce client.\n\n*Vous aussi, présentez-nous votre projet : ouvrez un ticket ! 🎬*").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("image_url").setLabel("URL de l'aperçu (optionnel)").setStyle(TextInputStyle.Short)
                .setValue("").setRequired(false).setMaxLength(500)
                .setPlaceholder("https://... (capture ou lien de la réalisation)")
            ),
          );

        } else if (announceTemplate === "guide_employe") {
          // Guide employé auto-généré — 5 sections prise de service / absences / commandes / ticket / grades
          modal.setTitle("👔 Poster le Guide Employé");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder()
                .setCustomId("titre")
                .setLabel("Titre (vide = titre par défaut)")
                .setStyle(TextInputStyle.Short)
                .setValue("")
                .setRequired(false)
                .setMaxLength(100)
            ),
          );

        } else if (announceTemplate === "partenariat") {
          modal.setTitle("🤝 Annonce partenariat");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre").setStyle(TextInputStyle.Short)
                .setValue("🤝 Nos partenaires").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("partenaire").setLabel("Contenu de l\'annonce partenariat").setStyle(TextInputStyle.Paragraph)
                .setValue("*AdVision Studio s\'associe à des structures qui partagent nos valeurs de qualité et de professionnalisme.*\n\n─────────────────────\n**Nom du partenaire**\n\nDécrivez ici l\'activité de votre partenaire et ce qui vous a donné envie de collaborer avec lui.\n\n> ✅ Point fort n°1\n> ✅ Point fort n°2\n> ✅ Point fort n°3\n\n🔗 **Rejoindre :** [ici](https://discord.gg/exemple)\n─────────────────────\n*Intéressé par un partenariat avec AdVision Studio ? Ouvrez un ticket. 🌐*").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("lien").setLabel("Lien Discord du partenaire (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://discord.gg/...").setRequired(false).setMaxLength(300)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("images").setLabel("Images — grande | miniature (séparées par |)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://banniere.png | https://logo.png").setRequired(false).setMaxLength(500)
            ),
          );

        } else {
          // Modal générique pour les autres templates
          modal.setTitle("📢 Créer une annonce");
          modal.addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("titre").setLabel("Titre de l'annonce").setStyle(TextInputStyle.Short)
                .setPlaceholder("Ex : Mise à jour importante").setRequired(true).setMaxLength(256)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("description").setLabel("Contenu (retours à la ligne supportés)").setStyle(TextInputStyle.Paragraph)
                .setPlaceholder("Contenu de l'annonce...").setRequired(true).setMaxLength(4000)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("couleur").setLabel("Couleur hex (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("Ex : #C9CDD4, vide = couleur du modèle").setRequired(false).setMaxLength(7)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("image").setLabel("URL image principale (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://...").setRequired(false).setMaxLength(500)
            ),
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("thumbnail").setLabel("URL thumbnail / footer (optionnel)").setStyle(TextInputStyle.Short)
                .setPlaceholder("https://... ou texte footer après | ex: url | Staff AdVision Studio").setRequired(false).setMaxLength(500)
            ),
          );
        }

        await i.showModal(modal);
        break;
      }

      // ── AFK ──────────────────────────────────────────────────────────────
      case "afk": {
        const reason = (i.options.getString("raison") ?? "AFK").slice(0, 200);
        await db.afk.upsert({ where: { userId: i.user.id }, create: { userId: i.user.id, reason }, update: { reason, since: new Date() } });
        await i.reply({ embeds: [new EmbedBuilder().setColor(COLORS.gray).setDescription(`💤 Vous êtes maintenant AFK : *${reason}*\nJe vous retirerai votre AFK dès que vous écrirez un message.`)], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── AFK REMOVE ───────────────────────────────────────────────────────
      case "afk_remove": {
        const del = await db.afk.deleteMany({ where: { userId: i.user.id } });
        if (del.count === 0) {
          await i.reply({ embeds: [em.err("Vous n'êtes pas AFK.")], flags: MessageFlags.Ephemeral });
          return;
        }
        await i.reply({ embeds: [em.ok("👋 AFK retiré !")], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── SUGGEST ──────────────────────────────────────────────────────────
      case "suggest": {
        const content = i.options.getString("suggestion", true);
        if (!cfg?.suggestionChannel) {
          await i.reply({ embeds: [em.err("Aucun salon de suggestions configuré.\nUtilisez `/admin serveur suggestions` ou `/setup` → Général.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const ch = i.guild?.channels.cache.get(cfg.suggestionChannel) as TextChannel | undefined;
        if (!ch) { await i.reply({ embeds: [em.err("Le salon de suggestions est introuvable.")], flags: MessageFlags.Ephemeral }); return; }

        const lastSuggestion = await db.suggestion.findFirst({ orderBy: { number: "desc" } });
        const suggestion = await db.suggestion.create({
          data: {
            number:   (lastSuggestion?.number ?? 0) + 1,
            authorId: i.user.id,
            content,
          },
        });
        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`💡 Suggestion #${suggestion.number}`)
          .setDescription(content)
          .setAuthor({ name: i.user.displayName, iconURL: i.user.displayAvatarURL({ size: 256, extension: "png", forceStatic: true }) })
          .addFields({ name: "Statut", value: "⏳ En attente de validation", inline: true })
          .setFooter({ text: "Votez avec 👍 ou 👎" })
          .setTimestamp();

        const msg = await ch.send({ embeds: [e] });
        await msg.react("👍").catch(() => {});
        await msg.react("👎").catch(() => {});
        await db.suggestion.update({ where: { id: suggestion.id }, data: { messageId: msg.id } });
        await i.reply({ embeds: [em.ok("✅ Suggestion envoyée ! La communauté peut voter.")], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── STICKY ───────────────────────────────────────────────────────────
      case "sticky": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const message = i.options.getString("message", true);
        await db.stickyMessage.upsert({
          where:  { channelId: i.channelId! },
          create: { channelId: i.channelId!, content: message, isActive: true },
          update: { content: message, isActive: true, lastMsgId: null },
        });
        await i.reply({ embeds: [em.ok("📌 Message collant activé dans ce salon !")], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── UNSTICKY ─────────────────────────────────────────────────────────
      case "unsticky": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const sticky = await db.stickyMessage.findUnique({ where: { channelId: i.channelId! } });
        if (!sticky?.isActive) { await i.reply({ embeds: [em.err("Aucun message collant actif dans ce salon.")], flags: MessageFlags.Ephemeral }); return; }
        await db.stickyMessage.update({ where: { channelId: i.channelId! }, data: { isActive: false } });
        await i.reply({ embeds: [em.ok("📌 Message collant désactivé.")], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── GIVEAWAY ─────────────────────────────────────────────────────────
      case "giveaway": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const prize   = i.options.getString("lot", true);
        const durStr  = i.options.getString("durée", true);
        const winners = i.options.getInteger("gagnants") ?? 1;
        const desc    = i.options.getString("description") ?? "";
        const ms      = parseDuration(durStr);
        if (!ms || ms < 10_000) { await i.reply({ embeds: [em.err("Durée invalide (min 10s).")], flags: MessageFlags.Ephemeral }); return; }
        const endsAt = new Date(Date.now() + ms);

        await i.deferReply({ flags: MessageFlags.Ephemeral });

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId("gw:enter:TEMP").setLabel("Participer 🎉").setStyle(ButtonStyle.Success),
        );
        const e = new EmbedBuilder()
          .setColor(COLORS.gold)
          .setTitle(`🎉 GIVEAWAY — ${prize}`)
          .setDescription(
            `${desc ? `${desc}\n\n` : ""}` +
            `Cliquez sur le bouton ci-dessous pour participer !\n\n` +
            `⏰ Se termine ${tsR(endsAt)}`
          )
          .addFields(
            { name: "🏆 Gagnant(s)",  value: String(winners), inline: true },
            { name: "👤 Organisé par", value: i.user.toString(), inline: true },
            { name: "📊 Participants", value: "0", inline: true },
          )
          .setFooter({ text: "AdVision Studio • Giveaway" })
          .setTimestamp(endsAt);

        const ch  = i.channel as TextChannel;
        const msg = await ch.send({ embeds: [e], components: [row] });

        const gw = await db.giveaway.create({
          data: { channelId: i.channelId!, messageId: msg.id, hostId: i.user.id, prize, description: desc, winnersCount: winners, endsAt },
        });

        clock.giveaways.note(endsAt);
        // Mettre à jour le customId avec le vrai ID du giveaway
        const realRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`gw:enter:${gw.id}`).setLabel("Participer 🎉").setStyle(ButtonStyle.Success),
        );
        await msg.edit({ components: [realRow] }).catch(() => {});

        await i.editReply({ embeds: [em.ok(`✅ Giveaway créé : **${prize}** — se termine ${tsR(endsAt)}`)] });
        break;
      }

      // ── GIVEAWAY REROLL ──────────────────────────────────────────────────
      case "giveaway_reroll": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les messages** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const msgId = i.options.getString("message_id", true);
        const gw    = await db.giveaway.findFirst({ where: { messageId: msgId } });
        if (!gw) { await i.reply({ embeds: [em.err("Giveaway introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        const parts: string[] = safeJsonParse<string[]>(gw.participants, []);
        if (parts.length === 0) { await i.reply({ embeds: [em.err("Aucun participant.")], flags: MessageFlags.Ephemeral }); return; }
        const winners: string[] = [];
        const pool = [...parts];
        for (let j = 0; j < Math.min(gw.winnersCount, pool.length); j++) {
          const idx = Math.floor(Math.random() * pool.length);
          winners.push(pool.splice(idx, 1)[0]!);
        }
        await (i.channel as TextChannel).send({ content: `🎲 **Nouveau tirage !** Gagnant(s) : ${winners.map(w => `<@${w}>`).join(", ")}` }).catch(() => {});
        await i.reply({ embeds: [em.ok(`✅ Nouveau tirage effectué !`)], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── USERINFO ─────────────────────────────────────────────────────────
      case "userinfo": {
        import("discord.js").then(() => {}); // type hint
        const targetMember = (i.options.getMember("membre") ?? i.member) as GuildMember;
        const user         = targetMember.user;
        await i.deferReply();
        const roles = targetMember.roles?.cache
          .filter(r => r.id !== i.guildId)
          .map(r => r.toString())
          .join(", ") || "Aucun";
        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`👤 ${targetMember.displayName}`)
          .setThumbnail(user.displayAvatarURL({ size: 256 }))
          .addFields(
            { name: "🆔 ID",             value: user.id,                                                              inline: true },
            { name: "📛 Pseudo serveur", value: targetMember.displayName,                                             inline: true },
            { name: "🤖 Bot ?",           value: user.bot ? "Oui" : "Non",                                            inline: true },
            { name: "📅 Compte créé",    value: `<t:${Math.floor(user.createdAt.getTime()/1000)}:D>`,                inline: true },
            { name: "📅 A rejoint le",   value: `<t:${Math.floor((targetMember.joinedAt ?? new Date()).getTime()/1000)}:D>`, inline: true },
            { name: "🎭 Rôles",          value: roles.slice(0, 1024) || "Aucun",                                     inline: false },
          )
          .setFooter({ text: "AdVision Studio • Infos membre" })
          .setTimestamp();
        await i.editReply({ embeds: [e] });
        break;
      }

      // ── SERVERINFO ───────────────────────────────────────────────────────
      case "serverinfo": {
        await i.deferReply();
        const g = i.guild!;
        const channels  = g.channels.cache;
        const textCount = channels.filter(c => c.type === ChannelType.GuildText).size;
        const voiceCount= channels.filter(c => c.type === ChannelType.GuildVoice).size;
        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`🏠 ${g.name}`)
          .setThumbnail(g.iconURL({ extension: "png", size: 256 }) ?? null)
          .addFields(
            { name: "🆔 ID",            value: g.id,                                                       inline: true },
            { name: "👑 Propriétaire",  value: `<@${g.ownerId}>`,                                          inline: true },
            { name: "📅 Créé le",       value: `<t:${Math.floor(g.createdAt.getTime()/1000)}:D>`,         inline: true },
            { name: "👥 Membres",        value: `${num(g.memberCount)}`,                                   inline: true },
            { name: "💬 Salons texte",   value: String(textCount),                                         inline: true },
            { name: "🔊 Salons vocaux",  value: String(voiceCount),                                        inline: true },
            { name: "🎭 Rôles",          value: String(g.roles.cache.size),                                inline: true },
            { name: "😀 Emojis",         value: String(g.emojis.cache.size),                               inline: true },
            { name: "🚀 Boosts",         value: String(g.premiumSubscriptionCount ?? 0),                  inline: true },
            { name: "📊 Niveau boost",  value: String(g.premiumTier),                                      inline: true },
            { name: "🔒 Vérification",  value: g.verificationLevel.toString(),                             inline: true },
          )
          .setImage(g.bannerURL({ size: 1024 }) ?? null)
          .setFooter({ text: "AdVision Studio • Infos serveur" })
          .setTimestamp();
        await i.editReply({ embeds: [e] });
        break;
      }

      // ── AVATAR ───────────────────────────────────────────────────────────
      case "avatar": {
        const target = i.options.getUser("membre") ?? i.user;
        const url    = target.displayAvatarURL({ size: 4096 });
        const e = new EmbedBuilder()
          .setColor(COLORS.blue)
          .setTitle(`🖼️ Avatar de ${target.username}`)
          .setImage(url)
          .addFields(
            { name: "PNG",  value: `[Lien](${target.displayAvatarURL({ size: 4096, extension: "png" })})`,  inline: true },
            { name: "WEBP", value: `[Lien](${target.displayAvatarURL({ size: 4096, extension: "webp" })})`, inline: true },
          );
        await i.reply({ embeds: [e] });
        break;
      }

      // ── ROLEINFO ─────────────────────────────────────────────────────────
      case "roleinfo": {
        const roleRaw  = i.options.getRole("role", true);
        const role     = i.guild?.roles.cache.get(roleRaw.id) ?? roleRaw;
        const isRole   = "hexColor" in role;
        const members  = i.guild?.members.cache.filter(m => m.roles.cache.has(role.id)).size ?? 0;
        const e = new EmbedBuilder()
          .setColor(role.color || 0x3498DB)
          .setTitle(`🎭 ${role.name}`)
          .addFields(
            { name: "🆔 ID",            value: role.id,                                                           inline: true },
            { name: "🎨 Couleur",       value: isRole ? (role as Role).hexColor : "#000000", inline: true },
            { name: "📅 Créé le",       value: isRole ? `<t:${Math.floor((role as Role).createdAt.getTime()/1000)}:D>` : "—", inline: true },
            { name: "👥 Membres",        value: String(members),                                                   inline: true },
            { name: "📌 Mentionnable",  value: role.mentionable ? "Oui" : "Non",                                 inline: true },
            { name: "📌 Affiché sépt.", value: role.hoist ? "Oui" : "Non",                                      inline: true },
            { name: "🤖 Géré par bot",  value: role.managed ? "Oui" : "Non",                                    inline: true },
            { name: "📊 Position",      value: String(role.position),                                             inline: true },
          );
        await i.reply({ embeds: [e] });
        break;
      }

      // ── ROLEREACTION ─────────────────────────────────────────────────────
      case "rolereaction": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const msgId = i.options.getString("message_id", true);
        const emoji = i.options.getString("emoji", true);
        const role  = i.options.getRole("role", true);
        await db.reactionRole.upsert({
          where:  { messageId_emoji: { messageId: msgId, emoji } },
          create: { channelId: i.channelId!, messageId: msgId, emoji, roleId: role.id },
          update: { roleId: role.id },
        });
        // Ajouter la réaction au message
        const ch = i.channel as TextChannel;
        const msg = await ch.messages.fetch(msgId).catch(() => null);
        if (msg) await msg.react(emoji).catch(() => {});
        await i.reply({ embeds: [em.ok(`✅ Réaction ${emoji} → ${role} ajoutée sur le message \`${msgId}\``)], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── ROLEREACTION REMOVE ───────────────────────────────────────────────
      case "rolereaction_remove": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les rôles** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        const msgId = i.options.getString("message_id", true);
        const emoji = i.options.getString("emoji", true);
        const del = await db.reactionRole.deleteMany({ where: { messageId: msgId, emoji } });
        if (del.count === 0) { await i.reply({ embeds: [em.err("Rôle réaction introuvable.")], flags: MessageFlags.Ephemeral }); return; }
        await i.reply({ embeds: [em.ok(`✅ Rôle réaction ${emoji} supprimé.`)], flags: MessageFlags.Ephemeral });
        break;
      }

      // ── COUNTING RESET ────────────────────────────────────────────────────
      case "counting_reset": {
        if (!i.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
          await i.reply({ embeds: [em.err("Permission **Gérer les salons** requise.")], flags: MessageFlags.Ephemeral });
          return;
        }
        await db.config.updateMany({ data: { countingCurrent: 0 } });
        await i.reply({ embeds: [em.ok("🔢 Compteur remis à zéro !")] });
        break;
      }
    }
  },
} satisfies Command;
