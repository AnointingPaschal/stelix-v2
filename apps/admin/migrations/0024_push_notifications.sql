-- Stelix 2.0 Admin — migration 0024: push notifications (Expo Push API).
-- Apply:
--   wrangler d1 execute stelix-admin-db --remote --file=migrations/0024_push_notifications.sql
--
-- device_tokens: one row per app install that opted in to push. The
-- Worker upserts by expo_push_token (POST /api/push/register, called
-- by the wallet — no admin session). A token is disabled (enabled = 0)
-- instead of deleted when the app unregisters or when the Expo Push API
-- reports it DeviceNotRegistered, so it is never retried.
-- notifications: one row per admin broadcast (POST
-- /api/admin/notifications/send). The row is written 'queued' first,
-- then updated with sent/failed counts and a final status once the
-- Expo Push API tickets come back.
--
-- PRIVACY: an Expo push token is sensitive — it lets anyone send a push
-- to that device. Full tokens are NEVER returned by any GET endpoint
-- (the admin devices list truncates to first 8 + last 4 characters),
-- NEVER logged, and NEVER included in /api/sync or any app-facing
-- response. No seed phrase is ever stored here.
CREATE TABLE IF NOT EXISTS device_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expo_push_token TEXT NOT NULL UNIQUE,
  wallet_address TEXT,
  platform TEXT NOT NULL DEFAULT '',
  app_version TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_wallet ON device_tokens (wallet_address);
CREATE INDEX IF NOT EXISTS idx_device_tokens_enabled ON device_tokens (enabled);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT 'all',
  target_value TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at);
