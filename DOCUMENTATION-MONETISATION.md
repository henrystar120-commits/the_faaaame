# Fame — Monétisation, éditeur vidéo, stockage et administration

Version 2.0.0 — migration `2026-12-11-monetisation-1`.

## 1. Ce qui a été ajouté

| Domaine | Fichiers |
|---|---|
| Schéma et migration | `api/_lib/schema.js`, `serveur/migrations/001_monetisation.sql` |
| Droits (entitlements) | `api/_lib/entitlements.js`, `api/_lib/session.js` |
| Paiements Mobile Money | `api/_lib/payments.js`, `api/billing.js` |
| Boosts | `api/_lib/boosts.js` (+ actions dans `api/billing.js`) |
| Stockage vidéo S3 | `api/_lib/s3.js`, `api/media.js` |
| Statistiques | `api/analytics.js` |
| Administration | `api/admin.js`, `admin.html` (URL `/admin`) |
| Social / profil | `api/social.js`, `api/profile.js`, `api/auth/me.js` (modifiés) |
| Interface premium | `premium.js`, `premium.css` |
| Éditeur vidéo | `editor.js`, `webm-fix.js` |
| Intégration | `index.html`, `sw.js`, `vercel.json`, `_headers` |
| Outils | `serveur/migrate.js`, `serveur/make-admin.js`, `serveur/export-sql.js`, `serveur/dev-server.js` |
| Tests | `tests/` |

11 fonctions serverless sur les 12 autorisées par le plan Vercel Hobby.

## 2. Formules (proposition, modifiable dans l'admin)

| | Gratuit | Plus | Créateur (pro) |
|---|---|---|---|
| Prix | 0 | 2 500 FCFA/mois, 25 000/an | 6 500/mois, 65 000/an |
| Durée vidéo | 60 s | 120 s | 180 s |
| Envoi max | 50 Mo | 150 Mo | 300 Mo |
| Stockage | 300 Mo | 3 Go | 15 Go |
| Export | 720p, filigrane | 1080p | 1080p |
| Statistiques | 7 j basiques | 30 j standard | 90 j avancées |
| Boosts | 1 actif | −10 %, 3 actifs | −20 %, +10 % d'affichages, 10 actifs |
| Textes dans l'éditeur | 2 | 6 | 12 |

Produits : certification 15 000 FCFA/an (demande gratuite → validation admin → paiement → badge) ; boosts 1 000 / 5 000 / 18 000 FCFA (1 000 / 6 000 / 25 000 affichages, 7 jours max).
Ces prix et limites sont des propositions : modifiez-les via `plan_update` / `product_update` (onglet Catalogue de l'admin) sans redéployer.

Les droits sont calculés à la lecture : formule + valeurs gratuites par défaut + surcharges par utilisateur (`entitlement_overrides`). L'expiration est paresseuse, aucune tâche planifiée.
Abonnements prépayés (pas de prélèvement automatique) : même formule = prolongation ; autre formule = nouvelle période, le reste est converti en jours de crédit (plafond 365).

## 3. Variables d'environnement

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Postgres (existant) |
| `PAYMENT_PROVIDER` | `generic` en production. Non défini en production = paiements désactivés. `sandbox` seulement pour tests (ou `ALLOW_SANDBOX=1`) |
| `PAYMENT_API_URL`, `PAYMENT_API_KEY` | API de l'agrégateur Mobile Money |
| `PAYMENT_WEBHOOK_SECRET` | secret HMAC-SHA256 du webhook |
| `PUBLIC_BASE_URL` | URL publique du site |
| `PAYMENT_COUNTRY_CODE` | indicatif par défaut (241) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PATH_STYLE`, `S3_PUBLIC_BASE_URL` | stockage vidéo |
| `S3_UPLOAD_MODE` | `put` (défaut, compatible R2) ou `post` (impose la taille max côté stockage, non supporté par R2) |

Sans S3 configuré, `/api/media` répond 503 et l'appli publie en base64 inline (≤ 2,2 Mo).

## 4. Déploiement

1. Définir les variables ci-dessus dans Vercel.
2. `npx vercel --prod`. Le schéma est créé automatiquement au premier appel ; vous pouvez aussi lancer `npm run migrate` ou exécuter `serveur/migrations/001_monetisation.sql` (idempotent).
3. Créer un administrateur : `npm run make-admin -- email@exemple.com` (ou SQL `UPDATE fame_users SET role='admin' ...`). Aucune promotion automatique par e-mail, les e-mails n'étant pas vérifiés.
4. Webhook à déclarer chez l'agrégateur : `https://VOTRE-DOMAINE/api/payments/webhook`, en-tête `x-fame-signature` = HMAC-SHA256 hexadécimal du corps brut. Corps attendu :
   `{ "event_id", "reference", "status": "succeeded|failed|pending", "amount", "currency", "provider_ref", "reason" }`.
   Le traitement est idempotent (verrou de ligne, `(payment_id, event_id)` unique). Un montant différent met le paiement en `mismatch` sans activer. Un succès tardif après expiration est honoré.
5. CSP : `vercel.json` et `_headers` autorisent `*.amazonaws.com`, `*.r2.cloudflarestorage.com`, `*.r2.dev`. Si vous servez les vidéos depuis un domaine CDN personnalisé, ajoutez-le à `img-src`, `media-src` et `connect-src`. Configurez aussi le CORS du bucket (PUT/POST depuis votre domaine).

## 5. Sécurité

- Les prix sont calculés côté serveur uniquement ; clé d'idempotence acceptée ; limites : 3 paiements en attente et 10 par heure.
- Toutes les écritures d'admin sont journalisées (`fame_admin_audit`) ; pas d'auto-rétrogradation ni d'auto-suspension. Les modérateurs ont un accès restreint (vue d'ensemble, certifications, signalements).
- **Important : le zip reçu contenait un fichier `.env.local` avec un `VERCEL_OIDC_TOKEN`.** Il est exclu de la livraison. Considérez-le comme exposé : révoquez/régénérez-le et ne le redéployez pas.

## 6. Éditeur vidéo

Entièrement côté client : découpe, vitesse, volume, 6 filtres (3 en gratuit), textes minutés, formats 9:16 / 1:1 / 16:9, 720p/1080p, filigrane pour la formule gratuite. Export par `MediaRecorder` (MP4 en priorité, sinon WebM avec durée réinjectée par `webm-fix.js`). L'export se fait en temps réel : l'écran doit rester allumé.

## 7. Bogues existants corrigés au passage

1. La visibilité « Abonnés » (`fol`) était enregistrée comme publique côté serveur → convertie en `followers`.
2. Le service worker mettait en cache les GET `/api` → contournement du cache pour `/api/*` et `/admin*` (indispensable au suivi des paiements).
3. `mine()` écrasait la source vidéo de ses propres publications par `undefined`.

## 8. Tests exécutés

- `npm test` / `bash tests/run.sh` : 102 tests API sur PostgreSQL 16 réel (migration rejouable, webhook rejoué en parallèle, droits, quotas, boosts, certification, admin, S3 simulé, signature SigV4 vérifiée sur le vecteur de test officiel AWS).
- `bash tests/run-browser.sh` : 34 contrôles Chrome (éditeur et export vérifiés avec ffprobe, publication, paiement, boost, stats, certification, admin). Captures dans `tests/screens/`.

## 9. Limites connues (à lire avant la mise en production)

- **Aucun vrai opérateur ni vrai stockage S3 n'a été testé.** L'adaptateur `generic` est un gabarit HTTP à adapter à l'API réelle de votre agrégateur (E-Billing, SingPay, PVit, pawaPay, Paynala…). Faites des paiements réels de faible montant avant le lancement.
- Les tests ont utilisé un pilote Postgres minimal écrit pour l'occasion (`tests/shim_modules`), car `pg`/`bcryptjs` n'étaient pas installables dans l'environnement. La production utilise les vrais paquets : lancez `npm install` puis `npm test` chez vous.
- Le schéma de `fame_users`/`fame_sessions` a été déduit du code (non fourni) ; le script ajoute seulement les colonnes manquantes.
- Format des numéros gabonais non vérifié auprès des opérateurs.
- Durée et limites vidéo sont déclarées par le client et non retranscodées côté serveur.
- Safari / iOS (`MediaRecorder`, filtres canvas) non testés.
- Les textes légaux (`conditions.html`, `confidentialite.html`) ne mentionnent pas encore paiements, remboursements et certification : à mettre à jour.
