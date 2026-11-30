-- 0025: admin-managed RPC nodes for the wallet (History + on-chain reads).
-- One row per node URL per chain, tried in sort_order when the wallet
-- fetches on-chain history: if the first node fails, the next is tried.
-- The wallet falls back to its built-in public RPCs when no admin node
-- is configured for a chain, so an empty table changes nothing.
CREATE TABLE IF NOT EXISTS rpc_nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id TEXT NOT NULL,
  url TEXT NOT NULL,
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(chain_id, url)
);
CREATE INDEX IF NOT EXISTS idx_rpc_nodes_chain ON rpc_nodes(chain_id, sort_order, id);
