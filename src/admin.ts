/**
 * The admin read: everything the operator needs to know about the running server in
 * one document.
 *
 * This is the usual query set, run in one request instead of
 * eight wrangler invocations, so the ops console can render it. It is read
 * only. Nothing here writes a row and nothing here can change a coach's data.
 *
 * What it deliberately does not return: a sign-in code, an invite code, a
 * philosophy document, a roster name, a schedule, or the body of a draft
 * beyond the first eighty characters. Counts and identifiers are what an
 * operator needs; a coach's files are his. The audit table already holds no
 * question and no answer, which is the trade made in db.ts and the right one.
 *
 * An invite code is not in here either, and that is on purpose. A code is a
 * credential. It is shown once by POST /admin/invites, at the moment it is
 * created, and after that the note is how you tell one invite from another.
 */

import { SERVED_WINDOW_HOURS, SIGNIN_WINDOW_MINUTES } from "./db";
import type { Env } from "./types";

/** Every table in the schema, so the row counts cannot drift from migrations. */
const TABLES = [
  "programs",
  "coaches",
  "invites",
  "roster",
  "schedule",
  "philosophy",
  "opponent_facts",
  "review_queue",
  "audit",
  "sessions",
  "served_numbers",
  "signin_attempts",
] as const;

export interface CoachStat {
  id: string;
  email: string;
  program_id: string;
  program_label: string | null;
  level: string | null;
  sport: string | null;
  created_at: string;
  last_tool_call_at: string | null;
  roster_rows: number;
  schedule_rows: number;
  has_philosophy: boolean;
  opponents_with_facts: string[];
}

/**
 * One row per staff. The member count and the member addresses are the two
 * things an operator needs before he answers a coach who says somebody changed
 * my roster, and they are the two things he cannot work out from the coach
 * list without reading it twice.
 */
export interface ProgramStat {
  id: string;
  label: string | null;
  level: string | null;
  sport: string | null;
  created_at: string;
  members: number;
  member_emails: string[];
  roster_rows: number;
  schedule_rows: number;
  has_philosophy: boolean;
  drafts: number;
}

export interface AdminStats {
  generated_at: string;
  programs: {
    total: number;
    shared: number;
    list: ProgramStat[];
  };
  coaches: {
    total: number;
    active: number;
    deleted: number;
    list: CoachStat[];
  };
  invites: {
    unused: number;
    used: number;
    unused_list: Array<{ note: string | null; created_at: string }>;
  };
  review_queue: {
    pending: number;
    total: number;
    recent: Array<{
      id: number;
      program_id: string;
      coach: string;
      kind: string;
      created_at: string;
      preview: string;
    }>;
  };
  audit: {
    total: number;
    last_24h: { total: number; ok: number; not_ok: number; by_tool: ToolCount[] };
    last_7d: { total: number; ok: number; not_ok: number; by_tool: ToolCount[] };
    recent: Array<{
      ts: string;
      coach_id: string | null;
      program_id: string | null;
      tool: string;
      ok: boolean;
      note: string | null;
    }>;
  };
  served_numbers: { rows: number; window_hours: number };
  signin_attempts: {
    last_24h: number;
    failed_24h: number;
    window_minutes: number;
    note: string;
  };
  tables: Record<string, number>;
}

export interface ToolCount {
  tool: string;
  ok: number;
  not_ok: number;
  total: number;
}

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

/** Turn the grouped (tool, ok, count) rows into one row per tool. */
function foldByTool(rows: Array<{ tool: string; ok: number; c: number }>): {
  total: number;
  ok: number;
  not_ok: number;
  by_tool: ToolCount[];
} {
  const map = new Map<string, ToolCount>();
  let ok = 0;
  let notOk = 0;
  for (const row of rows) {
    const entry = map.get(row.tool) ?? { tool: row.tool, ok: 0, not_ok: 0, total: 0 };
    if (row.ok) {
      entry.ok += row.c;
      ok += row.c;
    } else {
      entry.not_ok += row.c;
      notOk += row.c;
    }
    entry.total += row.c;
    map.set(row.tool, entry);
  }
  const by_tool = [...map.values()].sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool));
  return { total: ok + notOk, ok, not_ok: notOk, by_tool };
}

async function window24And7d(env: Env, since: string) {
  const { results } = await env.DB.prepare(
    "SELECT tool, ok, COUNT(*) AS c FROM audit WHERE ts >= ? GROUP BY tool, ok",
  )
    .bind(since)
    .all<{ tool: string; ok: number; c: number }>();
  return foldByTool(results ?? []);
}

export async function adminStats(env: Env): Promise<AdminStats> {
  const day = isoAgo(24 * 3600_000);
  const week = isoAgo(7 * 86400_000);

  const counts = await env.DB.prepare(
    "SELECT COUNT(*) AS total," +
      " SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS active," +
      " SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted" +
      " FROM coaches",
  ).first<{ total: number; active: number; deleted: number }>();

  /*
   * One row per live coach with the four things that say whether he is really
   * using it: how much he uploaded, whether he wrote a philosophy, when a tool
   * last ran for him, and which opponents he can actually ask about. A coach
   * created a week ago with no roster is somebody who signed in once and
   * stopped, and that is a phone call rather than a mail.
   */
  const { results: coachRows } = await env.DB.prepare(
    "SELECT c.id, c.email, c.program_id, p.label AS program_label, p.level, p.sport, c.created_at," +
      " (SELECT MAX(ts) FROM audit WHERE coach_id = c.id) AS last_tool_call_at," +
      " (SELECT COUNT(*) FROM roster WHERE program_id = c.program_id) AS roster_rows," +
      " (SELECT COUNT(*) FROM schedule WHERE program_id = c.program_id) AS schedule_rows," +
      " (SELECT COUNT(*) FROM philosophy WHERE program_id = c.program_id) AS philosophy_rows" +
      " FROM coaches c JOIN programs p ON p.id = c.program_id" +
      " WHERE c.deleted_at IS NULL ORDER BY c.created_at",
  ).all<{
    id: string;
    email: string;
    program_id: string;
    program_label: string | null;
    level: string | null;
    sport: string | null;
    created_at: string;
    last_tool_call_at: string | null;
    roster_rows: number;
    schedule_rows: number;
    philosophy_rows: number;
  }>();

  // A fact with a null program_id is shared and every program can read it,
  // which is the same rule factsFor applies. Read the pairs once and fold in
  // code rather than running one query per program.
  const { results: factPairs } = await env.DB.prepare(
    "SELECT program_id, opponent FROM opponent_facts GROUP BY program_id, opponent",
  ).all<{ program_id: string | null; opponent: string }>();
  const shared = (factPairs ?? []).filter((r) => r.program_id === null).map((r) => r.opponent);
  const owned = new Map<string, string[]>();
  for (const row of factPairs ?? []) {
    if (row.program_id === null) continue;
    owned.set(row.program_id, [...(owned.get(row.program_id) ?? []), row.opponent]);
  }

  const coaches: CoachStat[] = (coachRows ?? []).map((c) => ({
    id: c.id,
    email: c.email,
    program_id: c.program_id,
    program_label: c.program_label,
    level: c.level,
    sport: c.sport,
    created_at: c.created_at,
    last_tool_call_at: c.last_tool_call_at,
    roster_rows: c.roster_rows,
    schedule_rows: c.schedule_rows,
    has_philosophy: c.philosophy_rows > 0,
    opponents_with_facts: [...new Set([...(owned.get(c.program_id) ?? []), ...shared])].sort(),
  }));

  /*
   * The staffs, with who is on each one. A program with two or more members is
   * the shape this server was built for and the one that needs watching: when a
   * coach reports that his roster changed under him, the answer is in this list
   * and in the coach_id on the audit rows, and nowhere else.
   *
   * Addresses are in here because an operator has to be able to answer "who
   * else is on my program" out of band, and they are already in the coach list
   * above. Nothing else about a coach's files is.
   */
  const { results: programRows } = await env.DB.prepare(
    "SELECT p.id, p.label, p.level, p.sport, p.created_at," +
      " (SELECT COUNT(*) FROM coaches WHERE program_id = p.id AND deleted_at IS NULL) AS members," +
      " (SELECT COUNT(*) FROM roster WHERE program_id = p.id) AS roster_rows," +
      " (SELECT COUNT(*) FROM schedule WHERE program_id = p.id) AS schedule_rows," +
      " (SELECT COUNT(*) FROM philosophy WHERE program_id = p.id) AS philosophy_rows," +
      " (SELECT COUNT(*) FROM review_queue WHERE program_id = p.id) AS drafts" +
      " FROM programs p ORDER BY p.created_at, p.id",
  ).all<{
    id: string;
    label: string | null;
    level: string | null;
    sport: string | null;
    created_at: string;
    members: number;
    roster_rows: number;
    schedule_rows: number;
    philosophy_rows: number;
    drafts: number;
  }>();

  const membersByProgram = new Map<string, string[]>();
  for (const c of coachRows ?? []) {
    membersByProgram.set(c.program_id, [...(membersByProgram.get(c.program_id) ?? []), c.email]);
  }

  const programs: ProgramStat[] = (programRows ?? []).map((p) => ({
    id: p.id,
    label: p.label,
    level: p.level,
    sport: p.sport,
    created_at: p.created_at,
    members: p.members,
    member_emails: membersByProgram.get(p.id) ?? [],
    roster_rows: p.roster_rows,
    schedule_rows: p.schedule_rows,
    has_philosophy: p.philosophy_rows > 0,
    drafts: p.drafts,
  }));

  const invite = await env.DB.prepare(
    "SELECT SUM(CASE WHEN used_by IS NULL THEN 1 ELSE 0 END) AS unused," +
      " SUM(CASE WHEN used_by IS NOT NULL THEN 1 ELSE 0 END) AS used FROM invites",
  ).first<{ unused: number; used: number }>();
  const { results: unusedInvites } = await env.DB.prepare(
    "SELECT note, created_at FROM invites WHERE used_by IS NULL ORDER BY created_at DESC",
  ).all<{ note: string | null; created_at: string }>();

  const queue = await env.DB.prepare(
    "SELECT COUNT(*) AS total," +
      " SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END) AS pending FROM review_queue",
  ).first<{ total: number; pending: number }>();
  const { results: drafts } = await env.DB.prepare(
    // coach is the address that asked for the draft, not the staff that can
    // read it. On a shared program those are two different things and both are
    // worth having here.
    "SELECT r.id, r.program_id, c.email AS coach, r.kind, r.created_at, SUBSTR(r.draft, 1, 80) AS preview" +
      " FROM review_queue r LEFT JOIN coaches c ON c.id = r.coach_id" +
      " ORDER BY r.created_at DESC, r.id DESC LIMIT 20",
  ).all<{
    id: number;
    program_id: string;
    coach: string | null;
    kind: string;
    created_at: string;
    preview: string;
  }>();

  const auditTotal = await env.DB.prepare("SELECT COUNT(*) AS c FROM audit").first<{ c: number }>();
  const last24 = await window24And7d(env, day);
  const last7 = await window24And7d(env, week);
  const { results: auditRows } = await env.DB.prepare(
    // ts is an ISO string written by the worker, so two calls inside the same
    // millisecond carry the same one. The autoincrement id is the tiebreak,
    // otherwise "the last thirty" comes back in an order that changes between
    // two reads of the same table.
    "SELECT ts, coach_id, program_id, tool, ok, note FROM audit ORDER BY ts DESC, id DESC LIMIT 30",
  ).all<{
    ts: string;
    coach_id: string | null;
    program_id: string | null;
    tool: string;
    ok: number;
    note: string | null;
  }>();

  const served = await env.DB.prepare("SELECT COUNT(*) AS c FROM served_numbers").first<{ c: number }>();

  const signin = await env.DB.prepare(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed" +
      " FROM signin_attempts WHERE ts >= ?",
  )
    .bind(day)
    .first<{ total: number; failed: number }>();

  const tables: Record<string, number> = {};
  for (const table of TABLES) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS c FROM ${table}`).first<{ c: number }>();
    tables[table] = row?.c ?? 0;
  }

  return {
    generated_at: new Date().toISOString(),
    programs: {
      total: programs.length,
      shared: programs.filter((p) => p.members > 1).length,
      list: programs,
    },
    coaches: {
      total: counts?.total ?? 0,
      active: counts?.active ?? 0,
      deleted: counts?.deleted ?? 0,
      list: coaches,
    },
    invites: {
      unused: invite?.unused ?? 0,
      used: invite?.used ?? 0,
      unused_list: unusedInvites ?? [],
    },
    review_queue: {
      pending: queue?.pending ?? 0,
      total: queue?.total ?? 0,
      recent: (drafts ?? []).map((d) => ({
        id: d.id,
        program_id: d.program_id,
        coach: d.coach ?? "unknown",
        kind: d.kind,
        created_at: d.created_at,
        preview: d.preview ?? "",
      })),
    },
    audit: {
      total: auditTotal?.c ?? 0,
      last_24h: last24,
      last_7d: last7,
      recent: (auditRows ?? []).map((r) => ({
        ts: r.ts,
        coach_id: r.coach_id,
        program_id: r.program_id,
        tool: r.tool,
        ok: r.ok === 1,
        note: r.note,
      })),
    },
    served_numbers: { rows: served?.c ?? 0, window_hours: SERVED_WINDOW_HOURS },
    signin_attempts: {
      last_24h: signin?.total ?? 0,
      failed_24h: signin?.failed ?? 0,
      window_minutes: SIGNIN_WINDOW_MINUTES,
      // Said in the document rather than left for somebody to work out from a
      // zero. recordSignInAttempt sweeps rows older than the window on every
      // write, so this number is almost always the last few minutes and never
      // a real day.
      note:
        `Rows older than ${SIGNIN_WINDOW_MINUTES} minutes are swept on every write, ` +
        "so this counts the attempts still inside that window rather than a full day.",
    },
    tables,
  };
}
