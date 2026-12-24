/**
 * Reading what a coach actually uploads.
 *
 * Nobody exports a clean CSV. The real files come out of a spreadsheet with a
 * byte order mark on the front, carriage returns on the end, a header row that
 * says "Player Name" or "NAME" instead of "player", quoted commas inside a
 * notes cell, and a blank line at the bottom. All of that is handled here so
 * the rest of the worker sees clean rows or a plain sentence about what was
 * wrong.
 */

import type { CoachFactRow, RosterRow, ScheduleRow } from "./types";

/**
 * Which character separates the fields. A coach in a country that uses a comma
 * for a decimal point gets semicolons out of his spreadsheet, and a coach who
 * pasted out of a table gets tabs. Sniffed off the first line only, and only
 * outside quotes, because a notes cell full of commas is the normal case.
 */
export function sniffDelimiter(text: string): string {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  let quoted = false;
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (const c of firstLine) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c in counts) counts[c]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ",";
}

/** RFC 4180 enough: quoted fields, doubled quotes inside them, CRLF, LF or CR. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const sep = delimiter ?? sniffDelimiter(text);
  // The byte order mark, and an old Mac export that ends its lines with a bare
  // carriage return and no newline after it.
  const clean = text.replace(/^﻿/, "").replace(/\r(?!\n)/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      quoted = true;
    } else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (c !== "\r") {
      field += c;
    }
  }
  row.push(field);
  rows.push(row);

  return rows
    .map((r) => r.map((f) => f.trim()))
    .filter((r) => r.some((f) => f.length > 0));
}

/** A coach's header, reduced to something matchable. "Player Name" -> "playername" */
function normalizeHeader(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Map the headers a coach's file actually has onto the ones we want. The
 * aliases are the spellings that turned up when we wrote out, by hand, what a
 * spreadsheet export of a roster or a schedule looks like.
 */
function pickColumns(
  header: string[],
  aliases: Record<string, string[]>,
): Record<string, number> {
  const seen = header.map(normalizeHeader);
  const out: Record<string, number> = {};
  for (const [field, names] of Object.entries(aliases)) {
    for (const name of names) {
      const at = seen.indexOf(normalizeHeader(name));
      if (at !== -1) {
        out[field] = at;
        break;
      }
    }
  }
  return out;
}

const ROSTER_ALIASES: Record<string, string[]> = {
  player: ["player", "player name", "name", "athlete", "full name", "playername"],
  first: ["first", "first name", "firstname", "fname"],
  last: ["last", "last name", "lastname", "lname", "surname", "playerlast"],
  // One column holding both hands, which is how most roster pages print it.
  bats_throws: ["b/t", "bt", "b t", "bats/throws", "batsthrows", "b-t", "hits/throws"],
  positions: [
    "positions",
    "positions played",
    "position",
    "pos",
    "primary position",
    "positionsplayed",
  ],
  bats: ["bats", "b", "bat", "hits"],
  throws: ["throws", "t", "throw"],
  notes: ["notes", "note", "comment", "comments"],
};

const SCHEDULE_ALIASES: Record<string, string[]> = {
  date: ["date", "game date", "gamedate", "day", "when"],
  opponent: ["opponent", "opp", "vs", "versus", "team", "against"],
  site: ["site", "home away", "homeaway", "location", "where", "h a"],
  travel: ["travel", "bus", "trip"],
  notes: ["notes", "note", "comment", "comments", "time"],
};

export interface ParseResult<T> {
  rows: T[];
  problem: string | null;
  skipped: number;
}

/** A roster longer than this is a camp list or a recruiting database. B7. */
export const MAX_ROSTER_ROWS = 120;
/** A schedule longer than this is not one season. */
export const MAX_SCHEDULE_ROWS = 200;

/**
 * The column names a pitch tracking export has and a roster never does.
 *
 * Issue B6, and it is a hard rule rather than a preference. Those exports carry
 * agreements between a program and other people, and this server stays out of
 * the middle of that entirely. The file is refused before a single row is
 * written and the bytes go no further than this function.
 */
const TRACKING_COLUMNS = [
  "pitchtype",
  "taggedpitchtype",
  "autopitchtype",
  "relspeed",
  "spinrate",
  "spinaxis",
  "inducedvertbreak",
  "horzbreak",
  "ivb",
  "platelocheight",
  "platelocside",
  "platex",
  "platez",
  "exitspeed",
  "exitvelo",
  "launchangle",
  "vertapprangle",
  "extension",
  "relheight",
  "relside",
  "pitchcall",
  "playresult",
  "korbb",
  "pitchuid",
  "sessionuid",
];

/** The header names that only ever belong to a schedule. B5. */
const SCHEDULE_ONLY = ["opponent", "opp", "gamedate", "firstpitch", "homeaway"];
/** The header names that only ever belong to a roster. B5. */
const ROSTER_ONLY = ["player", "playername", "athlete", "positionsplayed", "bt", "jersey"];

function looksLikeTracking(header: string[]): string[] {
  const seen = header.map(normalizeHeader);
  return TRACKING_COLUMNS.filter((c) => seen.includes(c));
}

const TRACKING_REFUSED =
  "That file is a pitch tracking export. Bench Coach deliberately does not take those, so nothing from " +
  "it was read and nothing was stored.";

const TRACKING_REFUSAL =
  `${TRACKING_REFUSED} What this box wants is a roster: one row per player, with a player column and a ` +
  "positions column, and nothing else required.";

/**
 * The same refusal in the facts box. One detection, three doors: a staff that
 * charts an opponent by hand is welcome here, and a file the tracking system
 * wrote is not, on exactly the same grounds as the other two boxes.
 */
const TRACKING_REFUSAL_FACTS =
  `${TRACKING_REFUSED} It is not a scouting sheet either. What this box wants is what your staff wrote ` +
  "down: one row per number, with the opponent, the pitcher, what the number is, the number itself, and " +
  "how many times you saw it.";

/**
 * Find the header row. A coach's export often has the team name across the top
 * and the real column names three rows down, and B7 says to look rather than to
 * assume line one. The first row in the first five that carries a column this
 * parser recognizes wins.
 */
function findHeaderRow(
  table: string[][],
  aliases: Record<string, string[]>,
  enough: (cols: Record<string, number>) => boolean,
): number {
  for (let i = 0; i < Math.min(5, table.length); i++) {
    if (enough(pickColumns(table[i], aliases))) return i;
  }
  return 0;
}

function cell(row: string[], at: number | undefined): string | null {
  if (at === undefined) return null;
  const value = (row[at] ?? "").trim();
  return value === "" ? null : value;
}

export function parseRoster(text: string): ParseResult<RosterRow> {
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], problem: "Nothing readable came through in that file.", skipped: 0 };
  }

  const hasName = (cols: Record<string, number>) =>
    cols.player !== undefined || (cols.first !== undefined && cols.last !== undefined);
  const headerAt = findHeaderRow(table, ROSTER_ALIASES, hasName);
  const header = table[headerAt];

  // Refused before anything is read, and before anything is written. B6.
  const tracking = looksLikeTracking(header);
  if (tracking.length >= 2) {
    return {
      rows: [],
      problem: `${TRACKING_REFUSAL} The columns that gave it away: ${tracking.slice(0, 4).join(", ")}.`,
      skipped: 0,
    };
  }

  const cols = pickColumns(header, ROSTER_ALIASES);
  if (!hasName(cols)) {
    // B5: the schedule went in the roster box. Say that rather than complaining
    // about a missing column the coach never had.
    const seen = header.map(normalizeHeader);
    if (SCHEDULE_ONLY.some((c) => seen.includes(c))) {
      return {
        rows: [],
        problem:
          "That looks like the schedule, not the roster. It has a date and an opponent in it and no players. " +
          "Put it in the schedule box instead, and put the roster here.",
        skipped: 0,
      };
    }
    return {
      rows: [],
      problem:
        "No player column found. The header row needs a column called player, or name, or athlete, " +
        "or a first name column and a last name column together, plus one called positions. " +
        `The columns in this file are: ${header.filter(Boolean).join(", ") || "none the server could read"}.`,
      skipped: 0,
    };
  }

  const body = table.slice(headerAt + 1);
  if (body.length === 0) {
    return {
      rows: [],
      problem:
        "That file has a header row and no players under it. If you exported it from a spreadsheet, " +
        "check that the players are on the rows below the column names.",
      skipped: 0,
    };
  }

  const rows: RosterRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of body) {
    const player = playerName(line, cols);
    if (!player) {
      skipped++;
      continue;
    }
    const key = player.toLowerCase();
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    const [bats, throws] = handsOf(line, cols);
    rows.push({
      player,
      positions: normalizePositions(cell(line, cols.positions)),
      bats,
      throws,
      notes: cell(line, cols.notes),
    });
    if (rows.length > MAX_ROSTER_ROWS) {
      return {
        rows: [],
        problem:
          `That file has more than ${MAX_ROSTER_ROWS} players in it, which is a camp list or a recruiting ` +
          "database rather than a roster. Cut it down to the players on this team and upload it again.",
        skipped: 0,
      };
    }
  }

  return { rows, problem: null, skipped };
}

/** "Player", or "First" and "Last" joined, whichever the file has. */
function playerName(line: string[], cols: Record<string, number>): string | null {
  const whole = cell(line, cols.player);
  if (whole) return whole;
  const first = cell(line, cols.first);
  const last = cell(line, cols.last);
  if (first && last) return `${first} ${last}`;
  return first ?? last ?? null;
}

/** Two columns, or one "B/T" column split on the slash. B1. */
function handsOf(line: string[], cols: Record<string, number>): [string | null, string | null] {
  const combined = cell(line, cols.bats_throws);
  if (combined) {
    const parts = combined.split(/[\/\-|]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) return [normalizeHand(parts[0]), normalizeHand(parts[1])];
    // "RR" or "SL", written without a separator.
    const bare = combined.replace(/[^A-Za-z]/g, "").toUpperCase();
    if (bare.length === 2 && "LRS".includes(bare[0]) && "LR".includes(bare[1])) {
      return [bare[0], bare[1]];
    }
    return [normalizeHand(combined), null];
  }
  return [normalizeHand(cell(line, cols.bats)), normalizeHand(cell(line, cols.throws))];
}

/** "SS, 2B / 3b" all come back as "SS/2B/3B", so who_can_cover can match. */
export function normalizePositions(raw: string | null): string | null {
  if (!raw) return null;
  const parts = raw
    .split(/[\/,;|]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
  return parts.length ? parts.join("/") : null;
}

function normalizeHand(raw: string | null): string | null {
  if (!raw) return null;
  const first = raw.trim().toUpperCase()[0];
  return "LRS".includes(first) ? first : raw.trim().toUpperCase();
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Dates come in every shape a spreadsheet can produce. Everything is stored
 * ISO, so sorting a schedule is sorting a string and never a guess.
 *
 * A bare two-part date like 3/14 takes the year from `defaultYear`, because a
 * schedule without a year is still a schedule a coach typed in good faith.
 * Ambiguity between day and month is resolved American style, since that is
 * what the spreadsheets these coaches use produce.
 */
export function toIsoDate(raw: string | null, defaultYear?: number): string | null {
  if (!raw) return null;
  const value = raw
    .trim()
    .replace(/^[A-Za-z]{3,9},\s*/, "") // a leading "Fri, "
    // A trailing clock time, which a spreadsheet adds when the cell was a
    // datetime. The time itself is not data here; a schedule is dates. E5.
    .replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(Z|[AaPp]\.?[Mm]\.?)?$/, "")
    .trim();
  const year = defaultYear ?? new Date().getUTCFullYear();

  let m = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);

  m = value.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/);
  if (m) {
    let y = m[3] ? +m[3] : year;
    if (y < 100) y += 2000;
    return iso(y, +m[1], +m[2]);
  }

  // "Mar 14", "March 14, 2027", and the shape a spreadsheet writes when the
  // cell is formatted d-mmm: "Mar-14".
  m = value.match(/^([A-Za-z]{3,9})\.?[\s-]+(\d{1,2})(?:[,\s-]+\s*(\d{2,4}))?$/);
  if (m) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (month) return iso(fourDigit(m[3], year), month, +m[2]);
  }

  // "14 March", "14-Mar", "14-Mar-27". Both of those last two come straight out
  // of a spreadsheet whose date column was never formatted as text.
  m = value.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?(?:[\s-]+(\d{2,4}))?$/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (month) return iso(fourDigit(m[3], year), month, +m[1]);
  }

  return null;
}

function fourDigit(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const y = +raw;
  return y < 100 ? y + 2000 : y;
}

/**
 * A spreadsheet that was never told the column is text writes the date as its
 * own serial number, and 45730 is not a date anybody can check. Recognized so
 * it can be refused by name rather than skipped in silence. Issue B3.
 */
export function looksLikeExcelSerial(raw: string | null): boolean {
  if (!raw) return false;
  return /^\d{5}(\.\d+)?$/.test(raw.trim());
}

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function parseSchedule(text: string, defaultYear?: number): ParseResult<ScheduleRow> {
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], problem: "Nothing readable came through in that file.", skipped: 0 };
  }

  const enough = (cols: Record<string, number>) =>
    cols.date !== undefined && cols.opponent !== undefined;
  const headerAt = findHeaderRow(table, SCHEDULE_ALIASES, enough);
  const header = table[headerAt];

  const tracking = looksLikeTracking(header);
  if (tracking.length >= 2) {
    return {
      rows: [],
      problem:
        `${TRACKING_REFUSED} It is not a schedule either. What this box wants is one row per game, with a ` +
        `date and an opponent. The columns that gave it away: ${tracking.slice(0, 4).join(", ")}.`,
      skipped: 0,
    };
  }

  const cols = pickColumns(header, SCHEDULE_ALIASES);
  if (!enough(cols)) {
    const seen = header.map(normalizeHeader);
    if (ROSTER_ONLY.some((c) => seen.includes(c))) {
      return {
        rows: [],
        problem:
          "That looks like the roster, not the schedule. It has players in it and no dates. " +
          "Put it in the roster box instead, and put the schedule here.",
        skipped: 0,
      };
    }
    return {
      rows: [],
      problem:
        "No date column or no opponent column found. The header row needs one called date, or game date, " +
        "and one called opponent, opp or vs. Site, travel and notes are optional. " +
        `The columns in this file are: ${header.filter(Boolean).join(", ") || "none the server could read"}.`,
      skipped: 0,
    };
  }

  const body = table.slice(headerAt + 1);
  if (body.length === 0) {
    return {
      rows: [],
      problem: "That file has a header row and no games under it. Add the games and try again.",
      skipped: 0,
    };
  }

  const rows: ScheduleRow[] = [];
  // How many games are already down for this date against this opponent. Two of
  // them is a doubleheader, which is a real thing a schedule holds, so the
  // second one gets game_no 2 rather than being thrown away as a duplicate.
  const perDay = new Map<string, number>();
  const identical = new Set<string>();
  let skipped = 0;
  let serials = 0;

  for (const line of body) {
    const rawDate = cell(line, cols.date);
    if (looksLikeExcelSerial(rawDate)) {
      serials++;
      skipped++;
      continue;
    }
    const date = toIsoDate(rawDate, defaultYear);
    const opponent = cell(line, cols.opponent);
    if (!date || !opponent) {
      skipped++;
      continue;
    }
    const site = normalizeSite(cell(line, cols.site));
    const travel = cell(line, cols.travel);
    const notes = cell(line, cols.notes);

    // The same line pasted twice is a duplicate. The same date and opponent
    // with anything different about it is the second game of a doubleheader.
    const whole = [date, opponent.toLowerCase(), site, travel, notes].join("|");
    if (identical.has(whole)) {
      skipped++;
      continue;
    }
    identical.add(whole);

    const key = `${date}|${opponent.toLowerCase()}`;
    const gameNo = (perDay.get(key) ?? 0) + 1;
    perDay.set(key, gameNo);

    rows.push({ date, opponent, game_no: gameNo, site, travel, notes });
    if (rows.length > MAX_SCHEDULE_ROWS) {
      return {
        rows: [],
        problem:
          `That file has more than ${MAX_SCHEDULE_ROWS} games in it, which is more than one season. ` +
          "Cut it down to this season and upload it again.",
        skipped: 0,
      };
    }
  }

  if (rows.length === 0 && serials > 0) {
    return {
      rows: [],
      problem:
        `Every date in that file came through as a five digit number, which is how a spreadsheet stores a ` +
        "date when the column was never formatted as text. Format the date column as text in the shape " +
        "2027-03-14 and save it again. Nothing was stored.",
      skipped: 0,
    };
  }

  rows.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : (a.game_no ?? 1) - (b.game_no ?? 1),
  );
  return { rows, problem: null, skipped };
}

function normalizeSite(raw: string | null): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "h" || v.startsWith("home")) return "home";
  if (v === "a" || v.startsWith("away") || v === "@") return "away";
  if (v === "n" || v.startsWith("neutral")) return "neutral";
  return raw.trim();
}

/* ------------------------------------------------------------------ *
 * The facts a staff charted itself
 *
 * A high school staff that charts an opponent from the stands has numbers
 * nobody else has, and until now the only way a number reached this server was
 * a push the operator ran by hand. This reads that file.
 *
 * Two columns are missing from it on purpose. There is no fact_id column,
 * because the server assigns the id, and no source column, because the server
 * writes the source. A coach's own charting is labelled as his own charting
 * wherever it is quoted, and a CSV cannot talk its way out of that.
 * ------------------------------------------------------------------ */

const FACT_ALIASES: Record<string, string[]> = {
  opponent: ["opponent", "opp", "vs", "versus", "against", "team", "school"],
  pitcher: ["pitcher", "pitcher id", "pitcherid", "pitcher name", "pitchername", "arm", "who"],
  label: ["label", "fact", "stat", "metric", "measure", "what", "description", "item"],
  value: ["value", "number", "val", "amount", "figure", "result"],
  n: ["n", "sample", "sample size", "samplesize", "observations", "obs", "seen", "pitches", "count"],
  as_of: ["as of", "asof", "as_of", "through", "date", "charted", "updated", "asofdate"],
};

/**
 * One upload. A staff charting one start writes twenty or thirty lines; a file
 * ten times that size is a season of everything, and the ceiling below is the
 * one that protects the free tier rather than this one.
 */
export const MAX_FACT_ROWS = 300;

/** How many charted facts one program may hold in total, across every opponent. */
export const MAX_PROGRAM_FACTS = 1000;

/** How many row problems to print before the list stops being useful. */
const MAX_REPORTED_PROBLEMS = 5;

/**
 * A number a coach typed. Thousands separators are read, because a spreadsheet
 * writes them. A percent sign is not, because the unit belongs in the label,
 * where it is quoted along with the number, rather than in a cell that gets
 * thrown away on the way into the database.
 */
export function toFactNumber(raw: string | null): number | null {
  if (!raw) return null;
  const value = raw.trim().replace(/,(?=\d{3}\b)/g, "");
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rowWord(at: number): string {
  return `Row ${at}`;
}

export function parseFacts(text: string, defaultYear?: number): ParseResult<CoachFactRow> {
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], problem: "Nothing readable came through in that file.", skipped: 0 };
  }

  const enough = (cols: Record<string, number>) =>
    ["opponent", "pitcher", "label", "value", "n"].every((c) => cols[c] !== undefined);
  const headerAt = findHeaderRow(table, FACT_ALIASES, enough);
  const header = table[headerAt];

  const tracking = looksLikeTracking(header);
  if (tracking.length >= 2) {
    return {
      rows: [],
      problem: `${TRACKING_REFUSAL_FACTS} The columns that gave it away: ${tracking.slice(0, 4).join(", ")}.`,
      skipped: 0,
    };
  }

  const cols = pickColumns(header, FACT_ALIASES);
  if (!enough(cols)) {
    const seen = header.map(normalizeHeader);
    if (ROSTER_ONLY.some((c) => seen.includes(c)) && cols.value === undefined) {
      return {
        rows: [],
        problem:
          "That looks like the roster, not a scouting sheet. Put it in the roster box instead. " +
          "This box takes one row per number your staff charted on another team.",
        skipped: 0,
      };
    }
    const missing = ["opponent", "pitcher", "label", "value", "n"].filter(
      (c) => cols[c] === undefined,
    );
    return {
      rows: [],
      problem:
        `That file is missing ${missing.length === 1 ? "a column" : "these columns"}: ${missing.join(", ")}. ` +
        "Every row needs all five: opponent, pitcher, label, value and n. " +
        "The n is how many times you saw it, and it is required, because a number in this server never " +
        "goes to a coach without the sample it rests on. For something about the whole team rather than " +
        "one arm, put Team in the pitcher column. " +
        `The columns in this file are: ${header.filter(Boolean).join(", ") || "none the server could read"}.`,
      skipped: 0,
    };
  }

  const body = table.slice(headerAt + 1);
  if (body.length === 0) {
    return {
      rows: [],
      problem: "That file has a header row and nothing under it. Add the rows you charted and try again.",
      skipped: 0,
    };
  }

  if (body.length > MAX_FACT_ROWS) {
    return {
      rows: [],
      problem:
        `That file has ${body.length} rows in it and one upload holds ${MAX_FACT_ROWS}. ` +
        "Split it by opponent and upload one team at a time. Nothing was stored.",
      skipped: 0,
    };
  }

  /*
   * A bad row stops the whole file rather than being skipped and counted, which
   * is the opposite of what the roster does, and deliberately so. A missing
   * player on a roster row is one player the coach can see is absent from the
   * preview. A missing n on a fact row is a number that would go to him with
   * nothing under it, and there is no version of this server that stores one of
   * those. So it is all or nothing, with the row number said out loud.
   */
  const problems: string[] = [];
  const rows: CoachFactRow[] = [];
  const seenKeys = new Set<string>();

  body.forEach((line, i) => {
    const at = headerAt + i + 2; // 1 based, counting the header row
    const opponent = cell(line, cols.opponent);
    const pitcher = cell(line, cols.pitcher);
    const label = cell(line, cols.label);
    const rawValue = cell(line, cols.value);
    const rawN = cell(line, cols.n);

    const blank = [
      opponent ? null : "an opponent",
      pitcher ? null : "a pitcher, or the word Team",
      label ? null : "a label saying what the number is",
    ].filter(Boolean) as string[];
    if (blank.length) {
      problems.push(`${rowWord(at)} has no ${blank.join(", and no ")}.`);
      return;
    }

    if (rawValue === null) {
      problems.push(
        `${rowWord(at)}, ${label}, has no value in it. Every row needs the number you charted.`,
      );
      return;
    }
    const value = toFactNumber(rawValue);
    if (value === null) {
      problems.push(
        `${rowWord(at)}, ${label}, has "${rawValue}" in the value column, which is not a number. ` +
          "Write it as a plain number and put the unit in the label, so 61 with a label that says percent " +
          "rather than 61% in the cell.",
      );
      return;
    }

    if (rawN === null) {
      problems.push(
        `${rowWord(at)}, ${label}, has no n. The n is how many times you saw it, and it is required on ` +
          "every row, because that is what tells a coach whether he is looking at one inning or a season.",
      );
      return;
    }
    const n = toFactNumber(rawN);
    if (n === null || n < 1 || !Number.isInteger(n)) {
      problems.push(
        `${rowWord(at)}, ${label}, has "${rawN}" in the n column. The n is a whole count of what you saw, ` +
          "so 42 rather than a percentage, a range or a word.",
      );
      return;
    }

    const key = `${opponent!.toLowerCase()}|${pitcher!.toLowerCase()}|${label!.toLowerCase()}`;
    if (seenKeys.has(key)) {
      problems.push(
        `${rowWord(at)} repeats ${label} for ${pitcher} of ${opponent}, which is already in this file ` +
          "with its own number. Two numbers for one label is a disagreement with itself. Keep one.",
      );
      return;
    }
    seenKeys.add(key);

    rows.push({
      opponent: opponent!,
      pitcher: pitcher!,
      label: label!,
      value,
      n,
      as_of: toIsoDate(cell(line, cols.as_of), defaultYear),
    });
  });

  if (problems.length) {
    const shown = problems.slice(0, MAX_REPORTED_PROBLEMS);
    const more =
      problems.length > shown.length
        ? ` There ${problems.length - shown.length === 1 ? "is" : "are"} ${problems.length - shown.length} more like that.`
        : "";
    return {
      rows: [],
      problem: `Nothing was stored. ${shown.join(" ")}${more}`,
      skipped: 0,
    };
  }

  if (rows.length === 0) {
    return {
      rows: [],
      problem: "That file had a header and no rows the server could read. Nothing was stored.",
      skipped: 0,
    };
  }

  return { rows, problem: null, skipped: 0 };
}
