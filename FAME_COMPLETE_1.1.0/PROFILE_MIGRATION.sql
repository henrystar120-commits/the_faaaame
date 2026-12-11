-- Migration FAME : champs de profil, sans supprimer ni réinitialiser les comptes.
ALTER TABLE fame_users
  ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS profile_color text NOT NULL DEFAULT '#7b61ff',
  ADD COLUMN IF NOT EXISTS avatar_data text;
