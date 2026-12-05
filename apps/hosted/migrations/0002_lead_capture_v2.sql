CREATE TABLE launch_lead_state (
  lead_id TEXT PRIMARY KEY REFERENCES leads(lead_id) ON DELETE CASCADE,
  capture_stage TEXT NOT NULL CHECK(capture_stage IN ('PRE_SCAN','POST_SCAN')),
  last_stage TEXT NOT NULL CHECK(last_stage IN ('PRE_SCAN','POST_SCAN')),
  session_hash TEXT UNIQUE NOT NULL,
  session_expires INTEGER NOT NULL,
  email_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(email_verification_status IN ('UNVERIFIED','VERIFIED')),
  scan_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE launch_lead_benefits (
  lead_id TEXT NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
  benefit_type TEXT NOT NULL CHECK(benefit_type IN ('action_plan','rescan_alert','early_access','early_discount')),
  benefit_status TEXT NOT NULL CHECK(benefit_status IN ('requested','waitlisted','cancelled')),
  website TEXT,
  alert_authorized INTEGER NOT NULL DEFAULT 0 CHECK(alert_authorized IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(lead_id,benefit_type)
);
CREATE TABLE launch_consent_events (
  event_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
  granted INTEGER NOT NULL CHECK(granted IN (0,1)),
  consent_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);
