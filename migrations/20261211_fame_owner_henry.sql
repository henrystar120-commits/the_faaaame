-- FAME 1.1.22 — attribution du compte propriétaire existant.
-- Migration additive : ne crée aucun compte et ne supprime aucune donnée.
-- Elle s'arrête sans modification si le compte henry n'existe pas exactement une fois,
-- ou si le F&T ID demandé est déjà lié à un autre compte.
BEGIN;

ALTER TABLE fame_users ADD COLUMN IF NOT EXISTS ft_id TEXT;
ALTER TABLE fame_users ADD COLUMN IF NOT EXISTS account_role TEXT NOT NULL DEFAULT 'member';

DO $$
DECLARE
  target_count INTEGER;
  conflicting_count INTEGER;
  changed_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO target_count
  FROM fame_users
  WHERE LOWER(handle::text) = 'henry'
    AND status = 'active'
    AND deleted_at IS NULL;

  IF target_count <> 1 THEN
    RAISE EXCEPTION 'FAME owner migration stopped: expected exactly one active henry account, found %.', target_count;
  END IF;

  SELECT COUNT(*) INTO conflicting_count
  FROM fame_users
  WHERE ft_id = 'FT-MRH-dc014a1b'
    AND LOWER(handle::text) <> 'henry';

  IF conflicting_count <> 0 THEN
    RAISE EXCEPTION 'FAME owner migration stopped: this F&T ID is already linked to another account.';
  END IF;

  UPDATE fame_users
  SET ft_id = 'FT-MRH-dc014a1b', account_role = 'owner'
  WHERE LOWER(handle::text) = 'henry'
    AND status = 'active'
    AND deleted_at IS NULL
    AND (ft_id IS NULL OR ft_id = 'FT-MRH-dc014a1b');

  GET DIAGNOSTICS changed_count = ROW_COUNT;
  IF changed_count <> 1 THEN
    RAISE EXCEPTION 'FAME owner migration stopped: account identity did not match safely.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS fame_users_ft_id_unique_idx
  ON fame_users(ft_id) WHERE ft_id IS NOT NULL;

COMMIT;
