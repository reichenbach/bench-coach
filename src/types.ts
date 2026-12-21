import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  OAUTH_SIGNING_KEY: string;
  ADMIN_TOKEN: string;
  PUBLIC_ORIGIN: string;
  /** The send_email binding. Optional because the tests run without one and a
   *  missing binding must degrade to "no mail sent", never to an exception. */
  EMAIL?: SendEmail;
}

/**
 * What the OAuth grant carries into every MCP request.
 *
 * Both ids, always. programId is whose files to read and write, and coachId is
 * which person is asking. Every audit row and every draft carries the second
 * one, which is the only reason a staff sharing one set of files can still tell
 * its members apart.
 *
 * A token minted before programs existed carries no programId. index.ts reads
 * the coach row on every MCP request anyway and fills it in from there, so an
 * old token keeps working and never falls through to an empty program.
 */
export interface CoachProps extends Record<string, unknown> {
  coachId: string;
  programId: string;
  email: string;
  programLabel: string;
}

/** A staff. It owns the roster, the schedule, the philosophy and the facts. */
export interface ProgramRow {
  id: string;
  label: string | null;
  level: string | null;
  sport: string | null;
  created_at: string;
}

/**
 * A coach, read with his program joined on. program_label, level and sport are
 * the program's own columns under the names they had when they lived here.
 */
export interface CoachRow {
  id: string;
  email: string;
  program_id: string;
  program_label: string | null;
  level: string | null;
  sport: string | null;
  created_at: string;
  deleted_at: string | null;
}

export interface RosterRow {
  player: string;
  positions: string | null;
  bats: string | null;
  throws: string | null;
  notes: string | null;
}

export interface ScheduleRow {
  date: string;
  opponent: string;
  /** Which game of that day against that opponent. Two of them is a
   *  doubleheader, which the first cut of the schema could not hold. */
  game_no?: number;
  site: string | null;
  travel: string | null;
  notes: string | null;
}

export interface FactRow {
  opponent: string;
  pitcher: string;
  fact_id: string;
  label: string;
  value: number | null;
  n: number | null;
  source: string | null;
  as_of: string | null;
  /**
   * 1 when this row is the staff's own charting, 0 when it is a computed fact.
   * Set by the query, off the id and the scope together, and read by the tools
   * so the two are never presented as one pile. See factsFor.
   */
  charted?: number;
}

/**
 * One row of the CSV a staff uploads at /setup/facts, after parsing.
 *
 * No fact_id and no source, and their absence is the feature. The server
 * assigns the id, which is why a charted fact is a c and a computed one is an
 * f, and the server writes the source, which is why a number a coach charted
 * from the stands can never be quoted back to him as public data analysis.
 */
export interface CoachFactRow {
  opponent: string;
  pitcher: string;
  label: string;
  value: number;
  n: number;
  as_of: string | null;
}

export interface SessionRow {
  id: string;
  coach_id: string;
  created_at: string;
  expires_at: string;
}

export interface ServedNumber {
  value: number;
  fact_id: string;
  label: string | null;
}

/** One row of the JSON POST /admin/opponent_facts accepts. */
export interface AdminFact {
  opponent: string;
  pitcher: string;
  fact_id: string;
  label: string;
  value: number | null;
  n: number | null;
  source?: string | null;
  as_of?: string | null;
  coach_email?: string | null;
}

/** What travels, signed, across the sign-in and consent pages. */
export interface AuthState {
  req: import("@cloudflare/workers-oauth-provider").AuthRequest;
  client: string;
  coachId?: string;
}
