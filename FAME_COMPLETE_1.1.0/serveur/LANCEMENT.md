# Fame ★ : de la démo locale à l'accueil du public

## Où en est l'appli
- Fait : appli installable, fil vide (aucun faux compte, aucune fausse vidéo ni fausse interaction), profil avec photo, bannière photo ou vidéo, publication, signalement, export et suppression des données, textes légaux.
- **Pas encore fait : tout ce qui relie des personnes entre elles.** Aujourd'hui chaque appareil ne voit que ses propres données. Sans serveur, deux utilisateurs ne se voient pas : pas de fil partagé, pas de commentaires ni de messages entre membres, pas d'abonnés réels.

## Ce qu'il faut construire (ordre conseillé)
1. **Base de données** : `schema.sql` est un point de départ (comptes, sessions, vidéos, likes, abonnements, commentaires, intérêts, blocages, notifications, messages, signalements, décisions de modération, recours). Non testé sur une vraie base.
2. **Comptes** : inscription et connexion (e-mail + mot de passe haché argon2id/scrypt, ou lien magique), session par cookie `HttpOnly; Secure; SameSite=Lax`, limitation de débit, vérification de l'e-mail, case « 13 ans ou plus » enregistrée avec la version des conditions.
3. **Médias** : stockage objet (Vercel Blob, S3, R2…) avec envoi direct depuis le navigateur par URL signée. Fixer : types acceptés, taille max, durée max, recompression vidéo (ex. H.264 480p/720p), vignette, suppression des métadonnées (GPS) des photos.
4. **API** : fil (« Pour toi » / « Abonnements » / « Récents »), like, enregistrer, commenter, suivre, signaler, bloquer, notifications, messages. L'explication « Pourquoi cette vidéo ? » doit être calculée côté serveur avec les mêmes composantes que l'appli.
5. **Raccorder l'appli** : remplacer le stockage local (`S` dans `index.html`) par des appels à l'API, en gardant le mode hors ligne en lecture.
6. **Notifications push** (facultatif) : Web Push avec clés VAPID. Sans cela, les notifications restent locales.

## Avant d'ouvrir au public (point bloquant, à ne pas sauter)
- **Modération réelle** : file de signalements, au moins une personne qui les traite, délais annoncés, motif envoyé au créateur, recours. Prévoir un circuit pour les contenus impliquant des mineurs (signalement aux autorités compétentes de ton pays).
- **Textes légaux** : tels qu'ils sont écrits, ils disent « tout reste sur ton appareil ». Dès qu'il y a un serveur, il faut les réécrire : hébergeurs, données collectées, durées de conservation, transferts hors de ton pays, droits d'accès/suppression exercés côté serveur. Les remplacer et les faire relire par un juriste.
- **Public mondial** : les règles varient selon les pays (protection des données personnelles, protection des mineurs, obligations de modération des plateformes). Demande un avis juridique pour les régions que tu vises en premier, plutôt que d'ouvrir « au monde entier » d'un coup.
- **Âge** : une case à cocher n'est pas une vérification. Décide si c'est suffisant pour tes marchés.
- **Sécurité** : limitation de débit, protection contre le spam et les faux comptes, journalisation des actions de modération, sauvegardes de la base, mots de passe jamais en clair.
- **Langues** : l'appli est en français uniquement. Pour un public mondial, extraire les textes pour traduction.
- **Charge** : CDN pour les vidéos, pagination du fil, index SQL (déjà amorcés dans le schéma). Prévoir un lancement progressif (liste d'attente, quelques pays, invitations).

## À compléter dans les fichiers
`[ÉDITEUR À COMPLÉTER]` et `[E-MAIL À COMPLÉTER]` (chercher / remplacer dans tout le dossier).
