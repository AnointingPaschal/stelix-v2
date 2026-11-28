-- Token registry hidden flag (Tokens page Hide/Show toggle).
-- `hidden` is a DISPLAY flag only, never a delete: a hidden token
-- stays in the admin list (with a Hidden pill) so it can be unhidden,
-- and /api/sync serves it with hidden = 1 so the wallet hides it from
-- My Assets. The PATCH /api/admin/tokens/:id endpoint writes it only
-- when this column exists; until this migration is applied, a hidden
-- edit is refused with a clear error instead of failing.
-- NOT APPLIED YET — apply with:
--   wrangler d1 execute stelix-admin-db --file=migrations/0023_token_hidden.sql
ALTER TABLE tokens ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
