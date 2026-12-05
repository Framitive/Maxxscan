CREATE TABLE maxxscan_turnstile_receipts (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX maxxscan_turnstile_expires ON maxxscan_turnstile_receipts(expires_at);
