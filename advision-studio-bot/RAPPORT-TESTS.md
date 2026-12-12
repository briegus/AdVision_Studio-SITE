# Rapport de tests — 11 décembre 2026

## Réellement exécutés (dans un environnement sans accès aux services externes)
- Bot : `tsc --noEmit` OK (types Prisma générés avec un moteur factice : le vrai `prisma generate`/build Render n'a pas pu être rejoué) ; `npm test` : 15 + 6 tests OK (mode invité, connaissance du catalogue) ; `npm audit` : 0 vulnérabilité (correctif `ws` 8.22.1 → 8.23.2 dans le lockfile).
- Site classique : `tsc` et `vite build` OK, 66 tests OK, `npm audit` : 0 vulnérabilité. Aucun fichier source modifié (ajout de `.env.example` et `.gitignore`).
- Site AI : 37 tests serveur de référence OK ; 39 tests navigateur (Chromium) OK contre un FAUX serveur.

## Non réalisés / impossibles ici
Groq, Tavily, Neon (vraie base), Render, Netlify (proxy, cookies traversants, en-têtes), Brevo/e-mail, OAuth Google et Discord, vrai serveur Discord (commandes, panels, tickets), vidéo de fond réelle. Le correctif « salon introuvable » et les routes invité ne sont donc validés qu'en simulation. Les anciens tests du bot (absents de l'archive) n'ont pas été rejoués.

## Limites connues
Mentions légales : champs éditeur « À COMPLÉTER » du site classique. Textes légaux propres à l'AI rédigés sans relecture juridique. Interface du site AI en anglais. Panels « mal détectés » et configuration incomplète depuis `/setup` : non investigués en détail (seul le cas du salon périmé est corrigé). Les conversations d'un ancien compte restent visibles en mode invité sur le même navigateur après déconnexion (comportement existant, non modifié).

## Améliorations de la 2e passe (11 décembre 2026)
- Orion répond sur les vrais services/tarifs du catalogue public (détection d'intention, aucun prix inventé) : testé avec faux fournisseur ; **non vérifié** avec un vrai modèle (le respect de la consigne « ne rien inventer » dépend du modèle Groq).
- Liens croisés facultatifs entre les deux sites ; puce « Studio services & prices » sur l'accueil de l'AI.
- Un test existant a détecté une régression introduite pendant le travail (puce sans bouton) : corrigée avant livraison.
- Choix assumé : pas de fonctionnalités ajoutées « pour faire nombre » ; les pistes non réalisées sont dans le message de livraison.
