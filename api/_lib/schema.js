/*
 * FAME — schéma PostgreSQL complet et migration idempotente.
 *
 * - Ne supprime ni ne réinitialise JAMAIS aucune table ni aucun compte : uniquement
 *   CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS et INSERT ... ON CONFLICT DO NOTHING.
 * - Exécutée automatiquement (une fois par version) au premier appel d'une route, sous verrou
 *   consultatif PostgreSQL pour éviter deux migrations simultanées.
 * - Le même SQL est exporté dans serveur/migrations/001_monetisation.sql (npm run sql).
 */
const db = require('./db');

const VERSION = '2026-12-11-monetisation-1';
const LOCK_ID = 7203001;

/* ---------- 1. Socle : comptes (créés seulement s'ils n'existent pas déjà) ---------- */
const BASE_SQL = `
DO $$
BEGIN
  IF to_regclass('public.fame_users') IS NULL THEN
    BEGIN CREATE EXTENSION IF NOT EXISTS citext; EXCEPTION WHEN OTHERS THEN NULL; END;
    IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'citext') THEN
      EXECUTE $q$CREATE TABLE fame_users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        handle citext NOT NULL UNIQUE,
        email citext UNIQUE,
        password_hash text,
        display_name text NOT NULL,
        status text NOT NULL DEFAULT 'active',
        age_confirmed_at timestamptz,
        terms_version text,
        terms_accepted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        bio text NOT NULL DEFAULT '',
        profile_color text NOT NULL DEFAULT '#7b61ff',
        avatar_data text)$q$;
    ELSE
      EXECUTE $q$CREATE TABLE fame_users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        handle text NOT NULL UNIQUE,
        email text UNIQUE,
        password_hash text,
        display_name text NOT NULL,
        status text NOT NULL DEFAULT 'active',
        age_confirmed_at timestamptz,
        terms_version text,
        terms_accepted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        bio text NOT NULL DEFAULT '',
        profile_color text NOT NULL DEFAULT '#7b61ff',
        avatar_data text)$q$;
    END IF;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS fame_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS fame_sessions_user_idx ON fame_sessions(user_id);
ALTER TABLE fame_users
  ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS profile_color text NOT NULL DEFAULT '#7b61ff',
  ADD COLUMN IF NOT EXISTS avatar_data text,
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'user',
  ADD COLUMN IF NOT EXISTS account_role text NOT NULL DEFAULT 'member',
  ADD COLUMN IF NOT EXISTS ft_id text,
  ADD COLUMN IF NOT EXISTS entitlement_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fame_users_role_check') THEN
    ALTER TABLE fame_users ADD CONSTRAINT fame_users_role_check CHECK (role IN ('user','moderator','admin'));
  END IF;
END $$;
`;

/* ---------- 2. Social (tables historiques de api/social.js, inchangées) ---------- */
const SOCIAL_SQL = `
CREATE TABLE IF NOT EXISTS fame_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  caption text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 2200),
  title text NOT NULL DEFAULT '',
  media_data text,
  media_type text,
  visibility text NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','followers','me')),
  comments_on boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_posts_created_idx ON fame_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS fame_posts_author_idx ON fame_posts(author_id, created_at DESC);
CREATE TABLE IF NOT EXISTS fame_post_likes (
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, post_id)
);
CREATE TABLE IF NOT EXISTS fame_post_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_comments_post_idx ON fame_post_comments(post_id, created_at DESC);
CREATE TABLE IF NOT EXISTS fame_follows (
  follower_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  followee_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(follower_id, followee_id),
  CHECK(follower_id <> followee_id)
);
CREATE INDEX IF NOT EXISTS fame_follows_followee_idx ON fame_follows(followee_id);
CREATE TABLE IF NOT EXISTS fame_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK(kind IN ('like','comment','follow','message','system')),
  post_id uuid REFERENCES fame_posts(id) ON DELETE CASCADE,
  message text NOT NULL DEFAULT '',
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_notifications_user_idx ON fame_notifications(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS fame_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS fame_messages_pair_idx ON fame_messages(sender_id, recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS fame_messages_recipient_idx ON fame_messages(recipient_id, created_at DESC);

-- Nouveautés sur les publications : média sur stockage objet, durée, étiquettes de transparence, statut
ALTER TABLE fame_posts
  ADD COLUMN IF NOT EXISTS media_key text,
  ADD COLUMN IF NOT EXISTS poster_key text,
  ADD COLUMN IF NOT EXISTS duration_s int,
  ADD COLUMN IF NOT EXISTS is_ai boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sponsor_name text,
  ADD COLUMN IF NOT EXISTS source_note text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS views bigint NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fame_posts_status_check') THEN
    ALTER TABLE fame_posts ADD CONSTRAINT fame_posts_status_check CHECK (status IN ('active','limited','removed'));
  END IF;
END $$;
`;

/* ---------- 3. Monétisation, médias, analytics, administration ---------- */
const MONEY_SQL = `
CREATE TABLE IF NOT EXISTS fame_plans (
  code text PRIMARY KEY,
  name text NOT NULL,
  tagline text NOT NULL DEFAULT '',
  price_month_xaf integer NOT NULL DEFAULT 0 CHECK (price_month_xaf >= 0),
  price_year_xaf integer NOT NULL DEFAULT 0 CHECK (price_year_xaf >= 0),
  entitlements jsonb NOT NULL DEFAULT '{}'::jsonb,
  highlighted boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fame_products (
  code text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('certification','boost')),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price_xaf integer NOT NULL CHECK (price_xaf > 0),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fame_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES fame_plans(code),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','replaced','cancelled')),
  period text NOT NULL DEFAULT 'month' CHECK (period IN ('month','year','grant')),
  source text NOT NULL DEFAULT 'payment' CHECK (source IN ('payment','admin_grant')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NOT NULL,
  payment_id uuid,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fame_subscriptions_one_active ON fame_subscriptions(user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS fame_subscriptions_user_idx ON fame_subscriptions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS fame_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('subscription','certification','boost')),
  plan_code text,
  product_code text,
  period text,
  ref_id uuid,
  amount_xaf integer NOT NULL CHECK (amount_xaf > 0),
  currency text NOT NULL DEFAULT 'XAF',
  provider text NOT NULL,
  operator text NOT NULL,
  msisdn text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','expired','cancelled','mismatch','refunded')),
  provider_ref text,
  idempotency_key text,
  failure_reason text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  fulfilled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS fame_payments_user_idx ON fame_payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS fame_payments_status_idx ON fame_payments(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS fame_payments_idem ON fame_payments(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fame_payments_provider_ref ON fame_payments(provider, provider_ref) WHERE provider_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS fame_payment_events (
  id bigserial PRIMARY KEY,
  payment_id uuid REFERENCES fame_payments(id) ON DELETE CASCADE,
  event_id text,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fame_payment_events_dedupe ON fame_payment_events(payment_id, event_id) WHERE event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fame_certifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','active','expired','revoked','withdrawn')),
  category text NOT NULL DEFAULT 'creator',
  public_name text NOT NULL,
  links jsonb NOT NULL DEFAULT '[]'::jsonb,
  note text NOT NULL DEFAULT '',
  review_note text,
  reviewed_by uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  payment_id uuid,
  active_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fame_certifications_one_open ON fame_certifications(user_id) WHERE status IN ('submitted','approved','active');
CREATE INDEX IF NOT EXISTS fame_certifications_status_idx ON fame_certifications(status, created_at);

CREATE TABLE IF NOT EXISTS fame_boosts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
  product_code text NOT NULL REFERENCES fame_products(code),
  status text NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment','active','paused','completed','cancelled')),
  price_xaf integer NOT NULL CHECK (price_xaf > 0),
  impressions_target integer NOT NULL CHECK (impressions_target > 0),
  impressions_delivered integer NOT NULL DEFAULT 0,
  max_days integer NOT NULL DEFAULT 7,
  payment_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_boosts_active_idx ON fame_boosts(status, ends_at);
CREATE INDEX IF NOT EXISTS fame_boosts_user_idx ON fame_boosts(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS fame_boost_impressions (
  boost_id uuid NOT NULL REFERENCES fame_boosts(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  n integer NOT NULL DEFAULT 0,
  last_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boost_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS fame_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('video','poster','image')),
  storage_key text NOT NULL UNIQUE,
  content_type text NOT NULL,
  bytes bigint NOT NULL DEFAULT 0,
  duration_s integer,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz
);
CREATE INDEX IF NOT EXISTS fame_media_owner_idx ON fame_media(owner_id, status);

CREATE TABLE IF NOT EXISTS fame_events (
  id bigserial PRIMARY KEY,
  post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
  viewer_id uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('impression','view','complete','share')),
  watch_ms integer NOT NULL DEFAULT 0,
  boost_id uuid REFERENCES fame_boosts(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_events_post_idx ON fame_events(post_id, kind, created_at);
CREATE INDEX IF NOT EXISTS fame_events_viewer_idx ON fame_events(viewer_id, post_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS fame_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  target_type text NOT NULL CHECK (target_type IN ('post','comment','user')),
  target_id uuid NOT NULL,
  reason_code smallint NOT NULL DEFAULT 6,
  details text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  resolution text,
  resolved_by uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS fame_reports_status_idx ON fame_reports(status, created_at);

CREATE TABLE IF NOT EXISTS fame_admin_audit (
  id bigserial PRIMARY KEY,
  admin_id uuid REFERENCES fame_users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fame_admin_audit_idx ON fame_admin_audit(created_at DESC);
`;

/* ---------- 4. Catalogue initial (modifiable ensuite depuis l'administration) ---------- */
const FREE_ENT = {
  max_video_seconds: 60, max_upload_mb: 50, storage_mb: 300, export_max_height: 720, watermark: true,
  analytics_days: 7, analytics_level: 'basic', boost_discount_pct: 0, boost_bonus_pct: 0,
  max_active_boosts: 1, editor_text_overlays: 2, editor_filters: 'basic', badge: null, posts_per_day: 10
};
const PLUS_ENT = {
  max_video_seconds: 120, max_upload_mb: 150, storage_mb: 3000, export_max_height: 1080, watermark: false,
  analytics_days: 30, analytics_level: 'standard', boost_discount_pct: 10, boost_bonus_pct: 0,
  max_active_boosts: 3, editor_text_overlays: 6, editor_filters: 'all', badge: 'plus', posts_per_day: 40
};
const PRO_ENT = {
  max_video_seconds: 180, max_upload_mb: 300, storage_mb: 15000, export_max_height: 1080, watermark: false,
  analytics_days: 90, analytics_level: 'advanced', boost_discount_pct: 20, boost_bonus_pct: 10,
  max_active_boosts: 10, editor_text_overlays: 12, editor_filters: 'all', badge: 'pro', posts_per_day: 100
};
const j = o => JSON.stringify(o).replace(/'/g, "''");
const SEED_SQL = `
INSERT INTO fame_plans(code,name,tagline,price_month_xaf,price_year_xaf,entitlements,highlighted,sort) VALUES
 ('free','Gratuit','Pour démarrer sur Fame ★',0,0,'${j(FREE_ENT)}',false,0),
 ('plus','Fame Plus','Sans filigrane, plus de durée, des statistiques détaillées',2500,25000,'${j(PLUS_ENT)}',true,1),
 ('pro','Fame Créateur','Pour les créateurs réguliers : stockage, stats avancées, boosts moins chers',6500,65000,'${j(PRO_ENT)}',false,2)
ON CONFLICT (code) DO NOTHING;
INSERT INTO fame_products(code,kind,name,description,price_xaf,params,sort) VALUES
 ('certification_year','certification','Certification Fame','Badge « Certifié » valable 12 mois après validation de ta demande',15000,'{"days":365}',0),
 ('boost_s','boost','Boost Découverte','1 000 affichages supplémentaires sur 7 jours maximum',1000,'{"impressions":1000,"max_days":7}',1),
 ('boost_m','boost','Boost Populaire','6 000 affichages supplémentaires sur 7 jours maximum',5000,'{"impressions":6000,"max_days":7}',2),
 ('boost_l','boost','Boost Vedette','25 000 affichages supplémentaires sur 7 jours maximum',18000,'{"impressions":25000,"max_days":7}',3)
ON CONFLICT (code) DO NOTHING;
`;

const BLOCKS = [BASE_SQL, SOCIAL_SQL, MONEY_SQL, SEED_SQL];

/** Texte SQL complet (pour le fichier serveur/migrations). */
function exportSql() {
  return [
    '-- FAME : migration monétisation ' + VERSION + ' (générée par `npm run sql` à partir de api/_lib/schema.js)',
    '-- Idempotente : peut être rejouée sans risque. Ne supprime aucune donnée.',
    '-- Facultatif : l\'API l\'applique toute seule au premier appel.',
    ...BLOCKS
  ].join('\n');
}

let ready = null;
async function run() {
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS fame_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = await client.query('SELECT 1 FROM fame_migrations WHERE version=$1', [VERSION]);
    if (done.rowCount) return;
    for (const sql of BLOCKS) await client.query(sql);
    await client.query('INSERT INTO fame_migrations(version) VALUES($1) ON CONFLICT DO NOTHING', [VERSION]);
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]); } catch (e) { /* connexion fermée */ }
    client.release();
  }
}
function ensureSchema() {
  if (!ready) ready = run().catch(e => { ready = null; throw e; });
  return ready;
}

module.exports = { ensureSchema, exportSql, VERSION, FREE_ENT, PLUS_ENT, PRO_ENT };
