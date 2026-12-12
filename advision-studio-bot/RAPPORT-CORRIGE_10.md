# RAPPORT CORRIGE_10 — Bot AdVision Studio : actualités du site classique + fondations AI

Base : CORRIGE_9 (toutes ses corrections sont conservées). **Rien n'est déployé, aucune migration n'est appliquée, aucun site n'est modifié.**
Le site AI n'est **pas connecté** : il est préparé (source « ai » inactive, aucune clé, aucun salon). Le site classique fonctionne sans lui.

## 1. En bref
| Demande | État |
|---|---|
| Créer / publier / modifier / dépublier / archiver des actualités depuis le site classique | **Fait** (API `/api/site/v1`) |
| Connaître l'état de synchronisation Discord, relancer une synchro en erreur | **Fait** (`GET …/sync`, `POST …/retry`) |
| Authentification sécurisée site ↔ bot | **Fait** : clé d'API par site, hachée, révocable, avec droits |
| Fondations AI : sources séparées, clés séparées, salons séparés, routes communes | **Fait** (même code, source déduite de la clé ; site AI inactif) |
| Intégration AI complète | **Volontairement non faite** (reste à activer, voir §7) |
| Tests | 76 tests purs + 24 tests d'intégration **exécutés** (base et Discord simulés) ; **non** testé : PostgreSQL réel, Discord réel, Express, compilation complète (voir §9) |

## 2. Mise en route (ordre à respecter)
1. **Sauvegarde** : instantané Neon.
2. **Migration additive** : `npm run db:diff` (lecture seule : vérifier qu'il n'y a **aucun `DROP`**), puis `npm run db:apply`. Elle ajoute 10 colonnes à `Annonce` (valeurs par défaut : les anciennes annonces deviennent `origine=classique`, `statut=publie`) et 5 tables (`SiteSource`, `SiteDiscordConfig`, `SiteApiKey`, `Diffusion`, `ApiIdempotency`). **À faire AVANT de déployer ce code** : toute lecture d'`Annonce` utilise les nouvelles colonnes. Non encore exécutée ni validée sur une vraie base.
3. **Build et déploiement** habituels (`npm run build`). `NEWS_SYNC_ENABLED` vaut `false` par défaut (render.yaml) : rien n'est envoyé sur Discord.
4. **Initialiser les sites** : `npm run site -- init` (crée `classique` actif et `ai` inactif ; le bot le fait aussi seul au démarrage).
5. **Configurer le salon du site classique** (identifiants Discord en mode développeur) :
   `npm run site -- configure classique --guild <idServeur> --channel <idSalon> --footer "AdVision Studio" --image-hosts votre-site.com`
   Options : `--role <id>|none` (rôle mentionné à la publication), `--color 0xC0C0C0`, `--unpublish delete|mark`, `--archive keep|delete`, `--sync on|off`, `--active on|off`.
6. **Permissions du bot dans ce salon** : Voir le salon, Envoyer des messages, Intégrer des liens, Lire l'historique des messages (+ « Mentionner tous les rôles » seulement si le rôle configuré n'est pas mentionnable).
7. **Créer la clé du site classique** : `npm run site -- create-key classique --label "site-classique-prod" [--expires-days 365]`. La clé s'affiche **une seule fois** ; seule son empreinte est stockée. Révocation immédiate : `npm run site -- revoke-key <prefixe>`. Vue d'ensemble : `npm run site -- status`.
8. **Test sur un serveur Discord de test d'abord** : `NEWS_SYNC_ENABLED=true` + `npm run site -- configure classique … --sync on` avec le salon de test. Puis seulement après validation, le salon de production.

## 3. Variables d'environnement (aucun secret réel ici)
**Bot (Render)** — nouvelle : `NEWS_SYNC_ENABLED` = `false` | `true` (interrupteur global ; seul `true` active le worker). Inchangées et toujours nécessaires : `DATABASE_URL` (+ `DIRECT_URL` pour la CLI), `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `ADMIN_PASSWORD`/`ADMIN_USERS`, `ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS` (adresse IP correcte pour les limites de débit).
**Site classique (côté serveur uniquement, jamais exposée au navigateur ni versionnée)** :
```
ADVISION_BOT_API_URL=https://<domaine-du-bot>/api/site/v1
ADVISION_BOT_API_KEY=<clé affichée une fois par create-key>
```
`ALLOWED_ORIGINS` n'a **pas** à contenir le site pour cette API : elle est serveur à serveur.

## 4. Documentation de l'API — `/api/site/v1`
HTTPS obligatoire, JSON UTF-8. **Appels serveur à serveur uniquement** : toute requête portant `Origin` ou un cookie est refusée (`403 browser_not_allowed`) pour empêcher qu'une clé finisse dans un navigateur.

**Authentification** : `Authorization: Bearer advk_<préfixe>.<secret>`. Échec uniforme `401 unauthorized` (clé absente, mauvaise, révoquée, expirée, site inactif). 20 échecs / 10 min / IP → `429`. Limites : 300 requêtes/min/IP, 120/min/clé, 30 écritures/min/clé (`Retry-After`).
**Droits (scopes)** : `status:read`, `news:read`, `news:write`, `news:publish`, `news:archive` (par défaut tous ; restreignables à la création de la clé).
**Écritures** (POST/PUT) : en-tête **`Idempotency-Key`** obligatoire (8–80 car. `[A-Za-z0-9_.:-]`, un identifiant unique par opération logique). Même clé + même requête → même réponse rejouée (`Idempotent-Replay: true`, rien n'est ré-exécuté, valable 48 h) ; même clé + requête différente → `422 idempotency_conflict`. Seules les réussites sont mémorisées : une requête échouée peut être renvoyée telle quelle. Corps : `Content-Type: application/json`, 64 Ko max.
**Toutes les réponses** portent `X-Request-Id`.

| Méthode et chemin | Droit | Rôle |
|---|---|---|
| `GET /health` | `status:read` | État : bot prêt, synchro globale/du site, salon configuré (booléens, aucun identifiant Discord) |
| `GET /news?statut=&limit=&cursor=` | `news:read` | Liste (limit 1–100, défaut 50) → `{ items, nextCursor }` |
| `GET /news/{externalId}` | `news:read` | Une actualité → `{ news }` |
| `GET /news/{externalId}/sync` | `news:read` | État de synchronisation → `{ externalId, statut, version, discord }` |
| `POST /news` | `news:write` (+ `news:publish` si `publish:true`) | Créer (brouillon par défaut) → `201 { news }` |
| `PUT /news/{externalId}` | `news:write` | Modifier ; en-tête **`If-Match: <version>`** obligatoire |
| `POST /news/{externalId}/publish` | `news:publish` | brouillon / dépubliée → publiée |
| `POST /news/{externalId}/unpublish` | `news:publish` | publiée → dépubliée |
| `POST /news/{externalId}/archive` | `news:archive` | brouillon / publiée / dépubliée → archivée |
| `POST /news/{externalId}/restore` | `news:archive` | archivée → dépubliée |
| `POST /news/{externalId}/retry` | `news:publish` | Relance la synchro (erreur permanente ou jamais planifiée) → `202` |

Il n'existe **aucune suppression physique** : la fin de vie est l'archivage.

**Corps de création / modification** (champs inconnus refusés) : `externalId` (`[A-Za-z0-9_.:-]`, 1–64, identifiant côté site, obligatoire à la création, unique par site), `titre` (3–150), `contenu` (1–4000, Markdown Discord), `categorie` (`annonce`|`nouveaute`|`offre`|`info`, défaut `annonce`), `imageUrl`, `lien`, `lienSource` (https uniquement, sans identifiants ; `imageUrl` limité aux domaines configurés), `pinned` (booléen, ordre sur le site), `publish` (création seulement).
**Objet `news` renvoyé** : `externalId, titre, contenu, categorie, imageUrl, lien, lienSource, pinned, statut (brouillon|publie|depublie|archive), version, createdAt, publieLe, modifieLe, depublieLe, archiveLe, discord{ status, state, attempts, lastError, permanent, appliedVersion, targetVersion, messageUrl }`.
`discord.status` : `disabled` (synchro coupée) · `config_incomplete` (pas de salon) · `pending` · `retrying` · `failed` (erreur permanente, `retry` après correction) · `synced`.
**États** : brouillon →(publish)→ publiée →(unpublish)→ dépubliée →(publish)→ publiée ; archive depuis brouillon/publiée/dépubliée ; restore : archivée → dépubliée. Toute autre transition : `409 invalid_state`.
**Création répétée** : même `externalId` et même contenu → `200` (même objet) ; contenu différent → `409 already_exists` (utiliser `PUT`).
**Erreurs** : `{ "error": { "code", "message", "details?" }, "requestId" }` — `400 invalid_json`, `401 unauthorized`, `403 forbidden_scope | browser_not_allowed`, `404 not_found`, `409 already_exists | invalid_state | concurrent_modification | config_incomplete`, `412 version_mismatch` (avec `currentVersion`), `413 payload_too_large`, `415 unsupported_media_type`, `422 validation_failed | unknown_field | idempotency_key_required | idempotency_conflict`, `428 precondition_required`, `429 rate_limited`, `500 internal`. Jamais de trace ni d'identifiant Discord dans les erreurs.

**Exemple (serveur du site classique, Node 18+)**
```js
const API = process.env.ADVISION_BOT_API_URL, KEY = process.env.ADVISION_BOT_API_KEY;
const call = (method, path, body, extra = {}) => fetch(API + path, {
  method, body: body && JSON.stringify(body),
  headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...extra },
}).then(async r => ({ status: r.status, data: await r.json() }));

// Créer et publier (l'Idempotency-Key = identifiant stable de l'opération côté site, p. ex. `create:${post.id}`)
await call("POST", "/news", { externalId: post.id, titre, contenu, categorie: "nouveaute", publish: true }, { "Idempotency-Key": `create:${post.id}` });
// Modifier (version lue dans l'objet news)
await call("PUT", `/news/${post.id}`, { titre, contenu }, { "If-Match": String(news.version), "Idempotency-Key": `edit:${post.id}:v${news.version}` });
// Dépublier / archiver / relancer / lire l'état
await call("POST", `/news/${post.id}/unpublish`, null, { "Idempotency-Key": `unpub:${post.id}:${Date.now()}` });
await call("GET", `/news/${post.id}/sync`);
```
Le site doit mémoriser `externalId` et `version`, **réessayer avec la même `Idempotency-Key`** après une erreur réseau ou `5xx`, et en cas de `412` relire l'actualité avant de reproposer sa modification.

## 5. Synchronisation Discord (commune aux deux sites, sans mélange)
- **L'API enregistre toujours l'actualité**, même si Discord est en panne ou la synchro désactivée : la diffusion est asynchrone (worker toutes les 30 s).
- **État voulu / état appliqué** : le worker compare ce que l'actualité doit être à ce qui est réellement sur Discord et fait un seul geste : envoyer, modifier, supprimer, marquer « Retirée » ou « Archivée ». Rejouer ne crée jamais de doublon.
- **Dépublication** : message supprimé (`--unpublish delete`, défaut) ou conservé marqué « Retirée » (`mark`). **Archivage** : message conservé marqué « Archivée » (`keep`, défaut) ou supprimé (`delete`). Republier remet le message en ligne (modifié, ou recréé s'il a été supprimé à la main).
- **Doublons** : réservation atomique par ligne ; référence `ref:<id>` dans le pied du message → un message envoyé juste avant un arrêt brutal est retrouvé et adopté ; une modification arrivée pendant un envoi n'est jamais perdue.
- **Erreurs** : transitoires (429, 5xx, réseau) → reprises à 30 s, 1, 2, 4… min (plafond 30 min), 8 tentatives puis arrêt ; permanentes (permission 50013, accès 50001, salon inconnu 10003, requête refusée) → arrêt immédiat et **une** alerte dans le salon de notifications existant ; reprise après correction par `retry`, ou automatiquement quand `site configure` est relancé.
- **Redémarrage** : tout l'état est en base ; réservations périmées (> 10 min) reprises ; rattrapage toutes les 10 min (lignes manquantes si le salon est configuré après coup, échéances perdues).
- **Mentions** : `allowedMentions` vide partout ; seul le rôle configuré par un administrateur du bot est mentionné, uniquement à l'envoi initial, jamais `@everyone`/`@here`.
- **Salon modifié** : l'ancien message n'est pas déplacé ; l'actualité est republiée dans le nouveau salon (comportement documenté, non automatisé).

## 6. Effets sur le fonctionnement existant (compatibilité)
- `/public/annonces`, le compteur du tableau de bord public et la liste admin `/api/annonces` ne montrent désormais que `origine=classique` (et, en public, `statut=publie`). **Une actualité du site AI n'apparaît donc jamais sur le site classique**, ni l'inverse. Les anciennes annonces restent visibles.
- Les actualités publiées par l'API (statut « publie ») apparaissent aussi dans `/public/annonces` ; brouillons, dépubliées et archivées non.
- Les actualités gérées par l'API ne sont **pas modifiables ni supprimables** par l'ancienne route admin `/api/annonces/{id}` (`409` explicite) ni par `/annonce` sur Discord : elles se gèrent par l'API. Les annonces historiques et celles créées par `/annonce` fonctionnent comme avant.
- Les routes admin existantes, l'authentification admin et le CORS ne changent pas.

## 7. Préparation AI : ce qui existe, ce qui reste à faire
**Déjà en place, aucun changement d'architecture nécessaire** : source `ai` (inactive) avec sa propre configuration Discord, ses propres clés et droits, son interrupteur de synchro ; mêmes routes que le classique (la source vient de la clé) ; isolation par construction : toutes les requêtes sont filtrées par la source de la clé (testé) ; mêmes `externalId` possibles dans les deux sites sans collision (unicité `(origine, idExterne)`) ; synchro commune mais lignes `Diffusion` séparées par source et par salon.
**Pour l'activer plus tard (accord du compte central requis)** : `npm run site -- configure ai --guild … --channel … --image-hosts … --active on --sync on --confirm` puis `create-key ai --label …`. Aucun déploiement de code.
**Hors périmètre actuel** : code du site AI ; page publique de lecture des actualités AI (le site AI lit sa propre base ou l'API `GET /news` avec sa clé) ; commandes Discord d'administration des sources (la CLI les remplace) ; plusieurs serveurs Discord (le bot cible encore `guilds.cache.first()` ailleurs) ; publication programmée ; rappel HTTP vers le site.
**Écart avec `PROPOSITION-AI-SYNC.md`** : routes `/api/site/v1` (et non `/api/ai/v1`) car communes aux deux sites ; la table `Diffusion` utilise `lockedAt` + `targetVersion/appliedVersion` (plus robuste que l'état `sending`) ; `archiveChannelId` et `alertChannelId` non retenus (alertes dans le salon de notifications existant).

## 8. Sécurité : points vérifiés
Clé 256 bits, seule l'empreinte SHA-256 est stockée, comparaison en temps constant, révocation/expiration immédiates, droits par clé, réponse d'échec uniforme • aucune requête navigateur • limites de débit • validation stricte (types, longueurs, champs inconnus, https, domaines d'images, caractères de contrôle) • verrous contre la double création, la double modification (version) et le double tick • aucune suppression physique • audit de chaque action (`auteur = site:<source>:<préfixe>`, sans secret) • aucune mention non autorisée • isolation classique/AI testée • erreurs sans fuite.

## 9. Tests : réellement exécutés / non exécutés
**Exécutés** (`npm test` : 76/76 ; `npm run test:integration` : 24/24) :
- Modules purs : transitions (tableau complet), validation, empreintes, message Discord, classement des erreurs, planification (y compris rejeu idempotent sur toutes les combinaisons), clés d'API.
- Intégration sur **base en mémoire et faux Discord** (vrai code de `newsService`, `newsSync`, authentification, idempotence) : clés valides/révoquées/expirées/site inactif ; **isolation classique/AI** ; créations simultanées ; versions concurrentes ; publication, modification, dépublication, archivage, restauration (modes suppression et marquage) ; interrupteurs global et par site ; erreur transitoire puis succès ; plafond de tentatives ; erreur permanente + alerte unique + `retry` ; salon introuvable ; message adopté après arrêt brutal ; message supprimé à la main ; modification pendant l'envoi ; réservation fraîche/périmée ; deux ticks simultanés ; mentions ; rattrapage.
- Contrôle par mutation : en retirant volontairement deux protections (échéance après modification, filtre de source), les tests concernés échouent.
**NON exécutés — à faire avant production** : `npm ci` + `npx prisma validate` + `npm run typecheck` (compilation complète : jamais possible ici, seule la syntaxe a été vérifiée) ; migration sur une branche Neon copiée de la production ; couche Express (en-têtes, limites de débit, ordre des middlewares, erreurs de corps) : relue mais non exécutée ; vrai Discord (permissions, limites, embeds) ; requête SQL brute du rattrapage. Les doublures de test imitent Prisma : un comportement réel différent est possible.
**Constat** : `package.json` référençait 16 fichiers de tests historiques absents de l'archive reçue (studio, mod, roles, env…) ; le script `test` ne liste plus que les fichiers existants. S'ils existent chez vous, les restaurer.

## 10. Limites restantes
- Verrous en mémoire (idempotence, ticks) : un seul processus du bot ; les réservations en base protègent déjà la synchro si plusieurs instances tournaient, pas la limitation de débit.
- Les identifiants de cas de modération de `/mod` peuvent encore se dupliquer en cas de commandes simultanées (correction propre = contrainte d'unicité, non appliquée).
- Les clés se créent par la CLI (accès à `DATABASE_URL` requis) ; pas d'écran d'administration sur le site.
- `authRoutes`, `studioRoutes`, `catalogRoutes` toujours non audités en profondeur.
- Aucune déduplication entre une actualité envoyée par `/annonce` sur Discord et une actualité API (deux circuits distincts, voulus).
