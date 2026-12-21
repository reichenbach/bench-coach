-- Two tables the first cut did not have.
--
-- sessions: the browser sign-in for /setup. The cookie holds a signed session
-- id and nothing else, so signing a coach out, or deleting their data, is a
-- row delete rather than a hope that the cookie expires.
--
-- served_numbers: what check_numbers checks against. Every tool that returns a
-- number writes the number here with the fact id it came from. check_numbers
-- then proves an answer number by number against what this coach was actually
-- served, which is the same rule the yds_graph post-check applies. Rows older
-- than the window are ignored and swept on write.

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_coach ON sessions (coach_id);

CREATE TABLE IF NOT EXISTS served_numbers (
  coach_id  TEXT NOT NULL,
  value     REAL NOT NULL,
  fact_id   TEXT NOT NULL,
  label     TEXT,
  ts        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS served_numbers_coach ON served_numbers (coach_id, ts);
