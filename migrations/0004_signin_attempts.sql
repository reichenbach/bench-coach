-- Sign-in attempts, so a code cannot be guessed.
--
-- The whole account system here is one email plus one twelve character code
-- out of a 32 character alphabet, and nothing was counting the tries. That is
-- fine against a person typing on a phone and not fine against a script. Issue
-- A4 in the coach issues doc asked for this in so many words.
--
-- One row per attempt, keyed by the address that was typed. Rows older than the
-- window are swept on write, so this table stays roughly as long as the number
-- of people signing in right now.

CREATE TABLE IF NOT EXISTS signin_attempts (
  email  TEXT NOT NULL,
  ts     TEXT NOT NULL,
  ok     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS signin_attempts_email ON signin_attempts (email, ts);
