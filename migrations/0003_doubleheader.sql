-- A doubleheader is two games on one date against one opponent, and the first
-- cut of this schema could not hold one. The primary key was
-- (coach_id, date, opponent), so the second game of a Saturday twin bill was
-- silently replaced by the first, and a coach reading his schedule back saw one
-- game where he had two. Nothing told him.
--
-- game_no is which game of that day it is. One for a single game, one and two
-- for a doubleheader. It is part of the key and nothing else; no tool takes it
-- as an argument, and it exists so two rows can coexist.

CREATE TABLE IF NOT EXISTS schedule_new (
  coach_id  TEXT NOT NULL,
  date      TEXT NOT NULL,
  opponent  TEXT NOT NULL,
  game_no   INTEGER NOT NULL DEFAULT 1,
  site      TEXT,
  travel    TEXT,
  notes     TEXT,
  PRIMARY KEY (coach_id, date, opponent, game_no)
);

INSERT INTO schedule_new (coach_id, date, opponent, game_no, site, travel, notes)
  SELECT coach_id, date, opponent, 1, site, travel, notes FROM schedule;

DROP TABLE schedule;
ALTER TABLE schedule_new RENAME TO schedule;

CREATE INDEX IF NOT EXISTS schedule_coach_date ON schedule (coach_id, date);
