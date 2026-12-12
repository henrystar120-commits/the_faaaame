FAME 2.0 — ARCHIVE COMPLETE POUR GITHUB

Cette archive contient le projet FAME complet avec les modules de monétisation et les ajouts F&T ID.

INSTALLATION
1. Décompresser cette archive.
2. Envoyer le CONTENU de ce dossier à la racine du dépôt GitHub FAME (pas le ZIP lui-même).
3. Vérifier les variables Vercel et la configuration PostgreSQL avant tout déploiement.
4. Ne jamais envoyer .env, mots de passe ou clés API sur GitHub.

IMPORTANT
- Cette archive ne déploie rien et ne modifie pas la base distante.
- La migration propriétaire Henry est fournie mais ne doit être exécutée qu'après vérification de l'identifiant et de la base ciblée.
- Les modules de paiement sont présents, mais les paiements réels exigent un fournisseur compatible et ses secrets côté serveur.
- La configuration de stockage distant exige les variables S3 indiquées dans la documentation de monétisation.
- Les règles Vercel existantes doivent être fusionnées, pas remplacées aveuglément.
