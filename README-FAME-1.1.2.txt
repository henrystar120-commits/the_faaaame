FAME 1.1.2 — correctif upload et lecture

- @vercel/blob aligné sur 2.9.0 côté navigateur et serveur.
- Le body parser JSON Vercel reste activé pour la génération du client token.
- callbackUrl de Blob explicitement défini vers le domaine de production FAME.
- erreurs de token journalisées côté serveur et renvoyées avec un statut explicite.
- commandes vidéo natives disponibles dans le fil et les miniatures.
- script facultatif de suppression totale des publications, avec confirmation textuelle et sauvegarde JSON des métadonnées.

Variables requises : DATABASE_URL et BLOB_READ_WRITE_TOKEN.
La suppression totale n’est jamais lancée automatiquement.
