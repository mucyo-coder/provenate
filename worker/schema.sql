-- Analytics storage for the admin panel.
--
-- D1 rather than KV because KV has no atomic increment: two visits landing in
-- the same millisecond would read the same counter and one write would
-- overwrite the other, losing the count silently. SQL also means the dashboard
-- can ask new questions later without a migration.
--
-- Apply with:
--   npx wrangler d1 execute provenate-analytics --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS pageview (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Unix seconds. Stored as an integer so date grouping is arithmetic.
  ts          INTEGER NOT NULL,
  -- Path only, never the query string: query strings carry tokens and emails.
  path        TEXT    NOT NULL,
  -- Referring host, not the full URL. "google.com", not the search terms.
  ref_host    TEXT,
  -- Two-letter country from Cloudflare's edge. Never the IP address.
  country     TEXT,
  -- 'mobile' | 'tablet' | 'desktop' | 'bot'. Coarse on purpose.
  device      TEXT,
  -- HMAC of (IP + user agent + a salt that rotates daily). Lets us count
  -- unique visitors within a day without storing anything identifying, and
  -- makes it impossible to follow one person across days. No consent banner
  -- is needed for this because nothing here is personal data.
  visitor     TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS pageview_ts      ON pageview (ts);
CREATE INDEX IF NOT EXISTS pageview_path_ts ON pageview (path, ts);
CREATE INDEX IF NOT EXISTS pageview_visitor ON pageview (visitor, ts);

-- Failed admin logins, so a password-guessing attempt is visible rather than
-- merely blocked.
CREATE TABLE IF NOT EXISTS admin_login (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       INTEGER NOT NULL,
  ok       INTEGER NOT NULL,
  country  TEXT,
  reason   TEXT
);

CREATE INDEX IF NOT EXISTS admin_login_ts ON admin_login (ts);
