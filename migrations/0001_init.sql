-- Bench Coach schema.
-- One row set per coach. Everything a coach owns is keyed by coach_id, so
-- delete_my_data is a short list of DELETEs and not a search.

CREATE TABLE IF NOT EXISTS coaches (
  id                 TEXT PRIMARY KEY,
  email              TEXT NOT NULL,
  program_label      TEXT,
  level              TEXT,
  sport              TEXT,
  sign_in_code_hash  TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  deleted_at         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS coaches_email ON coaches (email);

CREATE TABLE IF NOT EXISTS invites (
  code        TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  used_by     TEXT,
  used_at     TEXT,
  note        TEXT
);

CREATE TABLE IF NOT EXISTS roster (
  coach_id    TEXT NOT NULL,
  player      TEXT NOT NULL,
  positions   TEXT,
  bats        TEXT,
  throws      TEXT,
  notes       TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (coach_id, player)
);

CREATE TABLE IF NOT EXISTS schedule (
  coach_id  TEXT NOT NULL,
  date      TEXT NOT NULL,
  opponent  TEXT NOT NULL,
  site      TEXT,
  travel    TEXT,
  notes     TEXT,
  PRIMARY KEY (coach_id, date, opponent)
);

CREATE TABLE IF NOT EXISTS philosophy (
  coach_id    TEXT PRIMARY KEY,
  text        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- coach_id NULL means a shared fact built from public data, readable by every
-- coach. A non-null coach_id scopes the fact to one program.
CREATE TABLE IF NOT EXISTS opponent_facts (
  coach_id  TEXT,
  opponent  TEXT NOT NULL,
  pitcher   TEXT NOT NULL,
  fact_id   TEXT NOT NULL,
  label     TEXT NOT NULL,
  value     REAL,
  n         INTEGER,
  source    TEXT,
  as_of     TEXT
);
CREATE INDEX IF NOT EXISTS opponent_facts_lookup
  ON opponent_facts (opponent, pitcher, coach_id);
CREATE UNIQUE INDEX IF NOT EXISTS opponent_facts_key
  ON opponent_facts (IFNULL(coach_id, ''), opponent, pitcher, fact_id);

CREATE TABLE IF NOT EXISTS review_queue (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  coach_id    TEXT NOT NULL,
  kind        TEXT NOT NULL,
  draft       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'waiting'
);
CREATE INDEX IF NOT EXISTS review_queue_coach ON review_queue (coach_id, created_at);

CREATE TABLE IF NOT EXISTS audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  coach_id  TEXT,
  tool      TEXT NOT NULL,
  ok        INTEGER NOT NULL,
  note      TEXT
);
CREATE INDEX IF NOT EXISTS audit_coach ON audit (coach_id, ts);
