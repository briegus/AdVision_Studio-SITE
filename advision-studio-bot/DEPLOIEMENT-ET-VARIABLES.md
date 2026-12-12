# AdVision Studio — guide de déploiement (bot + site classique + site AI)

## Guide simple (dans l'ordre — rien n'est déployé tant que vous n'avez pas dit oui)
1. **Neon** : créer une branche/sauvegarde → `npm run db:diff` (doit n'afficher que des `CREATE`) → `npm run db:apply`. (§3)
2. **Render** : variables du §2.A. Mettre `ORION_ENABLED=false` pour commencer.
3. **GitHub** : remplacer le contenu du dépôt du bot par l'archive `advision-studio-bot-FINAL.zip` (moins de 100 fichiers). Render redéploie. Vérifier que le site classique et le bot Discord fonctionnent comme avant.
4. **Netlify (site AI)** : déployer `advision-studio-ai-FINAL.zip`. Aucune variable à ajouter. **Netlify (site classique)** : rien à changer.
5. **Render** : `ORION_ENABLED=true` → redéployer. 6. Faire les tests réels du §5.


Un seul bot Discord/backend (Render), une seule base (Neon), un seul système de comptes (`SiteUser`/`SiteSession`), deux sites (classique et AI/Orion).
**Rien n'est déployé ni modifié sans votre accord.** Les secrets vivent UNIQUEMENT dans les variables d'environnement Render ; Netlify n'en reçoit aucun.

## 1. Pourquoi « l'IA ne marche pas » — les 5 causes possibles (à vérifier dans cet ordre)
1. **Archive précédente** : l'hôte Netlify `…invalid` y était resté. Corrigé : le site AI pointe maintenant sur `https://advision-studio-bot.onrender.com` (`netlify.toml` + `config.js`). Redéployer le site AI avec la nouvelle archive.
2. **`ORION_ENABLED`** : dans `render.yaml` il vaut `false` par défaut. Sans `true`, le chat répond « indisponible ». Mettre `true` sur Render.
3. **`ORION_API_KEY`** (clé Groq) absente → Orion indisponible.
4. **`AI_SITE_ORIGINS`** absente ou différente de l'adresse exacte du site AI (https, sans « / » final) → connexion et chat refusés (403).
5. **Tables Neon non créées** (§3) : le bot refuse alors de démarrer (l'ancien déploiement reste en ligne) ; les quotas ne peuvent pas être lus (réponse 503 `ai_unavailable`).

## 2. Variables d'environnement (noms vérifiés dans le code : `process.env` / `loadAiConfig`)
Valeurs de votre projet : bot `https://advision-studio-bot.onrender.com` · site classique `https://advision-studio.netlify.app` · site AI `https://advision-studio-ai.netlify.app` (toutes les URLs SANS « / » final).

### 2.A Render — bot commun (service `advision-studio-bot` → Environment) — SEUL endroit des secrets
**Base et Discord**
| Nom | Valeur attendue | Utilité | Oblig. |
|---|---|---|---|
| `DATABASE_URL` | URL Neon `postgresql://…?sslmode=require` **déjà en place : ne pas la changer** (le `.env.example` conseille l'URL sans pooler, ce guide parlait d'URL « pooled » ; gardez celle qui fonctionne aujourd'hui) | base de données | **Oui** |
| `DIRECT_URL` | URL Neon directe (sans `-pooler`) | commandes `db:diff` / `db:apply` (CLI Prisma) | Oui pour migrer |
| `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID` | identifiants du bot Discord | connexion et commandes | **Oui** |
| `NODE_ENV` | `production` | mode production (CORS strict, cookies Secure) | **Oui** |
| `PORT` | fourni par Render | port HTTP | Auto |
| `RENDER_EXTERNAL_URL` | fourni par Render (ou `SELF_PING_URL`) | auto-ping anti-veille | Auto |
| `API_PUBLIC_URL` | `https://advision-studio-bot.onrender.com` | adresse publique du bot (retours OAuth, liens) ; sur Render elle se déduit de `RENDER_EXTERNAL_URL` si absente | Recommandée |
| `TRUST_PROXY_HOPS` | nombre de proxys devant le bot (Render : valeur déjà en place) | adresse IP réelle pour les limites | Déjà en place |
| `DEPLOY_COMMANDS_ON_START`, `SCHEMA_CHECK`, `NEWS_SYNC_ENABLED`, `NOTIFY_CHANNEL_ID`, `REALISATIONS_CHANNEL_ID`, `BOT_LOGO_URL`, `EMOJI_TITLES`, `RETENTION_DEMANDES_MONTHS`, `ALERT_WEBHOOK_URL` | réglages facultatifs existants (défauts sûrs ; `SCHEMA_CHECK` : laisser par défaut = strict) | divers | Non |
**CORS et comptes**
| Nom | Valeur | Utilité | Oblig. |
|---|---|---|---|
| `ALLOWED_ORIGINS` | `https://advision-studio.netlify.app` | CORS du **site classique et de l'admin uniquement** (n'y mettez PAS le site AI) | **Oui** |
| `AI_SITE_ORIGINS` | `https://advision-studio-ai.netlify.app` | origine du site AI : connexion par cookie, protection CSRF, chat Orion (l'ancien nom `ORION_ALLOWED_ORIGINS` n'est lu que par le chat, PAS par la connexion par cookie : utilisez `AI_SITE_ORIGINS`) | **Oui** |
| `VERIFY_SECRET` | longue chaîne aléatoire (déjà en place : ne pas la changer, sinon les codes en cours sont invalidés) | signature/hachage des codes et jetons | **Oui** |
| `ADMIN_PASSWORD` / `ADMIN_USERS` | déjà en place | administration (séparée des comptes utilisateurs) | Oui (au moins l'un) |
| `ADMIN_REQUIRE_2FA`, `ADMIN_2FA_RESET`, `TWO_FACTOR_KEY` | réglages 2FA admin existants | sécurité admin | Non |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DISCORD_CLIENT_SECRET` | déjà en place | connexion Google / Discord | Non (sinon boutons indisponibles) |
**E-mail (connexion par code — déjà fonctionnelle, à ne pas toucher)**
| Nom | Valeur | Utilité | Oblig. |
|---|---|---|---|
| `BREVO_API_KEY` (ou `RESEND_API_KEY`), `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`, `STUDIO_NOTIFY_EMAIL` | déjà en place | envoi des codes et notifications | **Oui** pour le code e-mail |
**Orion (Groq + Tavily)**
| Nom | Valeur | Utilité | Oblig. |
|---|---|---|---|
| `ORION_ENABLED` | `true` | active Orion (défaut : désactivé) | **Oui** |
| `ORION_PROVIDER` | `groq` (défaut) | fournisseur | Non |
| `ORION_API_KEY` | clé Groq `gsk_…` | appels au modèle | **Oui** |
| `ORION_MODEL` | `openai/gpt-oss-120b` (défaut du préréglage Groq) | modèle | Non |
| `ORION_BASE_URL` | `https://api.groq.com/openai/v1` (défaut) | adresse de l'API | Non |
| `ORION_SEARCH_API_KEY` | clé Tavily `tvly-…` | recherche Web (sans elle : déclarée indisponible) | Non, mais requise pour la recherche |
| `ORION_SEARCH_PROVIDER` | `tavily` (défaut) | fournisseur de recherche | Non |
| `ORION_USER_PER_MINUTE` · `ORION_USER_DAILY_REQUESTS` · `ORION_USER_DAILY_TOKENS` | `4` · `15` · `20000` | quotas par utilisateur (jour : Neon) | Non |
| `ORION_SEARCH_USER_DAILY` · `ORION_SEARCH_MONTHLY` · `ORION_SEARCH_MAX_RESULTS` · `ORION_SEARCH_TIMEOUT_MS` | `5` · `850` · défauts | quotas et réglages de recherche | Non |
| `ORION_DEFAULT_EFFORT` | `medium` (défaut) | niveau par défaut (low/medium/high) | Non |
| `ORION_FREE_TIER_ONLY` | `true` (défaut) : plafonne aux limites gratuites Groq ; ne mettre `false` qu'en connaissance de cause | sécurité de coût | Non |
| `ORION_LIMIT_RPM/RPD/TPM/TPD`, `ORION_LIMIT_SAFETY`, `ORION_MAX_CONCURRENT`, `ORION_TIMEOUT_MS`, `ORION_MAX_BODY_BYTES`, `ORION_MAX_OUTPUT_LOW/MEDIUM/HIGH`, `ORION_CONTEXT_TOKENS`, `ORION_MODEL_CONTEXT_TOKENS`, `ORION_MAX_TOKENS_PARAM`, `ORION_TEMPERATURE`, `ORION_SYSTEM_PROMPT` | défauts | réglages fins | Non |
| `AI_API_KEY`, `AI_PROVIDER`, `AI_API_URL`, `AI_MODEL` | **ancienne** assistance du bot Discord (`/assistant`), sans lien avec Orion | facultatives, existantes | Non |

### 2.B Netlify — site classique (`https://advision-studio.netlify.app`)
| Nom | Valeur | Utilité | Oblig. |
|---|---|---|---|
| `VITE_API_URL` | `https://advision-studio-bot.onrender.com` | adresse du bot (PUBLIQUE par nature ; déjà en place) | **Oui** |
| `ADVISION_BOT_API_URL` | `https://advision-studio-bot.onrender.com/api/site/v1` | passerelle actualités (fonction `news-admin`) | Selon usage actuel |
| `ADVISION_BOT_API_KEY` | clé `advk_…` créée dans Admin (SECRÈTE : variable Netlify « secret ») | idem | Selon usage actuel |
| `SITE_URL` | facultatif | URL du site | Non |
Le site classique n'a **pas été modifié** : ne rien changer ici.

### 2.C Netlify — site AI (`https://advision-studio-ai.netlify.app`)
**Aucune variable.** L'adresse du bot est publique et écrite dans `netlify.toml` (proxy `/api/*`) et `config.js` (`apiOrigin`). Aucune clé API (Groq, Tavily…) ne doit y figurer.

## 3. Neon — 6 nouvelles tables (ajout seul, rien n'est supprimé ni modifié)
Quotas : `AiUsageDaily`, `AiUsageGlobalDaily`, `AiSearchUsage`. Historique et mémoire : `AiConversation`, `AiMemory`, `AiUserPref`. Aucune clé étrangère vers les tables existantes ; aucune table existante n'est modifiée. Le bot refuse de démarrer (l'ancien déploiement reste en ligne) tant que ces tables n'existent pas.
**Étapes (à faire par vous, avec votre accord) :**
1. Neon → Branches → créer un instantané/branche de sauvegarde.
2. Sur votre ordinateur (avec `DATABASE_URL` et `DIRECT_URL` dans `.env`) : `npm install` puis `npm run db:diff` — affiche ce qui changerait, lecture seule. Vous ne devez voir QUE des `CREATE TABLE "Ai…"` et un `CREATE INDEX`. S'il apparaît un `DROP`, **arrêtez-vous**.
3. `npm run db:apply` — crée les tables (sans `--accept-data-loss`).
Alternative : coller le SQL ci-dessous dans l'éditeur SQL de Neon (idempotent : `IF NOT EXISTS`, relançable sans risque) :
```sql
CREATE TABLE IF NOT EXISTS "AiUsageDaily" (
    "userId" TEXT NOT NULL, "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0, "tokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiUsageDaily_pkey" PRIMARY KEY ("userId","day"));
CREATE TABLE IF NOT EXISTS "AiUsageGlobalDaily" (
    "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0, "tokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiUsageGlobalDaily_pkey" PRIMARY KEY ("day"));
CREATE TABLE IF NOT EXISTS "AiSearchUsage" (
    "key" TEXT NOT NULL, "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiSearchUsage_pkey" PRIMARY KEY ("key"));
CREATE INDEX IF NOT EXISTS "AiUsageDaily_day_idx" ON "AiUsageDaily"("day");
CREATE TABLE IF NOT EXISTS "AiConversation" (
    "userId" TEXT NOT NULL, "id" TEXT NOT NULL, "title" TEXT NOT NULL, "payload" TEXT NOT NULL,
    "clientUpdated" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("userId","id"));
CREATE TABLE IF NOT EXISTS "AiMemory" (
    "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiMemory_pkey" PRIMARY KEY ("id"));
CREATE TABLE IF NOT EXISTS "AiUserPref" (
    "userId" TEXT NOT NULL, "memoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiUserPref_pkey" PRIMARY KEY ("userId"));
CREATE INDEX IF NOT EXISTS "AiConversation_userId_clientUpdated_idx" ON "AiConversation"("userId","clientUpdated");
CREATE INDEX IF NOT EXISTS "AiMemory_userId_createdAt_idx" ON "AiMemory"("userId","createdAt");
```
Ce SQL a été exécuté sur un PostgreSQL 16 local (relancé deux fois : idempotent ; une table existante et sa ligne sont restées intactes). Il est écrit à la main d'après le schéma : la référence officielle reste `npm run db:diff`.

## 4. Ordre de déploiement
1. Sauvegarde Neon (§3.1) → tables (§3.2–3.3).
2. Render : ajouter les variables (§2) avec `ORION_ENABLED=false` pour commencer.
3. GitHub : mettre à jour le dépôt du bot (cette archive contient moins de 100 fichiers : glisser son contenu tel quel ; `tests/` est livré à part, optionnel) → Render redéploie. Vérifier `/health` et que le site classique fonctionne comme avant.
4. Netlify : redéployer le site AI avec la nouvelle archive.
5. Render : `ORION_ENABLED=true` → redéployer.
6. Tests réels (§5).

## 5. Tests réels à faire par vous (non exécutables depuis l'environnement de travail)
Créer un compte / se connecter sur le site classique, puis sur le site AI (même compte) ; déconnexion ; chat Orion en Faible/Moyen/Élevé ; atteindre le quota du jour (message clair, pas d'erreur brute) ; redémarrer le service Render et vérifier que le compteur du jour n'est pas remis à zéro ; vérifier que le streaming et le cookie passent par le proxy Netlify (si le chat s'affiche d'un bloc ou si la connexion ne tient pas, le plan B est une Edge Function Netlify — à me demander) ; un compte non-admin ne doit pas accéder au panel Admin.

## 6. Ce qui a été testé — SIMULÉ vs RÉEL
**Simulé (doublures en mémoire, aucun service réel)** : 118 tests unitaires et 48 tests d'intégration (dont historique et mémoire) (comptes, sessions Bearer/cookie, CSRF par Origin, séparation admin/utilisateur, chat Orion Faible/Moyen/Élevé, quotas jour/minute, persistance du magasin de quotas, panne Groq/base → 503, course d'écriture P2002) ; 33 tests navigateur du site AI (dont synchronisation de l'historique, mémoire, import Word) (Chromium, serveur factice) ; SQL des 3 tables exécuté sur un PostgreSQL 16 local (création, relance idempotente, tables existantes intactes, mise à jour d'un compteur).
**Réel : RIEN n'a été testé avec Neon, Groq, Tavily, Render, Netlify, Google/Discord OAuth ni l'envoi d'e-mails.** **Audit du 8 décembre 2026** : `npm ci` + `tsc` ont été exécutés avec les vrais types (`@types/express`) : l'archive précédente échouait (`verificationFlow.ts` utilisait `Response` sans l'importer d'Express → `tsc` code 2 → le build Render échouait). Corrigé dans cette archive (une ligne d'import) ; `tsc --noEmit` passe maintenant sans erreur. Non vérifiable ici : `prisma generate` avec le moteur réel (le téléchargement des moteurs Prisma est bloqué dans l'environnement d'audit) ; le premier build Render reste le test final ; en cas d'erreur, l'ancien déploiement reste en ligne.
**Limites connues** : une session par site (pas de connexion unique automatique entre les deux sites) ; les limites par adresse IP sont partagées entre les visiteurs du site AI derrière le proxy Netlify ; le proxy Netlify limite une réponse à ~26 s.
## 7. Réduction du nombre de fichiers
Pour passer sous 100 fichiers, des modules ont été regroupés (même code, mêmes fonctions, rien supprimé) : Orion dans `src/orion/handler.mjs`, et de petits services/panneaux fusionnés dans leur fichier principal (repérables par le commentaire « fusionné depuis … »).

## 8. État réel des fonctions du site AI
Légende : **Réel** = testé avec les vrais services (rien pour l'instant) · **Simulé** = code exécuté contre des doublures · **Indisponible** = non fait.
| Fonction | Ce qui existe | Statut des tests |
|---|---|---|
| Connexion avec les comptes du site classique | Même `SiteUser`, cookie `HttpOnly` via le proxy Netlify | Simulé |
| Chat Orion 1.0 (Groq `openai/gpt-oss-120b`) | Streaming, erreurs, quotas Neon | Simulé — **aucun appel réel à Groq** |
| Niveaux Faible / Moyen / Élevé | Raisonnement + plafond de sortie (800 / 1500 / 2500) | Simulé |
| Recherche Web (Tavily) | Quota persistant, sources cliquables, résultats traités comme non fiables | Simulé — **jamais appelé en réel** |
| **Historique sur plusieurs appareils** | Conversations enregistrées dans Neon (`AiConversation`), fusion « dernière modification gagnante », suppression propagée, 200 conversations max, 500 000 caractères max par conversation, images jointes non synchronisées (texte seulement) ; isolation stricte entre comptes ; désactivable dans Privacy | Simulé (serveur : base en mémoire ; navigateur : vrai Chromium contre un faux serveur) — **pas de test sur Neon ni entre deux vrais appareils** |
| **Mémoire utilisateur** | Notes persistantes dans Neon (`AiMemory`, 50 max, 300 caractères), ajout/suppression dans Réglages → Memory ou via « Remember that … », **interrupteur on/off** (désactivée = rien n'est envoyé au modèle, notes conservées), injectée dans le prompt, jamais celle d'un autre compte ; si la base de mémoire tombe, le chat répond sans elle. **Orion n'ajoute pas de notes tout seul** (cela consommerait le quota Groq) | Simulé |
| Import Word (.docx) | Texte extrait dans le navigateur (sans envoyer le fichier brut), 10 Mo max ; images, tableaux mis en forme et styles ignorés | Simulé (fichiers .docx de test, pas de vrais documents Word complexes) |
| Import PDF | **Indisponible** : refus clair dans l'interface. Une extraction fiable demande une bibliothèque (pdf.js) que je n'ai pas pu télécharger ni tester ici | — |
| Images | **Indisponible** : `openai/gpt-oss-120b` est texte seul, l'interface refuse honnêtement | — |
| Recherche approfondie, création d'images | **Indisponibles** (grisées « Not available yet ») : impossible à tenir dans les quotas gratuits Groq/Tavily | — |
| Suppression du compte | Supprime aussi historique, mémoire et préférences Orion (suppression par le client **et** effacement RGPD demandé par l'administration, après correctif d'audit) ; en cas d'échec de la purge, le compte est tout de même supprimé et l'échec est écrit dans les logs Render et le journal d'audit ; les compteurs de quota sont conservés exprès | Simulé (code seulement) |
Changement de compte dans le même navigateur : les conversations locales de l'ancien compte sont effacées de CE navigateur (elles restent dans leur compte) pour ne jamais être envoyées vers un autre compte.
Le design et l'arrière-plan du site AI n'ont pas été modifiés (ajouts : un onglet « Memory » dans les réglages, qui reprend les styles existants). Le site classique n'a pas été modifié : ses 37 tests exécutables passent (2 autres nécessitent `react`/`typescript`, absents ici) ; son build n'a pas pu être rejoué.

## 9. Corrections apportées par l'audit du 8 décembre 2026 (code seulement, aucune action sur Neon, Render ou Netlify)
1. `src/services/verificationFlow.ts` : ajout de `import type { Response } from "express";` (sans lui, `tsc` échouait : 5 erreurs, 1 cause).
2. `src/orion/handler.mjs` (garde-fou) : revérification de « une requête à la fois par utilisateur » et du nombre de générations simultanées APRÈS les lectures en base (deux requêtes simultanées du même utilisateur passaient toutes les deux et dépassaient son quota du jour).
3. `src/api/authRoutes.ts` : purge des données Orion aussi lors de l'effacement RGPD demandé par l'administration ; l'échec de la purge est journalisé au lieu d'être avalé en silence.

## 10. Migration vers le nouveau serveur Discord (10 décembre 2026)
Nouvelle configuration : Client ID `1540472557902495754`, Guild ID `1579988035708133439`, invitation `https://discord.gg/PE4X8wg2Ch`.

**Variables Render (aucun secret à me transmettre)**
| Variable | Action |
|---|---|
| `DISCORD_TOKEN` | déjà renouvelé : ne rien faire |
| `DISCORD_CLIENT_ID` | `1540472557902495754` (vérifier) |
| `DISCORD_GUILD_ID` | `1579988035708133439` — **cause n°1 de l'erreur 50001** si elle pointe encore l'ancien serveur |
| `DISCORD_CLIENT_SECRET` | si vous l'avez réinitialisé dans le Developer Portal → OAuth2, mettre le nouveau ; sinon inchangé |
| `NOTIFY_CHANNEL_ID`, `REALISATIONS_CHANNEL_ID` | **supprimer** (anciens salons) ou mettre les nouveaux identifiants |
| `ALERT_WEBHOOK_URL` | **supprimer** (ancien webhook) ; le bot en recrée un seul si besoin |
| `ALLOWED_ORIGINS`, `AI_SITE_ORIGINS`, `DATABASE_URL`, `DIRECT_URL`, Groq/Tavily | inchangées |

**Developer Portal** : OAuth2 → vérifier que l'URL de redirection `https://advision-studio-bot.onrender.com/api/auth/discord/callback` est présente. Réinviter le bot avec les portées `bot` ET `applications.commands` (sans la seconde : 50001 au déploiement des commandes). Retirer le bot de l'ancien serveur s'il y est encore.

**Ce que le code corrige**
- `P2002 (id)` : la ligne `Config` « main » (réglages conservés) est désormais rattachée au nouveau serveur au lieu d'en créer une seconde (`ensureGuildConfig`). Rien n'est supprimé.
- `50001` : message explicatif au déploiement des commandes (serveur introuvable / portée manquante) ; le bot utilise `DISCORD_GUILD_ID` (et non plus « le premier serveur ») ; au démarrage, une ligne `[MIGRATION]` signale tout identifiant Discord périmé stocké dans Neon (salons, rôles, panneaux) sans rien modifier ; un webhook d'alerte périmé est remplacé automatiquement.

**Après le redéploiement (manuel)** : lire les logs `[MIGRATION]` ; refaire `/setup` (ou Admin → Réglages) pour choisir salons et rôles ; mettre `discordInviteUrl` sur la nouvelle invitation ; republier les panneaux (tickets, studio). Les anciens tickets/panneaux restent en base comme lignes orphelines (volontairement non supprimées).


---

## 11. Mode invité du site AI (ajouté le 11 décembre 2026)

Un visiteur sans compte peut utiliser Orion avec des limites réduites, **appliquées par le serveur** (jamais par le navigateur).

| Règle invité | Valeur par défaut | Variable (facultative) |
|---|---|---|
| Messages par jour et par invité | 5 | `ORION_GUEST_DAILY_REQUESTS` |
| Tokens par jour et par invité | 10 000 | `ORION_GUEST_DAILY_TOKENS` |
| Messages par minute | 2 | `ORION_GUEST_PER_MINUTE` |
| Sortie maximale / contexte | 600 / 3 000 tokens | `ORION_GUEST_MAX_OUTPUT`, `ORION_GUEST_CONTEXT_TOKENS` |
| Plafond COMMUN à tous les invités | 20 % du quota global du jour | `ORION_GUEST_POOL_SHARE` |
| Désactiver le mode invité | actif | `ORION_GUEST_ENABLED=false` |

Fonctionnement : `GET /api/ai/capabilities` (sans session) renvoie les capacités invité et pose le cookie signé `__Host-advision_guest` (HttpOnly, Secure, SameSite=Lax, 30 jours ; au plus 20 émissions par heure et par IP). Sans cookie, le quota est compté par empreinte (hachage) d'adresse IP. Niveau « Low » imposé, recherche Web refusée (403 `sign_in_required`), aucune mémoire, aucun accès à l'historique du compte. `GET /api/ai/me/usage` renvoie la consommation de l'invité. Aucune nouvelle table : les compteurs réutilisent `AiUsageDaily` (clés `guest:…`, purgées après 8 jours). Codes d'erreur ajoutés : `guest_capacity_reached` (429), `sign_in_required` (403).

**À vérifier en production** : (1) que le cookie invité traverse bien le proxy Netlify (même condition que le cookie de session) ; (2) quelle adresse IP voit le bot derrière Netlify — tant que ce n'est pas vérifié, le quota fiable est celui du cookie, et un visiteur qui vide ses cookies obtient une nouvelle identité (limitée par le plafond commun et par les 20 émissions/heure/IP).

## 12. Après la migration de serveur Discord

Les logs `[MIGRATION] … référence(s) Discord inconnue(s)` listent les salons/rôles de l'ancien serveur restés en base. Correctif livré : si le salon enregistré d'un panel est introuvable, `/config panel`, `/service panel`, `/absence` et le bouton « Publier » du setup publient dans le **salon courant** (ou celui choisi avec l'option `salon`) et mettent la base à jour. Il reste à re-choisir les autres salons/rôles dans `/setup`. Ce correctif est compilé et typé ; il n'a **pas** été essayé sur un vrai serveur Discord.

## 13. Tests

`npm test` : 11 tests du mode invité côté serveur (faux fournisseur) + 6 tests de routes Express (base en mémoire). L'ancien jeu de tests (`npm run test:legacy`) n'était pas dans l'archive reçue : non rejoué.

## 14. Orion connaît le catalogue du studio (ajouté le 11 décembre 2026)

Quand la question d'un utilisateur (compte ou invité) concerne le studio — services, tarifs, commande, devis, contact — le serveur ajoute au prompt les **prestations du catalogue public** (mêmes filtres que `/api/public/services` : actives, non archivées, visibles sur le site), avec un prix seulement s'il est renseigné (sinon « sur devis »), le délai indicatif et le contact. Orion a pour consigne de ne jamais inventer de service, de prix ou de délai. Lecture mise en cache 5 minutes ; pour une question générale rien n'est ajouté (aucun coût de contexte) ; une panne de base n'empêche pas de répondre.

Variables facultatives : `STUDIO_CONTACT_EMAIL` (défaut `contact@advisionstudio.useinbox.email`), `STUDIO_DISCORD_URL` (défaut le lien du site classique), `SITE_URL` (ajoute l'adresse du site classique dans les faits). Code : `src/orion/studio.mjs` (pur, testé) + `src/orion/service.ts`.

## 15. Liens entre les deux sites (facultatifs, jamais de lien mort)

- Site classique : `VITE_AI_SITE_URL=https://…` (Netlify) affiche « AdVision Orion (AI) » dans le pied de page ; vide = rien.
- Site AI : `siteUrl: 'https://…'` dans `config.js` affiche « AdVision Studio website » dans le pied de page ; vide = rien.


## 16. Widget Orion du site classique (ajouté le 11 décembre 2026)
Petite bulle « AdVision Orion 1.0 » en bas à droite du site classique. Elle réutilise le MÊME backend Orion (mêmes clés Groq, même garde-fou global) mais avec un **budget propre** : ses compteurs (`widget:…`) n'ont aucun lien avec ceux des comptes ni des invités du site AI.

**Fonctionnement (tout est appliqué par le serveur)** : niveau Low imposé, réponses ≤ 600 tokens (raisonnement interne inclus : gpt-oss le compte dans la limite), message ≤ 500 caractères, 8 derniers messages seulement, texte uniquement, aucune recherche Web, aucune mémoire, aucune instruction personnalisée. Les faits du catalogue (services, tarifs, contact) ne sont ajoutés que si la conversation parle du studio. Rien n'est appelé tant que le visiteur n'ouvre pas la bulle ; à l'ouverture : `GET /api/widget/session` (jeton anonyme signé + limites), puis `POST /api/widget/chat` à chaque message.
**Identité du visiteur (sans doublon de comptes)** : visiteur connecté au site classique → son jeton de compte existant est réutilisé (compteur `widget:u:<id>`, aucun nouveau compte) ; sinon jeton anonyme signé stocké dans son navigateur (`advision_orion_visitor`, 20 jetons/heure/IP au plus) ; sans jeton → empreinte d'IP hachée. Actualiser la page ou effacer le stockage ne remet donc pas le compteur à zéro. Plafond COMMUN : 10 % du quota global du jour pour tous les visiteurs du widget ; les comptes du site AI ne sont pas pénalisés (compteurs séparés).

| Variable | Service / où la renseigner | Valeur attendue | Obligatoire | Redéploiement |
|---|---|---|---|---|
| `ALLOWED_ORIGINS` | **Render** → service du bot → *Environment* | `https://advision-studio.netlify.app` (+ votre domaine personnalisé, séparés par des virgules, sans « / » final) — DÉJÀ présente | **Oui** (sans elle le widget répond 403) | Oui (redémarrage auto de Render à l'enregistrement) |
| `ORION_ENABLED` + clés Groq | **Render** — déjà configurées pour le site AI | inchangées | Oui | — |
| `VITE_API_URL` | **Netlify** (site classique) → *Site configuration → Environment variables* | `https://advision-studio-bot.onrender.com` — DÉJÀ présente (sans elle la bulle n'apparaît pas) | Oui | **Oui** : re-déployer le site classique (variable lue à la compilation) |
| `ORION_WIDGET_ENABLED` | Render | `true` (défaut) / `false` | Non | Redémarrage |
| `ORION_WIDGET_DAILY_REQUESTS` | Render | `8` (défaut) | Non | Redémarrage |
| `ORION_WIDGET_DAILY_TOKENS` | Render | `10000` (défaut) | Non | Redémarrage |
| `ORION_WIDGET_PER_MINUTE` | Render | `3` (défaut) | Non | Redémarrage |
| `ORION_WIDGET_MAX_OUTPUT` | Render | `600` (défaut) | Non | Redémarrage |
| `ORION_WIDGET_POOL_SHARE` | Render | `0.8` (défaut sur modèle dédié ; 0,005 à 0,95 ; `0.1` si le widget partage le modèle d'Orion) | Non | Redémarrage |
| `ORION_WIDGET_MODEL` | Render | défaut Groq : `openai/gpt-oss-20b` (laisser vide). Valeur = `ORION_MODEL` → budget partagé avec Orion | Non | Redémarrage |

**Donc : aucune variable n'est obligatoirement nouvelle.** Si `ALLOWED_ORIGINS` (déjà utilisée pour le CORS) contient bien l'adresse du site classique et si l'IA du site AI fonctionne, le widget fonctionne avec les valeurs par défaut. Aucune table Neon nouvelle (mêmes tables de quotas, clés préfixées `widget:`). L'usage du jour du widget figure dans la réponse JSON de la route d'administration Orion (champ `widget`, réservée aux administrateurs) ; aucun écran d'administration n'a été modifié.
**Couper le widget en urgence** : `ORION_WIDGET_ENABLED=false` sur Render (aucun redéploiement du site).
**Premier message lent** : l'hébergement gratuit de Render s'endort ; la bulle affiche « Connexion… » et patiente jusqu'à ~1 minute avant le premier message (ouverture du chat = réveil du serveur).


### 16 bis. Routage des modèles (12 décembre 2026)
- **Site classique (petit assistant)** → `openai/gpt-oss-20b` ; **AdVision Studio AI (Orion)** → `openai/gpt-oss-120b` (`ORION_MODEL`, inchangé).
- Chaque modèle a son **propre garde-fou** (limites effectives, concurrence, pause automatique sur erreur 429) : un 429 ou un quota épuisé sur l'un ne bloque pas l'autre. Le compteur du jour du widget est stocké comme une ligne d'usage `model:widget` (table existante, **aucune migration Neon**).
- Quotas d'Orion et des invités du site IA : **inchangés** (testé). Limites du 20b prises du préréglage Groq (30 req/min, 1 000 req/jour, 8 000 tokens/min, 200 000 tokens/jour, ×0,85 de marge) — à revérifier dans la console Groq → Limits.
- Retour en arrière sans redéployer : `ORION_WIDGET_MODEL` = valeur de `ORION_MODEL` (le widget repasse sur le 120b avec budget partagé).
- La route admin d'état affiche le modèle du widget et son garde-fou.
