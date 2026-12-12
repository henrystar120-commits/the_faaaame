FAME 2.0 — ARCHIVE COMPLÈTE POUR GITHUB / VERCEL

CONTENU
- Base FAME complète issue de Fame-PWA-monetisation.zip.
- Intégration des fichiers FAME 2.0 monétisation / F&T ID.
- Correctif Owner Henry 1.1.22 : route admin/accounts et migration SQL protégée.
- Authentification existante conservée : auth.html et routes login/register/logout.
- Configuration Vercel fusionnée (headers et rewrites existants conservés).

AVANT DE PUBLIER
1. Vérifier les variables d’environnement du projet Vercel fame : DATABASE_URL, secrets de session et paramètres F&T ID déjà utilisés par l’application.
2. Ne jamais ajouter .env, .env.local, clés API, mots de passe, tokens, node_modules ou dossier .vercel à GitHub.
3. Vérifier que DATABASE_URL pointe vers la base FAME voulue. Ne pas remplacer cette variable par celle d’un autre projet F&T.
4. La migration migrations/20261211_fame_owner_henry.sql est conditionnelle et doit être examinée puis exécutée une seule fois sur la bonne base si elle n’a pas déjà été appliquée. Elle vise le compte Henry existant, ne crée pas de compte.
5. La migration migrations/001_monetisation.sql est additive/idempotente selon le code fourni; le module api/_lib/schema.js la gère également à l’exécution. Examiner avant toute migration de production.
6. Les paiements Mobile Money ne sont PAS une intégration opérateur certifiée. Il faut un agrégateur réel, ses identifiants, webhooks et des tests avant d’activer les paiements.
7. L’envoi distant de médias nécessite une configuration S3 compatible (S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY et éventuellement S3_PUBLIC_BASE_URL).

DÉPLOIEMENT
- Importer le contenu de ce dossier dans le dépôt GitHub FAME existant (racine du dépôt = contenu de cette archive).
- Vérifier le diff et les variables Vercel avant de fusionner/pousser.
- Vercel peut ensuite déployer automatiquement depuis la branche connectée.

IMPORTANT
Cette archive regroupe les fichiers disponibles dans les archives de travail. Elle n’a pas été déployée ici et aucune base de données n’a été modifiée. Les tests locaux ne remplacent pas un test de production.
