CREATE TABLE IF NOT EXISTS runs (
  session TEXT NOT NULL, case_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (session, case_id)
);
CREATE TABLE IF NOT EXISTS incoming (
  session TEXT NOT NULL, message_id TEXT NOT NULL, run_id TEXT NOT NULL,
  PRIMARY KEY (session, message_id)
);
CREATE TABLE IF NOT EXISTS refunds (
  session TEXT NOT NULL, run_id TEXT NOT NULL, payment_key TEXT NOT NULL,
  receipt_id TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (session, payment_key)
);
CREATE TABLE IF NOT EXISTS outbox (
  session TEXT NOT NULL, run_id TEXT NOT NULL, message_key TEXT NOT NULL,
  receipt_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (session, message_key)
);
CREATE TABLE IF NOT EXISTS leases (
  session TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL
);
-- A failed ownership check aborts the entire D1 batch, including resets.
CREATE TABLE IF NOT EXISTS fence_checks (
  id INTEGER PRIMARY KEY CHECK (id=1), ok INTEGER NOT NULL CHECK (ok=1)
);
