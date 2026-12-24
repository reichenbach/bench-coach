-- Programs: one staff, one set of files, and the audit still says who.
--
-- The shape this replaces was one email, one account, one set of files. Two
-- coaches on one staff had two bad choices: share a sign-in, which works and
-- means the audit cannot tell them apart, or take two invites and upload the
-- same roster twice into two accounts that then drift. That is issue E3 in
-- docs/coach_issues.md and it is the thing coaches ask for.
--
-- What a program owns: roster, schedule, philosophy, opponent_facts. Those are
-- the staff's files and they move from coach_id to program_id.
--
-- What stays with the coach: sessions, served_numbers, and audit. Audit gains
-- program_id as well so a staff's activity can be read in one place, but the
-- coach_id on every row stays, because knowing which coach did what is the
-- whole point of the feature and not a detail of it. review_queue is the same
-- idea from the other side: it becomes program scoped so a staff sees one
-- queue, and it keeps coach_id so every draft in that queue says who asked.
--
-- invites gains a nullable program_id. A code with one set joins that program.
-- A code with none creates a new program, which is exactly what happens today,
-- so nothing about onboarding a new staff changes.
--
-- Backfill: every existing coach gets his own program, carrying the label, the
-- level and the sport that used to live on the coaches row, and every row he
-- owns moves to it. A solo coach sees no difference at all, which is the test
-- this migration has to pass.
--
-- SQLite cannot add a NOT NULL column or change a primary key in place, so the
-- four shared tables and coaches are rebuilt the way migrations/0003 rebuilt
-- schedule: make the new table, copy, drop, rename. Every staging table is
-- dropped first, so a run that died half way through leaves nothing behind for
-- the next one to collide with. No row is filtered out anywhere below: every
-- copy is a straight SELECT of the whole table.

DROP TABLE IF EXISTS programs_new;
DROP TABLE IF EXISTS coaches_new;
DROP TABLE IF EXISTS roster_new;
DROP TABLE IF EXISTS schedule_new;
DROP TABLE IF EXISTS philosophy_new;
DROP TABLE IF EXISTS opponent_facts_new;
DROP TABLE IF EXISTS review_queue_new;
DROP TABLE IF EXISTS audit_new;

-- ---------------------------------------------------------------- --
-- The program itself
-- ---------------------------------------------------------------- --

CREATE TABLE IF NOT EXISTS programs (
  id          TEXT PRIMARY KEY,
  label       TEXT,
  level       TEXT,
  sport       TEXT,
  created_at  TEXT NOT NULL
);

-- One program per existing coach, id derived from his so the backfill is
-- deterministic and can be read back by eye. The label, level and sport move
-- off the coaches row and live here from now on.
INSERT OR IGNORE INTO programs (id, label, level, sport, created_at)
  SELECT 'prog_' || REPLACE(id, 'coach_', ''), program_label, level, sport, created_at
  FROM coaches;

-- ---------------------------------------------------------------- --
-- coaches: program_id, NOT NULL after the backfill above
-- ---------------------------------------------------------------- --

CREATE TABLE coaches_new (
  id                 TEXT PRIMARY KEY,
  email              TEXT NOT NULL,
  program_id         TEXT NOT NULL,
  sign_in_code_hash  TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  deleted_at         TEXT
);

INSERT INTO coaches_new (id, email, program_id, sign_in_code_hash, created_at, deleted_at)
  SELECT id, email, 'prog_' || REPLACE(id, 'coach_', ''), sign_in_code_hash, created_at, deleted_at
  FROM coaches;

DROP TABLE coaches;
ALTER TABLE coaches_new RENAME TO coaches;

CREATE UNIQUE INDEX IF NOT EXISTS coaches_email ON coaches (email);
CREATE INDEX IF NOT EXISTS coaches_program ON coaches (program_id);

-- ---------------------------------------------------------------- --
-- The staff's files
-- ---------------------------------------------------------------- --

CREATE TABLE roster_new (
  program_id  TEXT NOT NULL,
  player      TEXT NOT NULL,
  positions   TEXT,
  bats        TEXT,
  throws      TEXT,
  notes       TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (program_id, player)
);

INSERT OR REPLACE INTO roster_new (program_id, player, positions, bats, throws, notes, updated_at)
  SELECT 'prog_' || REPLACE(r.coach_id, 'coach_', ''), r.player, r.positions, r.bats, r.throws,
         r.notes, r.updated_at
  FROM roster r;

DROP TABLE roster;
ALTER TABLE roster_new RENAME TO roster;

CREATE TABLE schedule_new (
  program_id  TEXT NOT NULL,
  date        TEXT NOT NULL,
  opponent    TEXT NOT NULL,
  game_no     INTEGER NOT NULL DEFAULT 1,
  site        TEXT,
  travel      TEXT,
  notes       TEXT,
  PRIMARY KEY (program_id, date, opponent, game_no)
);

INSERT OR REPLACE INTO schedule_new (program_id, date, opponent, game_no, site, travel, notes)
  SELECT 'prog_' || REPLACE(s.coach_id, 'coach_', ''), s.date, s.opponent, s.game_no, s.site,
         s.travel, s.notes
  FROM schedule s;

DROP TABLE schedule;
ALTER TABLE schedule_new RENAME TO schedule;

CREATE INDEX IF NOT EXISTS schedule_program_date ON schedule (program_id, date);

CREATE TABLE philosophy_new (
  program_id  TEXT PRIMARY KEY,
  text        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

INSERT OR REPLACE INTO philosophy_new (program_id, text, updated_at)
  SELECT 'prog_' || REPLACE(p.coach_id, 'coach_', ''), p.text, p.updated_at
  FROM philosophy p;

DROP TABLE philosophy;
ALTER TABLE philosophy_new RENAME TO philosophy;

-- program_id NULL still means a shared fact built from public data that every
-- program can read. A non-null program_id scopes the fact to one staff.
CREATE TABLE opponent_facts_new (
  program_id  TEXT,
  opponent    TEXT NOT NULL,
  pitcher     TEXT NOT NULL,
  fact_id     TEXT NOT NULL,
  label       TEXT NOT NULL,
  value       REAL,
  n           INTEGER,
  source      TEXT,
  as_of       TEXT
);

INSERT INTO opponent_facts_new (program_id, opponent, pitcher, fact_id, label, value, n, source, as_of)
  SELECT CASE WHEN f.coach_id IS NULL THEN NULL
              ELSE 'prog_' || REPLACE(f.coach_id, 'coach_', '') END,
         f.opponent, f.pitcher, f.fact_id, f.label, f.value, f.n, f.source, f.as_of
  FROM opponent_facts f;

DROP TABLE opponent_facts;
ALTER TABLE opponent_facts_new RENAME TO opponent_facts;

CREATE INDEX IF NOT EXISTS opponent_facts_lookup
  ON opponent_facts (opponent, pitcher, program_id);
CREATE UNIQUE INDEX IF NOT EXISTS opponent_facts_key
  ON opponent_facts (IFNULL(program_id, ''), opponent, pitcher, fact_id);

-- ---------------------------------------------------------------- --
-- The queue: one per staff, every row saying who asked
-- ---------------------------------------------------------------- --

CREATE TABLE review_queue_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id  TEXT NOT NULL,
  coach_id    TEXT NOT NULL,
  kind        TEXT NOT NULL,
  draft       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'waiting'
);

INSERT INTO review_queue_new (id, program_id, coach_id, kind, draft, created_at, status)
  SELECT q.id, 'prog_' || REPLACE(q.coach_id, 'coach_', ''), q.coach_id, q.kind, q.draft,
         q.created_at, q.status
  FROM review_queue q;

DROP TABLE review_queue;
ALTER TABLE review_queue_new RENAME TO review_queue;

CREATE INDEX IF NOT EXISTS review_queue_program ON review_queue (program_id, created_at);
CREATE INDEX IF NOT EXISTS review_queue_coach ON review_queue (coach_id, created_at);

-- ---------------------------------------------------------------- --
-- Audit: program_id added, coach_id never dropped
-- ---------------------------------------------------------------- --

CREATE TABLE audit_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,
  coach_id    TEXT,
  program_id  TEXT,
  tool        TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  note        TEXT
);

INSERT INTO audit_new (id, ts, coach_id, program_id, tool, ok, note)
  SELECT a.id, a.ts, a.coach_id,
         CASE WHEN a.coach_id IS NULL THEN NULL
              ELSE 'prog_' || REPLACE(a.coach_id, 'coach_', '') END,
         a.tool, a.ok, a.note
  FROM audit a;

DROP TABLE audit;
ALTER TABLE audit_new RENAME TO audit;

CREATE INDEX IF NOT EXISTS audit_coach ON audit (coach_id, ts);
CREATE INDEX IF NOT EXISTS audit_program ON audit (program_id, ts);

-- ---------------------------------------------------------------- --
-- Invites: a code can be bound to a program
-- ---------------------------------------------------------------- --
--
-- ALTER TABLE ADD COLUMN is enough here because the column is nullable and
-- null is the behavior that already exists: redeeming an unbound code creates
-- a new program for a new coach, exactly as it does today. A bound code joins
-- the program it names, and that is how a second coach gets onto a staff.
-- There is no self-serve invite anywhere in this server; the operator issues the code.

ALTER TABLE invites ADD COLUMN program_id TEXT;
