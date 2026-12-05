CREATE TABLE IF NOT EXISTS leads (
    lead_id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE CHECK (length(email) <= 254),
    website TEXT,
    business_type TEXT,
    icp_status TEXT NOT NULL CHECK (icp_status IN ('CONFIRMED_ICP','NON_ICP','UNKNOWN')),
    scan_score TEXT,
    utm_source TEXT, utm_medium TEXT, utm_campaign TEXT,
    tool_source TEXT NOT NULL CHECK (tool_source = 'maxxscan'),
    first_touch TEXT, last_touch TEXT,
    waitlist_joined INTEGER NOT NULL CHECK (waitlist_joined IN (0,1)),
    marketing_consent INTEGER NOT NULL CHECK (marketing_consent IN (0,1)),
    consent_timestamp TEXT NOT NULL,
    consent_version TEXT NOT NULL,
    marketing_consent_timestamp TEXT,
    marketing_consent_version TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS launch_rate (
    key TEXT PRIMARY KEY,
    window INTEGER NOT NULL,
    count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS launch_rate_window ON launch_rate (window);
