-- Fame ★ : schéma PostgreSQL (Neon, Supabase ou tout Postgres 14+).
-- Point de départ NON TESTÉ sur une vraie base : à relire et à exécuter sur une base de test d'abord.

create extension if not exists citext;
create extension if not exists pgcrypto;

-- ---------- comptes ----------
create table users (
  id               uuid primary key default gen_random_uuid(),
  handle           citext not null unique check (handle ~ '^[a-z0-9_.]{3,24}$'),
  email            citext unique,
  password_hash    text,                         -- argon2id ou scrypt, jamais en clair
  display_name     text not null check (char_length(display_name) between 1 and 30),
  bio              text not null default '' check (char_length(bio) <= 120),
  color            text not null default '#7b61ff',
  avatar_url       text,
  banner_url       text,
  banner_kind      text check (banner_kind in ('image','video')),
  banner_palette   text,
  role             text not null default 'user' check (role in ('user','moderator','admin')),
  status           text not null default 'active' check (status in ('active','limited','suspended','deleted')),
  age_confirmed_at timestamptz,                  -- case « 13 ans ou plus » cochée
  terms_version    text,                         -- version acceptée (ex. 1.0.0)
  terms_accepted_at timestamptz,
  verified         boolean not null default false,
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

create table sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  token_hash  text not null unique,              -- on stocke le hash, pas le jeton
  user_agent  text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index on sessions(user_id);

-- ---------- vidéos ----------
create table videos (
  id             uuid primary key default gen_random_uuid(),
  author_id      uuid not null references users(id) on delete cascade,
  kind           text not null default 'video' check (kind in ('video','text')),
  media_url      text,
  poster_url     text,
  title          text,
  caption        text not null default '' check (char_length(caption) <= 150),
  tags           text[] not null default '{}',
  duration_s     int check (duration_s between 1 and 180),
  is_ai          boolean not null default false,          -- étiquette « Généré ou retouché par IA »
  sponsor_name   text,                                    -- non nul = « Sponsorisé »
  source_note    text,
  visibility     text not null default 'all' check (visibility in ('all','followers','me')),
  comments_on    boolean not null default true,
  status         text not null default 'active' check (status in ('active','limited','removed')),
  like_count     int not null default 0,
  comment_count  int not null default 0,
  view_count     bigint not null default 0,
  created_at     timestamptz not null default now()
);
create index on videos(author_id, created_at desc);
create index on videos(created_at desc) where status = 'active' and visibility = 'all';
create index on videos using gin(tags);

create table likes (
  user_id uuid not null references users(id) on delete cascade,
  video_id uuid not null references videos(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, video_id)
);
create table saves (
  user_id uuid not null references users(id) on delete cascade,
  video_id uuid not null references videos(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, video_id)
);
create table follows (
  follower_id uuid not null references users(id) on delete cascade,
  followee_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index on follows(followee_id);

create table comments (
  id        uuid primary key default gen_random_uuid(),
  video_id  uuid not null references videos(id) on delete cascade,
  author_id uuid not null references users(id) on delete cascade,
  body      text not null check (char_length(body) between 1 and 300),
  status    text not null default 'active' check (status in ('active','removed')),
  created_at timestamptz not null default now()
);
create index on comments(video_id, created_at desc);
create table comment_likes (
  user_id uuid not null references users(id) on delete cascade,
  comment_id uuid not null references comments(id) on delete cascade,
  primary key (user_id, comment_id)
);

-- ---------- fil transparent ----------
-- Poids par centre d'intérêt : c'est ce que l'écran « Mes intérêts » affiche et permet de retirer.
create table interests (
  user_id uuid not null references users(id) on delete cascade,
  tag     text not null,
  weight  real not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, tag)
);

-- ---------- social ----------
create table blocks (
  blocker_id uuid not null references users(id) on delete cascade,
  blocked_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);
create table notifications (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null references users(id) on delete cascade,
  kind      text not null check (kind in ('like','comment','follow','system','moderation')),
  actor_id  uuid references users(id) on delete set null,
  video_id  uuid references videos(id) on delete cascade,
  text      text,
  created_at timestamptz not null default now(),
  read_at   timestamptz
);
create index on notifications(user_id, created_at desc);
create table messages (
  id           uuid primary key default gen_random_uuid(),
  sender_id    uuid not null references users(id) on delete cascade,
  recipient_id uuid not null references users(id) on delete cascade,
  body         text not null check (char_length(body) between 1 and 500),
  created_at   timestamptz not null default now(),
  read_at      timestamptz
);
create index on messages(recipient_id, created_at desc);

-- ---------- modération (signalements visibles, motifs, recours) ----------
create table reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid references users(id) on delete set null,
  target_type text not null check (target_type in ('video','comment','user')),
  target_id   uuid not null,
  reason_code smallint not null,                 -- index de la liste REASONS de l'appli
  details     text,
  status      text not null default 'open' check (status in ('open','reviewing','actioned','dismissed')),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index on reports(status, created_at);
create table moderation_actions (
  id           uuid primary key default gen_random_uuid(),
  report_id    uuid references reports(id) on delete set null,
  moderator_id uuid not null references users(id),
  target_type  text not null,
  target_id    uuid not null,
  action       text not null check (action in ('none','limit','remove','warn','suspend')),
  reason       text not null,                    -- motif montré au créateur
  created_at   timestamptz not null default now()
);
create table appeals (
  id         uuid primary key default gen_random_uuid(),
  action_id  uuid not null references moderation_actions(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  body       text not null,
  status     text not null default 'open' check (status in ('open','accepted','rejected')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
