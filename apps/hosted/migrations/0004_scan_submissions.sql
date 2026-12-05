CREATE TABLE launch_scan_requests (
 request_hash TEXT PRIMARY KEY,
 fingerprint TEXT NOT NULL,
 lease TEXT,
 session_hash TEXT,
 lease_until INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
CREATE INDEX launch_scan_requests_expiry ON launch_scan_requests(expires);
