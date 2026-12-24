/**
 * Every read and write against D1. Nothing else in the worker writes SQL.
 *
 * Two scopes live in here and the difference between them is the whole shape of
 * this server.
 *
 * A program is a staff. It owns the files: roster, schedule, philosophy and the
 * opponent facts built for it. Two coaches on one program read and write one
 * set of those, which is what a staff means by "our roster".
 *
 * A coach is a person with a sign-in. He owns his browser sessions, the numbers
 * he was served, and his own audit rows. Every audit row carries both ids, so a
 * staff's activity reads in one place and still says which coach did it. That
 * attribution is the reason the feature exists and nothing in here drops it.
 */

import { hmac, newCode, newId, normalizeCode, safeEqual } from "./crypto";
import type {
  AdminFact,
  CoachFactRow,
  CoachRow,
  Env,
  FactRow,
  ProgramRow,
  RosterRow,
  ScheduleRow,
  ServedNumber,
} from "./types";

export function now(): string {
  return new Date().toISOString();
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export async function codeHash(env: Env, code: string): Promise<string> {
  return hmac(env.OAUTH_SIGNING_KEY, `sign-in-code:${normalizeCode(code)}`);
}

/**
 * A coach is always read with his program alongside him. The label, the level
 * and the sport live on the program row now, and every caller that had them on
 * the coach row keeps reading the same field names, because a program is what
 * those three words were always describing.
 */
const COACH_SELECT =
  "SELECT c.id, c.email, c.program_id, c.created_at, c.deleted_at," +
  " p.label AS program_label, p.level AS level, p.sport AS sport" +
  " FROM coaches c JOIN programs p ON p.id = c.program_id";

export async function coachByEmail(env: Env, email: string): Promise<CoachRow | null> {
  return env.DB.prepare(`${COACH_SELECT} WHERE c.email = ? AND c.deleted_at IS NULL`)
    .bind(normalizeEmail(email))
    .first<CoachRow>();
}

export async function coachById(env: Env, id: string): Promise<CoachRow | null> {
  return env.DB.prepare(`${COACH_SELECT} WHERE c.id = ? AND c.deleted_at IS NULL`)
    .bind(id)
    .first<CoachRow>();
}

/* ------------------------------------------------------------------ *
 * Programs
 * ------------------------------------------------------------------ */

export async function createProgram(
  env: Env,
  label: string,
  level?: string | null,
  sport?: string | null,
): Promise<string> {
  const id = newId("prog");
  await env.DB.prepare(
    "INSERT INTO programs (id, label, level, sport, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, label || null, level ?? null, sport ?? null, now())
    .run();
  return id;
}

export async function programById(env: Env, id: string): Promise<ProgramRow | null> {
  return env.DB.prepare("SELECT * FROM programs WHERE id = ?").bind(id).first<ProgramRow>();
}

/**
 * Everybody signed in on this staff, oldest first.
 *
 * get_profile reads this and says the addresses out loud. A coach whose roster
 * somebody else can now overwrite has to be able to see who that somebody is,
 * from inside the chat, without asking anybody. That is a correctness rule here
 * and not a nicety.
 */
export async function coachesOnProgram(
  env: Env,
  programId: string,
): Promise<Array<{ id: string; email: string; created_at: string }>> {
  const { results } = await env.DB.prepare(
    "SELECT id, email, created_at FROM coaches WHERE program_id = ? AND deleted_at IS NULL" +
      " ORDER BY created_at, id",
  )
    .bind(programId)
    .all<{ id: string; email: string; created_at: string }>();
  return results ?? [];
}

export async function checkSignInCode(
  env: Env,
  email: string,
  code: string,
): Promise<CoachRow | null> {
  const coach = await coachByEmail(env, email);
  if (!coach) return null;
  const row = await env.DB.prepare("SELECT sign_in_code_hash FROM coaches WHERE id = ?")
    .bind(coach.id)
    .first<{ sign_in_code_hash: string }>();
  if (!row) return null;
  return safeEqual(row.sign_in_code_hash, await codeHash(env, code)) ? coach : null;
}

export interface NewCoach {
  coach: CoachRow;
  signInCode: string;
}

/**
 * Redeem an invite and create the coach. Returns null when the code is not a
 * live invite. The sign-in code is returned once and only once: what is kept
 * is its hash, so a lost code cannot be looked up, only replaced.
 *
 * The invite decides which program the new coach lands on. A code the operator
 * bound to an existing program joins that program, and the coach walks into a staff that
 * already has a roster, a schedule and a philosophy on file. A code bound to
 * nothing makes a new program from the label he types, which is exactly what
 * every invite did before programs existed. That is how a second coach gets on
 * a staff: the operator issues him a bound code, the same way every other
 * code is issued. There is no self-serve "invite your colleague" anywhere in this server.
 */
export async function redeemInvite(
  env: Env,
  email: string,
  inviteCode: string,
  programLabel: string,
): Promise<NewCoach | null> {
  const code = normalizeCode(inviteCode);
  const invite = await env.DB.prepare(
    "SELECT code, program_id FROM invites WHERE REPLACE(code, '-', '') = ? AND used_by IS NULL",
  )
    .bind(code)
    .first<{ code: string; program_id: string | null }>();
  if (!invite) return null;

  // A bound code joins the program it names. If that program has been deleted
  // since the code was issued, the code falls back to making a new one rather
  // than failing a coach at the door over an operator's bookkeeping.
  let programId = invite.program_id
    ? (await programById(env, invite.program_id))?.id ?? null
    : null;
  if (!programId) programId = await createProgram(env, programLabel);

  const signInCode = newCode();
  const id = newId("coach");
  const ts = now();
  const stored = normalizeEmail(email);

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO coaches (id, email, program_id, sign_in_code_hash, created_at)" +
        " VALUES (?, ?, ?, ?, ?)",
    ).bind(id, stored, programId, await codeHash(env, signInCode), ts),
    env.DB.prepare("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?").bind(
      id,
      ts,
      invite.code,
    ),
  ]);

  const coach = await coachById(env, id);
  return coach ? { coach, signInCode } : null;
}

/* ------------------------------------------------------------------ *
 * The staff's files
 *
 * Everything below this line is keyed on the program, not on the coach. Two
 * coaches on one staff read the same rows and write over each other's, which is
 * the point: it is one roster because there is one team.
 * ------------------------------------------------------------------ */

export async function getRoster(env: Env, programId: string): Promise<RosterRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT player, positions, bats, throws, notes FROM roster WHERE program_id = ? ORDER BY player",
  )
    .bind(programId)
    .all<RosterRow>();
  return results ?? [];
}

export async function replaceRoster(
  env: Env,
  programId: string,
  rows: RosterRow[],
): Promise<number> {
  const ts = now();
  const statements = [
    env.DB.prepare("DELETE FROM roster WHERE program_id = ?").bind(programId),
    ...rows.map((r) =>
      env.DB
        .prepare(
          "INSERT OR REPLACE INTO roster (program_id, player, positions, bats, throws, notes, updated_at)" +
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(programId, r.player, r.positions, r.bats, r.throws, r.notes, ts),
    ),
  ];
  await env.DB.batch(statements);
  return rows.length;
}

export async function getSchedule(env: Env, programId: string): Promise<ScheduleRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT date, opponent, game_no, site, travel, notes FROM schedule" +
      " WHERE program_id = ? ORDER BY date, opponent, game_no",
  )
    .bind(programId)
    .all<ScheduleRow>();
  return results ?? [];
}

export async function replaceSchedule(
  env: Env,
  programId: string,
  rows: ScheduleRow[],
): Promise<number> {
  const statements = [
    env.DB.prepare("DELETE FROM schedule WHERE program_id = ?").bind(programId),
    ...rows.map((r) =>
      env.DB
        .prepare(
          "INSERT OR REPLACE INTO schedule (program_id, date, opponent, game_no, site, travel, notes)" +
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(programId, r.date, r.opponent, r.game_no ?? 1, r.site, r.travel, r.notes),
    ),
  ];
  await env.DB.batch(statements);
  return rows.length;
}

export async function getPhilosophy(env: Env, programId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT text FROM philosophy WHERE program_id = ?")
    .bind(programId)
    .first<{ text: string }>();
  return row?.text ?? null;
}

export async function setPhilosophy(env: Env, programId: string, text: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO philosophy (program_id, text, updated_at) VALUES (?, ?, ?)" +
      " ON CONFLICT(program_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at",
  )
    .bind(programId, text, now())
    .run();
}

/**
 * A staff sees the facts it owns plus the shared public-data facts, and it sees
 * which is which.
 *
 * `charted` is the whole point of this query. A row is the staff's own charting
 * when it is scoped to a program and its id is a c, which is the id the facts
 * upload assigns and nothing else ever writes. A computed fact is an f, shared
 * or program scoped, and it came from public play by play rather than from
 * somebody in the stands with a clipboard. The two answer the same question
 * differently often enough that handing a coach one undifferentiated list would
 * be the dishonest version of this feature. Charted rows sort first inside each
 * pitcher, and the tools print them as their own named group.
 */
export async function factsFor(
  env: Env,
  programId: string,
  opponent: string,
  pitcher?: string,
): Promise<FactRow[]> {
  const sql =
    "SELECT opponent, pitcher, fact_id, label, value, n, source, as_of," +
    " CASE WHEN program_id IS NOT NULL AND fact_id LIKE 'c%' THEN 1 ELSE 0 END AS charted" +
    " FROM opponent_facts" +
    " WHERE (program_id = ? OR program_id IS NULL) AND LOWER(opponent) = LOWER(?)" +
    (pitcher ? " AND LOWER(pitcher) = LOWER(?)" : "") +
    // Sort f1, f2, f10 rather than f1, f10, f2. A facts sheet a coach reads
    // out of order looks like a facts sheet that lost something.
    " ORDER BY pitcher, charted DESC, LENGTH(fact_id), fact_id";
  const stmt = pitcher
    ? env.DB.prepare(sql).bind(programId, opponent, pitcher)
    : env.DB.prepare(sql).bind(programId, opponent);
  const { results } = await stmt.all<FactRow>();
  return results ?? [];
}

export async function opponentsWithFacts(env: Env, programId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT opponent FROM opponent_facts WHERE program_id = ? OR program_id IS NULL ORDER BY opponent",
  )
    .bind(programId)
    .all<{ opponent: string }>();
  return (results ?? []).map((r) => r.opponent);
}

/**
 * One queue per staff, and every row in it says which coach asked for it. Both
 * ids are written: the program is why the other coach can see the draft at all,
 * and the coach id is the answer to "who wrote this".
 */
export async function queueDraft(
  env: Env,
  programId: string,
  coachId: string,
  kind: string,
  draft: string,
): Promise<number> {
  const res = await env.DB.prepare(
    "INSERT INTO review_queue (program_id, coach_id, kind, draft, created_at, status)" +
      " VALUES (?, ?, ?, ?, ?, 'waiting')",
  )
    .bind(programId, coachId, kind, draft, now())
    .run();
  return Number(res.meta.last_row_id ?? 0);
}

/**
 * The audit row. coach_id is who did it and program_id is whose files it was
 * done to. A shared staff is the reason both have to be here: filtering by
 * program answers "what happened to our roster", and the coach id on the row is
 * the only thing that answers "which of us did it". Neither one is optional.
 */
export async function writeAudit(
  env: Env,
  coachId: string | null,
  programId: string | null,
  tool: string,
  ok: boolean,
  note: string,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO audit (ts, coach_id, program_id, tool, ok, note) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(now(), coachId, programId, tool, ok ? 1 : 0, note)
    .run();
}

export interface DeleteCounts {
  roster: number;
  schedule: number;
  philosophy: number;
  facts: number;
  drafts: number;
  /** Coaches still signed in on this program after this one leaves. */
  remaining: number;
  /** True when the staff's files went with him, which is only ever the last one out. */
  programRemoved: boolean;
}

/**
 * Retire one coach's account.
 *
 * The rule a shared program forces, and the one thing about deletion that had
 * to change: a coach leaving is not a staff leaving. If anybody else is still
 * on the program, the roster, the schedule, the philosophy and the facts are
 * theirs and they stay, and what goes is this coach's own material: his browser
 * sessions, the numbers served to him, his audit rows and the drafts he wrote.
 * The survivor signs in the next morning to a program that is exactly as he
 * left it.
 *
 * Only the last coach out takes the program with him, and then everything goes,
 * including the programs row itself, because a program with nobody on it is not
 * data anybody can reach.
 */
export async function deleteCoachData(env: Env, coachId: string): Promise<DeleteCounts> {
  const coach = await coachById(env, coachId);
  const programId = coach?.program_id ?? null;
  const others = programId
    ? (await coachesOnProgram(env, programId)).filter((c) => c.id !== coachId)
    : [];
  const last = others.length === 0;

  const countProgram = async (table: string) => {
    if (!programId || !last) return 0;
    const row = await env.DB.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE program_id = ?`)
      .bind(programId)
      .first<{ c: number }>();
    return row?.c ?? 0;
  };
  const draftsRow = await env.DB.prepare(
    last
      ? "SELECT COUNT(*) AS c FROM review_queue WHERE program_id = ?"
      : "SELECT COUNT(*) AS c FROM review_queue WHERE coach_id = ?",
  )
    .bind(last ? (programId ?? "") : coachId)
    .first<{ c: number }>();

  const counts: DeleteCounts = {
    roster: await countProgram("roster"),
    schedule: await countProgram("schedule"),
    philosophy: await countProgram("philosophy"),
    facts: await countProgram("opponent_facts"),
    drafts: draftsRow?.c ?? 0,
    remaining: others.length,
    programRemoved: last && programId !== null,
  };

  // The coach's own material, whether or not he is the last one out.
  const statements = [
    env.DB.prepare("DELETE FROM served_numbers WHERE coach_id = ?").bind(coachId),
    env.DB.prepare("DELETE FROM sessions WHERE coach_id = ?").bind(coachId),
    env.DB.prepare("DELETE FROM audit WHERE coach_id = ?").bind(coachId),
    env.DB.prepare("DELETE FROM review_queue WHERE coach_id = ?").bind(coachId),
    env.DB
      .prepare("UPDATE coaches SET deleted_at = ?, sign_in_code_hash = '' WHERE id = ?")
      .bind(now(), coachId),
  ];

  if (last && programId) {
    statements.push(
      env.DB.prepare("DELETE FROM roster WHERE program_id = ?").bind(programId),
      env.DB.prepare("DELETE FROM schedule WHERE program_id = ?").bind(programId),
      env.DB.prepare("DELETE FROM philosophy WHERE program_id = ?").bind(programId),
      env.DB.prepare("DELETE FROM opponent_facts WHERE program_id = ?").bind(programId),
      env.DB.prepare("DELETE FROM review_queue WHERE program_id = ?").bind(programId),
      // Any invite still bound to this program would otherwise let somebody
      // join a staff that no longer exists.
      env.DB
        .prepare("UPDATE invites SET program_id = NULL WHERE program_id = ? AND used_by IS NULL")
        .bind(programId),
      env.DB.prepare("DELETE FROM programs WHERE id = ?").bind(programId),
    );
  }

  await env.DB.batch(statements);
  return counts;
}

/* ------------------------------------------------------------------ *
 * Invites
 * ------------------------------------------------------------------ */

/**
 * A code with no program on it behaves exactly as every code did before
 * programs existed: it makes a new program for a new coach. A code bound to a
 * program adds whoever redeems it to that staff, and that is the only way onto
 * an existing one.
 */
export async function createInvite(
  env: Env,
  note: string,
  programId?: string | null,
): Promise<string> {
  const code = newCode();
  await env.DB.prepare(
    "INSERT INTO invites (code, created_at, note, program_id) VALUES (?, ?, ?, ?)",
  )
    .bind(code, now(), note || null, programId ?? null)
    .run();
  return code;
}

/* ------------------------------------------------------------------ *
 * Browser sessions for /setup
 *
 * The cookie carries a signed session id. The row is what makes it real, so
 * signing out and deleting a coach's data both end live sessions at once.
 * ------------------------------------------------------------------ */

const SESSION_DAYS = 30;

export async function newSession(env: Env, coachId: string): Promise<string> {
  const id = newId("sess");
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 86400_000);
  await env.DB.prepare(
    "INSERT INTO sessions (id, coach_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(id, coachId, created.toISOString(), expires.toISOString())
    .run();
  return id;
}

export async function sessionCoach(env: Env, sessionId: string): Promise<CoachRow | null> {
  const row = await env.DB.prepare(
    "SELECT coach_id, expires_at FROM sessions WHERE id = ?",
  )
    .bind(sessionId)
    .first<{ coach_id: string; expires_at: string }>();
  if (!row) return null;
  if (row.expires_at <= now()) {
    await endSession(env, sessionId);
    return null;
  }
  return coachById(env, row.coach_id);
}

export async function endSession(env: Env, sessionId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
}

/* ------------------------------------------------------------------ *
 * Sign-in attempts
 *
 * Issue A4. A twelve character code out of a 32 character alphabet is plenty
 * against a person and nothing at all against a script that never stops. This
 * counts the failures per address over a short window and stops answering for
 * a few minutes when there are too many. It is deliberately per address rather
 * than per IP, because a school network is one IP for a whole staff.
 * ------------------------------------------------------------------ */

export const SIGNIN_WINDOW_MINUTES = 10;
export const SIGNIN_MAX_FAILURES = 6;

export async function recordSignInAttempt(env: Env, email: string, ok: boolean): Promise<void> {
  const cutoff = new Date(Date.now() - SIGNIN_WINDOW_MINUTES * 60_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM signin_attempts WHERE ts < ?").bind(cutoff),
    env.DB
      .prepare("INSERT INTO signin_attempts (email, ts, ok) VALUES (?, ?, ?)")
      .bind(normalizeEmail(email), now(), ok ? 1 : 0),
  ]);
}

/** How many failures this address has had inside the window. */
export async function recentSignInFailures(env: Env, email: string): Promise<number> {
  const cutoff = new Date(Date.now() - SIGNIN_WINDOW_MINUTES * 60_000).toISOString();
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM signin_attempts WHERE email = ? AND ok = 0 AND ts >= ?",
  )
    .bind(normalizeEmail(email), cutoff)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

/** A successful sign-in clears the count, so a coach who finally got it is free. */
export async function clearSignInAttempts(env: Env, email: string): Promise<void> {
  await env.DB.prepare("DELETE FROM signin_attempts WHERE email = ?")
    .bind(normalizeEmail(email))
    .run();
}

/** Give a coach a fresh sign-in code and return it once. */
export async function resetSignInCode(env: Env, coachId: string): Promise<string> {
  const code = newCode();
  await env.DB.prepare("UPDATE coaches SET sign_in_code_hash = ? WHERE id = ?")
    .bind(await codeHash(env, code), coachId)
    .run();
  return code;
}

/* ------------------------------------------------------------------ *
 * Numbers served, and the check over them
 * ------------------------------------------------------------------ */

/** How far back check_numbers looks. One working session at a desk. */
export const SERVED_WINDOW_HOURS = 12;

export async function recordServed(
  env: Env,
  coachId: string,
  served: ServedNumber[],
): Promise<void> {
  if (served.length === 0) return;
  const ts = now();
  const cutoff = new Date(Date.now() - SERVED_WINDOW_HOURS * 3600_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM served_numbers WHERE coach_id = ? AND ts < ?").bind(coachId, cutoff),
    ...served.map((s) =>
      env.DB
        .prepare(
          "INSERT INTO served_numbers (coach_id, value, fact_id, label, ts) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(coachId, s.value, s.fact_id, s.label ?? null, ts),
    ),
  ]);
}

export async function servedNumbers(env: Env, coachId: string): Promise<ServedNumber[]> {
  const cutoff = new Date(Date.now() - SERVED_WINDOW_HOURS * 3600_000).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT value, fact_id, label FROM served_numbers WHERE coach_id = ? AND ts >= ? ORDER BY ts DESC LIMIT 4000",
  )
    .bind(coachId, cutoff)
    .all<ServedNumber>();
  return results ?? [];
}

/* ------------------------------------------------------------------ *
 * Opponent facts, written by the admin endpoint
 * ------------------------------------------------------------------ */

/**
 * coach_email on a fact row still means what it always meant: scope this fact
 * to that coach's program rather than sharing it with everybody. The field is
 * an address because an address is what the machine pushing facts has; what it
 * resolves to now is the staff, so the coach's colleagues see the same facts he
 * does.
 */
export async function upsertFacts(env: Env, rows: AdminFact[]): Promise<number> {
  if (rows.length === 0) return 0;
  const statements = [];
  for (const r of rows) {
    let programId: string | null = null;
    if (r.coach_email) {
      const coach = await coachByEmail(env, r.coach_email);
      if (!coach) throw new Error(`No coach on file for ${r.coach_email}`);
      programId = coach.program_id;
    }
    statements.push(
      env.DB
        .prepare(
          "INSERT INTO opponent_facts (program_id, opponent, pitcher, fact_id, label, value, n, source, as_of)" +
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)" +
            " ON CONFLICT (IFNULL(program_id, ''), opponent, pitcher, fact_id) DO UPDATE SET" +
            " label = excluded.label, value = excluded.value, n = excluded.n," +
            " source = excluded.source, as_of = excluded.as_of",
        )
        .bind(
          programId,
          r.opponent,
          r.pitcher,
          r.fact_id,
          r.label,
          r.value ?? null,
          r.n ?? null,
          r.source ?? null,
          r.as_of ?? null,
        ),
    );
  }
  await env.DB.batch(statements);
  return rows.length;
}

/* ------------------------------------------------------------------ *
 * Opponent facts a staff charted itself, written by /setup/facts
 * ------------------------------------------------------------------ */

/** The prefix that marks a fact as a staff's own charting, everywhere. */
export const CHARTED_PREFIX = "c";

/** How the source reads on a charted fact. The date is the day it was uploaded. */
export function chartedSource(uploadedOn: string): string {
  return `charted by this staff, uploaded ${uploadedOn}`;
}

/** How many charted facts this program holds, which is what the ceiling counts. */
export async function countChartedFacts(env: Env, programId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM opponent_facts WHERE program_id = ? AND fact_id LIKE 'c%'",
  )
    .bind(programId)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

/** The opponents this program has charted itself, with a count and the newest source line. */
export async function chartedOpponents(
  env: Env,
  programId: string,
): Promise<Array<{ opponent: string; facts: number; source: string | null }>> {
  const { results } = await env.DB.prepare(
    "SELECT opponent, COUNT(*) AS facts, MAX(source) AS source FROM opponent_facts" +
      " WHERE program_id = ? AND fact_id LIKE 'c%' GROUP BY opponent ORDER BY opponent",
  )
    .bind(programId)
    .all<{ opponent: string; facts: number; source: string | null }>();
  return results ?? [];
}

/**
 * Write a staff's own charting, one opponent at a time.
 *
 * Three rules hold here and each of them is the reason a line of this function
 * looks the way it does.
 *
 * The server assigns the id. c1, c2 and so on, counted per opponent and
 * pitcher, so a coach who sees c3 in an answer knows he is looking at his own
 * charting rather than at something computed. Nothing in the uploaded file can
 * reach this number.
 *
 * The server writes the source. It says the staff charted it and it carries the
 * day it was uploaded. A number a coach wrote down in the stands must never be
 * quotable as public data analysis, and the only way to guarantee that is for
 * the column never to be under his control.
 *
 * A re-upload replaces that program's rows for the opponents in the file and
 * touches nothing else. The delete is bound to this program id and to those
 * opponent names, so a shared row, whose program_id is null, and another
 * staff's row are both outside it by construction.
 */
export async function replaceChartedFacts(
  env: Env,
  programId: string,
  rows: CoachFactRow[],
  uploadedOn?: string,
): Promise<{ written: number; opponents: string[] }> {
  const source = chartedSource(uploadedOn ?? now().slice(0, 10));
  const opponents = [...new Map(rows.map((r) => [r.opponent.toLowerCase(), r.opponent])).values()];

  const perPitcher = new Map<string, number>();
  const statements = [
    ...opponents.map((opponent) =>
      env.DB
        .prepare(
          "DELETE FROM opponent_facts WHERE program_id = ? AND LOWER(opponent) = LOWER(?)" +
            " AND fact_id LIKE 'c%'",
        )
        .bind(programId, opponent),
    ),
    ...rows.map((r) => {
      const key = `${r.opponent.toLowerCase()}|${r.pitcher.toLowerCase()}`;
      const next = (perPitcher.get(key) ?? 0) + 1;
      perPitcher.set(key, next);
      return env.DB
        .prepare(
          "INSERT INTO opponent_facts (program_id, opponent, pitcher, fact_id, label, value, n, source, as_of)" +
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)" +
            " ON CONFLICT (IFNULL(program_id, ''), opponent, pitcher, fact_id) DO UPDATE SET" +
            " label = excluded.label, value = excluded.value, n = excluded.n," +
            " source = excluded.source, as_of = excluded.as_of",
        )
        .bind(
          programId,
          r.opponent,
          r.pitcher,
          `${CHARTED_PREFIX}${next}`,
          r.label,
          r.value,
          r.n,
          source,
          r.as_of ?? null,
        );
    }),
  ];
  await env.DB.batch(statements);
  return { written: rows.length, opponents };
}

/** Every pitcher on file for one opponent, with how many facts each has. */
export async function pitchersFor(
  env: Env,
  programId: string,
  opponent: string,
): Promise<Array<{ pitcher: string; facts: number }>> {
  const { results } = await env.DB.prepare(
    "SELECT pitcher, COUNT(*) AS facts FROM opponent_facts" +
      " WHERE (program_id = ? OR program_id IS NULL) AND LOWER(opponent) = LOWER(?)" +
      " GROUP BY pitcher ORDER BY pitcher",
  )
    .bind(programId, opponent)
    .all<{ pitcher: string; facts: number }>();
  return results ?? [];
}

/**
 * The staff's queue, newest first, with the address of the coach who asked on
 * every row. One queue for the staff is the point; saying who wrote each draft
 * is what keeps that from being anonymous.
 */
export async function recentDrafts(
  env: Env,
  programId: string,
  limit = 10,
): Promise<
  Array<{ id: number; kind: string; draft: string; created_at: string; coach_email: string | null }>
> {
  const { results } = await env.DB.prepare(
    "SELECT q.id, q.kind, q.draft, q.created_at, c.email AS coach_email FROM review_queue q" +
      " LEFT JOIN coaches c ON c.id = q.coach_id WHERE q.program_id = ?" +
      " ORDER BY q.created_at DESC, q.id DESC LIMIT ?",
  )
    .bind(programId, limit)
    .all<{
      id: number;
      kind: string;
      draft: string;
      created_at: string;
      coach_email: string | null;
    }>();
  return results ?? [];
}
