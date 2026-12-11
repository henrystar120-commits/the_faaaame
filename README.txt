FAME — Profil synchronisé avec F&T DATABASE

Fichiers à copier dans la racine du dossier Fame-PWA en conservant les chemins :
- index.html
- api/profile.js (créer le dossier api si nécessaire)
- PROFILE_MIGRATION.sql

La route /api/profile ajoute automatiquement les colonnes manquantes dans fame_users lors de son premier appel. Le fichier SQL est fourni comme migration documentée et peut aussi être exécuté dans Neon si souhaité. Aucune table ni aucun compte n'est supprimé.

La synchronisation nécessite que le projet Vercel conserve DATABASE_URL et que l'utilisateur soit connecté avec sa session FAME.

Ne pas publier .env.local ni les secrets de connexion.
