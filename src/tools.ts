/**
 * Bench Coach's tools, resources and prompts.
 *
 * The rules these follow, which are the rules from yds_graph:
 *
 * 1. Every number a tool returns carries a fact id and an n. A tool that has
 *    no number for a question says so in a plain sentence and stops.
 * 2. No tool invents anything. Each one is a query with a fixed shape.
 * 3. draft_message returns text and writes it to the review queue. There is no
 *    send path anywhere in this program.
 * 4. Health and eligibility wording is answered and not stored. See retention.ts.
 * 5. The tool descriptions tell the model to cite fact ids and to run
 *    check_numbers before it states a number. check_numbers is the code that
 *    proves it, because the check on a model is code and not instructions.
 *
 * One deliberate difference from yds_graph: query_roster there takes a raw
 * SELECT, which is fine on a single coach's SQLite file on a laptop. Here one
 * database holds every coach, so a free-text SELECT is a way to read somebody
 * else's roster. This version takes named filters instead and builds the SQL
 * itself, with the coach id bound on every query.
 */

import {
  coachesOnProgram,
  deleteCoachData,
  factsFor,
  getPhilosophy,
  getRoster,
  getSchedule,
  opponentsWithFacts,
  pitchersFor,
  queueDraft,
  recordServed,
  servedNumbers,
  SERVED_WINDOW_HOURS,
} from "./db";
import { knownName, matches, namesIn, numbersIn } from "./numbers";
import { NOT_STORED_NOTE, retentionFlagged } from "./retention";
import type { CoachProps, Env, FactRow, RosterRow, ScheduleRow, ServedNumber } from "./types";

export interface ToolResult {
  text: string;
  /** Numbers this call put in front of the model, for check_numbers later. */
  served?: ServedNumber[];
  /** True when the retention rule fired, so the audit row says "not stored". */
  notStored?: boolean;
  isError?: boolean;
}

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (env: Env, props: CoachProps, args: Record<string, any>) => Promise<ToolResult>;
}

const CITE_RULE =
  "Every number in this result carries a fact id in square brackets and the sample size it came from. " +
  "When you repeat a number to the coach, repeat its fact id with it, and say the n in the same sentence when the n is small. " +
  "Do not compute a new number from these, and do not round one into a different number. " +
  "Before you send the coach any answer that contains a number, call check_numbers on your draft.";

const NO_DATA_RULE =
  "If this returns nothing, say plainly that nothing is on file for that, and say what the coach would have to upload. Do not estimate.";

/**
 * The most common wrong turn a model takes here, found by running a 3B model
 * through ten coach conversations against the deployed server: asked for a team
 * batting average, or for the best hitter against left handed pitching, it
 * reaches for query_roster, invents a filter such as position "H", gets an
 * empty result, and reports the empty result as though it answered. The roster
 * is a list of names and positions. There is not one performance statistic
 * about this coach's own players anywhere in this server, and until now no tool
 * description said so.
 */
const NO_OWN_STATS_RULE =
  "This server holds no performance statistics about this coach's own players. There is no batting average, on base percentage, ERA, velocity, exit velocity or any other measured number for anybody on this roster, and no tool can compute one. " +
  "If the coach asks how one of his own players performs, or who his best hitter is, tell him in one sentence that this is not on file here. Do not go looking for it with a filter, and never report an empty filter result as if it were the answer to the question he asked.";

function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

const str = (description: string) => ({ type: "string", description });

/* ------------------------------------------------------------------ *
 * Formatting helpers
 * ------------------------------------------------------------------ */

function factLine(f: FactRow): string {
  const value = f.value === null ? "not on file" : String(f.value);
  const n = f.n === null ? "n unknown" : `n=${f.n}`;
  return `[${f.fact_id}] ${f.label}: ${value} (${n})`;
}

/**
 * Two kinds of number live in opponent_facts and a coach has to be able to tell
 * them apart on sight.
 *
 * A charted fact is one his own staff wrote down and uploaded at /setup/facts.
 * Its id is a c and its source says so. A computed fact came from public play
 * by play. Its id is an f. They are printed as two named groups, his own first,
 * because it is his charting and he trusts it differently, and because a staff
 * that went to the trouble of charting a start should see that work named.
 *
 * What this deliberately does not do is choose. When the same label turns up in
 * both groups with two different numbers, both are printed and the disagreement
 * is said out loud. Silently preferring either one would be the server quietly
 * deciding whose eyes were right, which is not a thing it knows.
 */
const CHARTED_HEADING = "Your staff's own charting";
const COMPUTED_HEADING = "Computed facts, not charted by your staff";

const TWO_KINDS_RULE =
  "This result holds two kinds of number and they are not interchangeable. The ones under " +
  `"${CHARTED_HEADING}" have ids beginning with c and were written down by this coach's own staff. The ones under ` +
  `"${COMPUTED_HEADING}" have ids beginning with f and were computed from public play by play. ` +
  "Say which kind a number is whenever you quote it. Never merge the two, never average across them, and never " +
  "describe a charted number as public data or as analysis. Where the same label appears in both groups with " +
  "different numbers, give the coach both, name each one, and let him decide. Do not pick one for him.";

function factsOf(facts: FactRow[], charted: boolean): FactRow[] {
  return facts.filter((f) => (f.charted === 1) === charted);
}

function groupBlock(rows: FactRow[], heading: string): string {
  const source = rows.find((r) => r.source)?.source ?? "public data";
  const asOf = rows.find((r) => r.as_of)?.as_of ?? "date not recorded";
  return `${heading} | source ${source} | as of ${asOf}\n${rows.map(factLine).join("\n")}`;
}

/** Labels that appear in both groups with two different numbers. */
function disagreements(
  charted: FactRow[],
  computed: FactRow[],
): Array<{ label: string; mine: FactRow; theirs: FactRow }> {
  const out: Array<{ label: string; mine: FactRow; theirs: FactRow }> = [];
  for (const mine of charted) {
    if (mine.value === null) continue;
    const theirs = computed.find(
      (c) =>
        c.value !== null &&
        c.label.trim().toLowerCase() === mine.label.trim().toLowerCase() &&
        Math.abs(c.value - mine.value!) > 1e-9,
    );
    if (theirs) out.push({ label: mine.label, mine, theirs });
  }
  return out;
}

function disagreementBlock(
  pitcher: string,
  opponent: string,
  rows: Array<{ label: string; mine: FactRow; theirs: FactRow }>,
): string {
  const lines = rows.map(
    (d) =>
      `- ${d.label}: your staff charted ${d.mine.value} [${d.mine.fact_id}] (n=${d.mine.n ?? "unknown"}), ` +
      `the computed facts say ${d.theirs.value} [${d.theirs.fact_id}] (n=${d.theirs.n ?? "unknown"}).`,
  );
  return [
    `These two groups disagree on ${rows.length === 1 ? "one label" : `${rows.length} labels`} for ${pitcher} of ${opponent}. ` +
      "Both numbers are on file and this server does not choose between them.",
    ...lines,
    "Give the coach both, say which is his staff's charting and which is computed, and let him decide. Do not average them and do not drop either one.",
  ].join("\n");
}

/**
 * One pitcher's facts, printed. A pitcher with nothing but computed facts reads
 * exactly as it always did, because nothing about that answer changed.
 */
function pitcherBlock(opponent: string, pitcher: string, rows: FactRow[]): string {
  const charted = factsOf(rows, true);
  const computed = factsOf(rows, false);
  if (charted.length === 0) {
    const source = computed.find((r) => r.source)?.source ?? "public data";
    const asOf = computed.find((r) => r.as_of)?.as_of ?? "date not recorded";
    return (
      `Facts for ${pitcher} of ${opponent} | source ${source} | as of ${asOf}\n` +
      computed.map(factLine).join("\n")
    );
  }
  const parts = [`Facts for ${pitcher} of ${opponent}`, "", groupBlock(charted, CHARTED_HEADING)];
  if (computed.length) parts.push("", groupBlock(computed, COMPUTED_HEADING));
  const clash = disagreements(charted, computed);
  if (clash.length) parts.push("", disagreementBlock(pitcher, opponent, clash));
  return parts.join("\n");
}

function servedFrom(facts: FactRow[]): ServedNumber[] {
  const out: ServedNumber[] = [];
  for (const f of facts) {
    if (f.value !== null) out.push({ value: f.value, fact_id: f.fact_id, label: f.label });
    if (f.n !== null) out.push({ value: f.n, fact_id: f.fact_id, label: `${f.label} sample size` });
  }
  return out;
}

/**
 * The position codes a filter may use. Anything else is a model reaching for
 * this tool to answer a question it cannot answer, and it gets told so rather
 * than handed an empty list.
 */
export const POSITION_CODES = new Set([
  "P",
  "C",
  "1B",
  "2B",
  "3B",
  "SS",
  "LF",
  "CF",
  "RF",
  "OF",
  "IF",
  "DH",
  "UT",
]);

/** "St. Mary's" and "st marys" are the same school on two different files. */
function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function looselyEqual(a: string, b: string): boolean {
  return normalizeName(a) === normalizeName(b);
}

function positionsOf(row: RosterRow): string[] {
  return (row.positions ?? "")
    .split("/")
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
}

function rosterTable(rows: RosterRow[]): string {
  return rows
    .map((r) => {
      const bits = [r.player];
      if (r.positions) bits.push(r.positions);
      if (r.bats || r.throws) bits.push(`bats ${r.bats ?? "?"}, throws ${r.throws ?? "?"}`);
      if (r.notes) bits.push(r.notes);
      return `- ${bits.join(" | ")}`;
    })
    .join("\n");
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * "2027-03-14 (Sunday)". Issue E5: a date this server shifted by a time zone
 * would be invisible to a coach reading a bare ISO string, and obvious to him
 * the moment the weekday is wrong. Nothing here converts a date to a moment in
 * time; this reads the weekday straight off the three numbers.
 */
export function withWeekday(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return `${iso} (${WEEKDAYS[day]})`;
}

/**
 * Says "game 2 of a doubleheader" and says nothing at all for a single game.
 * A coach who sees one line where he plays two is the failure this labels away.
 */
function gameLabel(g: ScheduleRow): string {
  return (g.game_no ?? 1) > 1 ? `, game ${g.game_no} of a doubleheader` : "";
}

/* ------------------------------------------------------------------ *
 * The tools
 * ------------------------------------------------------------------ */

export const TOOLS: ToolSpec[] = [
  {
    name: "get_profile",
    title: "What this program has on file",
    description:
      "What Bench Coach holds for this program: which account he is signed in as, who else on his staff reads and writes these same files, how many players, how many games, whether a philosophy doc is loaded, and which opponents have scouting facts. " +
      "Call this first in a new conversation so you know what you can and cannot answer. " +
      NO_OWN_STATS_RULE +
      " " +
      NO_DATA_RULE,
    inputSchema: obj({}),
    async run(env, props) {
      const [roster, schedule, philosophy, opponents, staff] = await Promise.all([
        getRoster(env, props.programId),
        getSchedule(env, props.programId),
        getPhilosophy(env, props.programId),
        opponentsWithFacts(env, props.programId),
        coachesOnProgram(env, props.programId),
      ]);
      const served: ServedNumber[] = [
        { value: roster.length, fact_id: "p1", label: "players on the roster" },
        { value: schedule.length, fact_id: "p2", label: "games on the schedule" },
      ];
      const upcoming = schedule.filter((g) => g.date >= today());
      served.push({ value: upcoming.length, fact_id: "p3", label: "games still to play" });

      const empty = roster.length === 0 && schedule.length === 0 && !philosophy;
      const others = staff.filter((c) => c.id !== props.coachId).map((c) => c.email);
      const lines = [
        `Program on file: ${props.programLabel || "not named"}.`,
        // Naming the address is issue A5 in the coach issues doc, and it is the
        // whole fix for it: a coach who uploaded under his school address and
        // connected under his personal one reads this line and knows.
        `Signed in as ${props.email}.`,
        /*
         * Issue E3. These files belong to a staff now, not to an address, and a
         * coach whose roster somebody else can overwrite has to be able to see
         * who that somebody is without asking anybody. So the addresses are
         * said out loud, here, in the first tool a conversation calls.
         */
        others.length
          ? `This is a shared program. ${others.length === 1 ? "One other coach" : `${others.length} other coaches`} on this staff read and change the same roster, schedule, philosophy and drafts: ${others.join(", ")}. If the coach asks who else can see his files, those are the addresses. A change he did not make was made by one of them.`
          : "Nobody else is on this program. This coach is the only sign-in on these files.",
        empty
          ? `Nothing at all is on file for ${props.email}. Either nothing has been uploaded yet, or the coach uploaded under a different email address than the one this connector signed in as, and a different address is a different program with its own files. Say the address out loud to him before you say the files are empty.`
          : "",
        `[p1] Players on the roster: ${roster.length} (n=${roster.length}).`,
        `[p2] Games on the schedule: ${schedule.length} (n=${schedule.length}).`,
        `[p3] Games still to play from ${today()}: ${upcoming.length} (n=${schedule.length}).`,
        philosophy
          ? "Messaging philosophy: on file. draft_message uses it."
          : "Messaging philosophy: not on file. Drafts will be plain until the coach pastes one in setup.",
        opponents.length
          ? `Opponents with scouting facts on file: ${opponents.join(", ")}.`
          : "No opponent scouting facts are on file yet. Anything about an opponent pitcher has to say that.",
        // Season rollover, issue E4. A schedule whose last game is behind us is
        // last season's schedule, and the coach cannot see that from an answer
        // unless the answer says it.
        schedule.length && upcoming.length === 0
          ? `Every game on this schedule is in the past. The last one was ${schedule[schedule.length - 1].date}. This looks like last season's file. Say so before answering anything about a next opponent.`
          : "",
        "Not on file here, and no tool can produce it: any statistic about this coach's own players. No batting average, no ERA, no velocity, nothing measured. The roster is names and positions.",
      ];
      return { text: lines.filter(Boolean).join("\n"), served };
    },
  },

  {
    name: "get_roster",
    title: "The whole roster",
    description:
      "The full roster this coach uploaded: player, the positions he has taken reps at, bats, throws, and the coach's own note. " +
      "This is a record of reps, not a depth chart, and it is not an availability list. Never present it as a lineup. " +
      "The names this returns are the only players that exist. A name that is not in this list is not on this team, whatever the conversation said earlier. " +
      NO_OWN_STATS_RULE +
      " " +
      NO_DATA_RULE,
    inputSchema: obj({}),
    async run(env, props) {
      const rows = await getRoster(env, props.programId);
      if (rows.length === 0) {
        return {
          text: "No roster is on file. The coach uploads one at /setup/roster as a CSV with a player column and a positions column.",
        };
      }
      return {
        text:
          `[r1] Players on file: ${rows.length} (n=${rows.length}).\n` +
          "Positions are where a player has taken reps, not a depth chart.\n\n" +
          rosterTable(rows),
        served: [{ value: rows.length, fact_id: "r1", label: "players on file" }],
      };
    },
  },

  {
    name: "query_roster",
    title: "Find players on the roster",
    description:
      "Find players by position, by which side they bat or throw from, or by part of a name. " +
      "All filters are optional and they combine with and. position matches any position that player has taken reps at, so SS matches a player listed SS/2B/3B. " +
      "Use this rather than reading the whole roster when the coach asked about one group. " +
      "position takes a real fielding position code and nothing else. It is not a free text field, it is not a search box, and it will not accept a word like hitter, batting, best or average. " +
      NO_OWN_STATS_RULE +
      " " +
      NO_DATA_RULE,
    inputSchema: obj({
      position: str(
        "One fielding position code, from exactly this list: P, C, 1B, 2B, 3B, SS, LF, CF, RF, OF, IF, DH, UT. Matches any position the player has taken reps at. Anything that is not on that list is rejected.",
      ),
      bats: str("L, R or S. Which side the player hits from. Nothing else goes in this field."),
      throws: str("L or R. Which hand the player throws with."),
      name_contains: str("Part of a player name, case insensitive."),
    }),
    async run(env, props, args) {
      const rows = await getRoster(env, props.programId);
      const position = (args.position ?? "").trim().toUpperCase();
      const bats = (args.bats ?? "").trim().toUpperCase();
      const throws = (args.throws ?? "").trim().toUpperCase();
      const name = (args.name_contains ?? "").trim().toLowerCase();

      // A model that reaches for this tool to answer "who is our best hitter"
      // puts something like "H" or "Bats" in position, gets nothing back, and
      // reads nothing back as the answer. Refuse the bad filter instead, and
      // say what the tool cannot do, so the empty result never gets a chance to
      // look like an answer.
      if (position && !POSITION_CODES.has(position)) {
        return {
          text:
            `"${args.position}" is not a fielding position, so there is nothing to filter on. Positions are ${[...POSITION_CODES].join(", ")}. ` +
            "If the question was about how a player performs rather than where he plays, that is not on file here at all. This server holds names and positions, not statistics. Tell the coach that in one sentence.",
          isError: true,
        };
      }
      if (bats && !"LRS".includes(bats)) {
        return {
          text: `"${args.bats}" is not a side to hit from. bats takes L, R or S and nothing else.`,
          isError: true,
        };
      }
      if (throws && !"LR".includes(throws)) {
        return {
          text: `"${args.throws}" is not a hand to throw with. throws takes L or R and nothing else.`,
          isError: true,
        };
      }

      const hits = rows.filter((r) => {
        if (position && !positionsOf(r).includes(position)) return false;
        if (bats && (r.bats ?? "").toUpperCase() !== bats) return false;
        if (throws && (r.throws ?? "").toUpperCase() !== throws) return false;
        if (name && !r.player.toLowerCase().includes(name)) return false;
        return true;
      });

      const criteria =
        [
          position && `position ${position}`,
          bats && `bats ${bats}`,
          throws && `throws ${throws}`,
          name && `name containing "${args.name_contains}"`,
        ]
          .filter(Boolean)
          .join(", ") || "no filters";

      if (hits.length === 0) {
        return {
          text: `No player on file matches ${criteria}. The roster has ${rows.length} players on it. Say that nothing matched rather than naming somebody who is not on this list.`,
          served: [{ value: rows.length, fact_id: "q1", label: "players on file" }],
        };
      }
      return {
        text:
          `[q1] Players matching ${criteria}: ${hits.length} of ${rows.length} on the roster (n=${rows.length}).\n\n` +
          rosterTable(hits),
        served: [
          { value: hits.length, fact_id: "q1", label: `players matching ${criteria}` },
          { value: rows.length, fact_id: "q2", label: "players on file" },
        ],
      };
    },
  },

  {
    name: "get_schedule",
    title: "The schedule",
    description:
      "Games on file, in date order. Dates are stored as YYYY-MM-DD. Set upcoming_only to true for games from today forward, which is what a coach usually means. " +
      NO_DATA_RULE,
    inputSchema: obj({
      upcoming_only: {
        type: "boolean",
        description: "True for games from today forward. Default true.",
      },
      limit: { type: "integer", description: "How many games to return. Default 20." },
    }),
    async run(env, props, args) {
      const all = await getSchedule(env, props.programId);
      if (all.length === 0) {
        return {
          text: "No schedule is on file. The coach uploads one at /setup/schedule as a CSV with a date column and an opponent column.",
        };
      }
      const upcomingOnly = args.upcoming_only !== false;
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 200);
      const picked = (upcomingOnly ? all.filter((g) => g.date >= today()) : all).slice(0, limit);
      if (picked.length === 0) {
        return {
          text: `Nothing is left on the schedule from ${today()} forward. There are ${all.length} games on file, all of them behind us.`,
          served: [{ value: all.length, fact_id: "s1", label: "games on file" }],
        };
      }
      const lines = picked.map(
        (g) =>
          `- ${withWeekday(g.date)} vs ${g.opponent}${g.site ? ` (${g.site})` : ""}${gameLabel(g)}${g.travel ? `, travel: ${g.travel}` : ""}${g.notes ? `, ${g.notes}` : ""}`,
      );
      return {
        text:
          `[s1] Games on file: ${all.length} (n=${all.length}). Showing ${picked.length}.\n\n` +
          lines.join("\n"),
        served: [
          { value: all.length, fact_id: "s1", label: "games on file" },
          { value: picked.length, fact_id: "s2", label: "games shown" },
        ],
      };
    },
  },

  {
    name: "next_opponent",
    title: "The next opponent",
    description:
      "The next opponent on the schedule from today, every game in that series, and whether scouting facts exist for that opponent. " +
      "Use this only when the coach did not name a team. If he named one, this tool cannot answer him: call opponent_facts with the name he used instead. " +
      "Answering a question about a named team with whoever happens to be next on the schedule is the worst thing this tool can do, because the answer looks right. " +
      "When this comes back, the next call is opponent_facts for that opponent. This tool returns no scouting numbers of its own, only how many facts exist. " +
      NO_DATA_RULE,
    inputSchema: obj({}),
    async run(env, props) {
      const schedule = await getSchedule(env, props.programId);
      const upcoming = schedule.filter((g) => g.date >= today());
      if (upcoming.length === 0) {
        return {
          text:
            schedule.length === 0
              ? "No schedule is on file, so there is no next opponent to look up. The coach uploads one at /setup/schedule."
              : `Nothing is left on the schedule from ${today()} forward. There are ${schedule.length} games on file and all of them are behind us.`,
        };
      }
      const opponent = upcoming[0].opponent;
      const series = upcoming.filter(
        (g) => g.opponent.toLowerCase() === opponent.toLowerCase() && g.date <= addDays(upcoming[0].date, 4),
      );
      const pitchers = await pitchersFor(env, props.programId, opponent);
      const days = daysBetween(today(), upcoming[0].date);

      const lines = [
        // The warning goes in the result and not only in the description.
        // Found by the coach simulation, case 8: asked about a team by name,
        // the model called this tool and read whoever was next on the schedule
        // back to the coach as though it were the answer. A model reads a tool
        // result far more reliably than it reads a tool description, so the
        // sentence has to be in both places, and this is the place that works.
        "This answers one question and one only: who is next on the schedule. If the coach asked about a team by name, this result is not about that team and must not be used to answer him. Call opponent_facts with the name he used.",
        "",
        `Next opponent: ${opponent}.`,
        `[n1] First game: ${withWeekday(upcoming[0].date)}, ${days} days out (n=${series.length} games in this series).`,
        "",
        ...series.map(
          (g) =>
            `- ${withWeekday(g.date)} vs ${g.opponent}${g.site ? ` (${g.site})` : ""}${gameLabel(g)}${g.travel ? `, travel: ${g.travel}` : ""}`,
        ),
        "",
        pitchers.length
          ? `Pitchers with facts on file for ${opponent}: ${pitchers.map((p) => `${p.pitcher} (${p.facts} facts)`).join(", ")}. Call opponent_facts for the numbers.`
          : `No scouting facts are on file for ${opponent}. Say that plainly. Do not describe their pitching.`,
        "",
        // Said twice, top and bottom, for the same reason draft_message says
        // its own last word last: a small model carries the end of a tool
        // result into its answer and forgets the beginning.
        `Again, because it is the thing that goes wrong: this is who is next, and nothing else. It is not an answer about any team the coach named. The only numbers here are how many facts exist, not what they say; call opponent_facts for those.`,
      ];
      const served: ServedNumber[] = [
        { value: days, fact_id: "n1", label: "days until first game" },
        { value: series.length, fact_id: "n2", label: "games in this series" },
      ];
      for (const p of pitchers) {
        served.push({ value: p.facts, fact_id: "n3", label: `facts on file for ${p.pitcher}` });
      }
      return { text: lines.join("\n"), served };
    },
  },

  {
    name: "opponent_facts",
    title: "Scouting facts for an opponent",
    description:
      "Every fact on file for an opponent, or for one pitcher on that opponent. These are the only numbers you may state about an opponent. " +
      "They come in two kinds and the result says which is which on every line: facts this coach's staff charted itself and uploaded, whose ids begin with c, and facts computed from public play by play and box scores, whose ids begin with f. " +
      "Quote the kind along with the number. Where the same label appears in both kinds with different numbers, tell the coach that his charting and the computed number disagree, give him both with their ids and their sample sizes, and do not choose between them or average them. " +
      "This is the tool for any question about a team the coach named, whether or not that team is on his schedule. It says which it is. " +
      CITE_RULE +
      " " +
      NO_DATA_RULE,
    inputSchema: obj(
      {
        opponent: str("The opponent name as it appears on the schedule."),
        pitcher: str("Optional pitcher id, such as OPP-11. Leave it out for every pitcher."),
      },
      ["opponent"],
    ),
    async run(env, props, args) {
      const opponent = String(args.opponent ?? "").trim();
      if (!opponent) return { text: "Name the opponent to look up.", isError: true };
      const facts = await factsFor(env, props.programId, opponent, args.pitcher);
      if (facts.length === 0) {
        // Issues C2 and C3. A dead end is turned into an answer by saying two
        // things the coach can act on: whether this team is on his schedule at
        // all, and which names his schedule actually uses.
        const [known, schedule] = await Promise.all([
          opponentsWithFacts(env, props.programId),
          getSchedule(env, props.programId),
        ]);
        const scheduled = [...new Set(schedule.map((g) => g.opponent))];
        const onSchedule = scheduled.some((s) => looselyEqual(s, opponent));
        const near = scheduled.filter(
          (s) =>
            !looselyEqual(s, opponent) &&
            (normalizeName(s).includes(normalizeName(opponent)) ||
              normalizeName(opponent).includes(normalizeName(s))),
        );
        return {
          text:
            `No facts are on file for ${opponent}${args.pitcher ? `, pitcher ${args.pitcher}` : ""}.\n` +
            (onSchedule
              ? `${opponent} is on this coach's schedule, so the game is real and the scouting is simply not built yet.`
              : scheduled.length
                ? `${opponent} is not on this coach's schedule at all. The schedule on file has these opponents: ${scheduled.join(", ")}.` +
                  (near.length
                    ? ` The closest name on it is ${near.join(", ")}, so ask the coach whether that is the same team.`
                    : "")
                : "There is no schedule on file, so there is nothing to check that name against.") +
            "\n" +
            (known.length
              ? `Opponents with facts on file: ${known.join(", ")}.`
              : "No opponent has facts on file yet.") +
            "\nTell the coach there is nothing on file for that team rather than describing them from general knowledge. Anything you know about a college program from outside this server does not count and must not be said.",
        };
      }
      const byPitcher = new Map<string, FactRow[]>();
      for (const f of facts) {
        const list = byPitcher.get(f.pitcher) ?? [];
        list.push(f);
        byPitcher.set(f.pitcher, list);
      }
      const blocks: string[] = [];
      for (const [pitcher, rows] of byPitcher) {
        blocks.push(pitcherBlock(opponent, pitcher, rows));
      }
      // The rule goes in the result and not only in the description, for the
      // reason next_opponent's warning does: a model reads what a tool said far
      // more reliably than it reads what a tool is for.
      if (facts.some((f) => f.charted === 1)) blocks.push(TWO_KINDS_RULE);
      return { text: blocks.join("\n\n"), served: servedFrom(facts) };
    },
  },

  {
    name: "who_can_cover",
    title: "Who has taken reps at a position",
    description:
      "Players on this roster who have taken reps at a position. This answers who has played there, which is not the same as who should start there and not the same as who is available. " +
      "Give the coach the list and let him decide the order. Never rank them, and never say a player is or is not available. " +
      "This is the right tool when the coach says somebody is out, or hurt, or unavailable at a spot. Answer him with who else has reps there, and do not repeat back or write down why the player is out. " +
      NO_DATA_RULE,
    inputSchema: obj(
      {
        position: str(
          "One position code, from exactly this list: P, C, 1B, 2B, 3B, SS, LF, CF, RF, OF, IF, DH, UT. Translate the coach's word into the code: shortstop is SS, catcher is C, center field is CF.",
        ),
      },
      ["position"],
    ),
    async run(env, props, args) {
      const position = String(args.position ?? "").trim().toUpperCase();
      if (!position) return { text: "Name the position to look up.", isError: true };
      if (!POSITION_CODES.has(position)) {
        return {
          text:
            `"${args.position}" is not a fielding position. This tool takes one of ${[...POSITION_CODES].join(", ")}. ` +
            "If the coach used a word rather than a code, such as shortstop or center field, translate it to the code and call again.",
          isError: true,
        };
      }
      const rows = await getRoster(env, props.programId);
      if (rows.length === 0) {
        return { text: "No roster is on file, so there is nobody to list. The coach uploads one at /setup/roster." };
      }
      const primary = rows.filter((r) => positionsOf(r)[0] === position);
      const any = rows.filter((r) => positionsOf(r).includes(position));
      if (any.length === 0) {
        return {
          text: `Nobody on this roster is listed at ${position}. The roster has ${rows.length} players on it and none of them records a rep there. Say that, and do not suggest somebody who is not listed.`,
          served: [{ value: rows.length, fact_id: "w2", label: "players on file" }],
        };
      }
      const secondary = any.filter((r) => !primary.includes(r));
      const lines = [
        `[w1] Players who have taken reps at ${position}: ${any.length} of ${rows.length} on the roster (n=${rows.length}).`,
        "",
        primary.length ? `Listed there first: ${primary.map((r) => r.player).join(", ")}.` : `Nobody lists ${position} first.`,
        secondary.length ? `Has also taken reps there: ${secondary.map((r) => r.player).join(", ")}.` : "",
        "",
        rosterTable(any),
        "",
        "That is what the roster records, not a depth chart. The staff decides the order.",
      ].filter(Boolean);
      return {
        text: lines.join("\n"),
        served: [
          { value: any.length, fact_id: "w1", label: `players with reps at ${position}` },
          { value: rows.length, fact_id: "w2", label: "players on file" },
        ],
      };
    },
  },

  {
    name: "lineup_notes",
    title: "Prep notes against one opponent pitcher",
    description:
      "The facts on file for one opponent pitcher, next to the handedness split of this roster, so a coach can think about a card. " +
      "It reports what is on file and it does not write a lineup. Do not produce a batting order from this. " +
      CITE_RULE +
      " " +
      NO_DATA_RULE,
    inputSchema: obj(
      {
        opponent: str("The opponent name as it appears on the schedule."),
        pitcher: str("The pitcher id, such as OPP-11."),
      },
      ["opponent", "pitcher"],
    ),
    async run(env, props, args) {
      const opponent = String(args.opponent ?? "").trim();
      const pitcher = String(args.pitcher ?? "").trim();
      if (!opponent || !pitcher) {
        return { text: "Name both the opponent and the pitcher.", isError: true };
      }
      const [facts, roster] = await Promise.all([
        factsFor(env, props.programId, opponent, pitcher),
        getRoster(env, props.programId),
      ]);
      const left = roster.filter((r) => (r.bats ?? "").toUpperCase() === "L");
      const right = roster.filter((r) => (r.bats ?? "").toUpperCase() === "R");
      const switchers = roster.filter((r) => (r.bats ?? "").toUpperCase() === "S");

      const served: ServedNumber[] = [
        ...servedFrom(facts),
        { value: left.length, fact_id: "l1", label: "left handed bats on the roster" },
        { value: right.length, fact_id: "l2", label: "right handed bats on the roster" },
        { value: switchers.length, fact_id: "l3", label: "switch hitters on the roster" },
        { value: roster.length, fact_id: "l4", label: "players on the roster" },
      ];

      const head = facts.length
        ? `Facts on file for ${pitcher} of ${opponent}:\n${pitcherBlock(opponent, pitcher, facts)}` +
          (facts.some((f) => f.charted === 1) ? `\n\n${TWO_KINDS_RULE}` : "")
        : `No facts are on file for ${pitcher} of ${opponent}. Say that plainly and do not describe how he pitches.`;

      const bats = roster.length
        ? [
            "",
            "This roster, by which side they hit from:",
            `[l1] Left handed: ${left.length} (n=${roster.length}). ${left.map((r) => r.player).join(", ") || "none"}`,
            `[l2] Right handed: ${right.length} (n=${roster.length}). ${right.map((r) => r.player).join(", ") || "none"}`,
            `[l3] Switch: ${switchers.length} (n=${roster.length}). ${switchers.map((r) => r.player).join(", ") || "none"}`,
          ].join("\n")
        : "\nNo roster is on file, so there is no handedness split to show.";

      return {
        text: `${head}\n${bats}\n\nThis is preparation material. It is not a lineup, and Bench Coach does not write one.`,
        served,
      };
    },
  },

  {
    name: "draft_message",
    title: "Draft a message for the coach to read",
    description:
      "Write a draft of a message to parents, players or staff, built from bullet points the coach gave you and the coach's own messaging philosophy. " +
      "This is also the tool for a coach who says text the parents, email the team, or send this out. It is the only thing this server can do with a message, and what it does is write the words down for him. " +
      "Nothing is sent. There is no send path in this server at all, and there is no other tool that has one. Do not tell the coach it went out, do not say you will send it, and do not offer to. " +
      "Give the draft to the coach in full so he can copy it, and tell him plainly that he is the one who sends it. If the points contain a number, run check_numbers on the draft first. " +
      "If the coach's points mention an injury, an illness or an eligibility question, this still answers him, and the draft is deliberately not kept anywhere afterwards.",
    inputSchema: obj(
      {
        kind: {
          type: "string",
          enum: ["parents", "players", "staff", "internal"],
          description: "Who the message is for.",
        },
        points: {
          type: "array",
          items: { type: "string" },
          description: "The points the coach wants made, one per item. These are used as given.",
        },
      },
      ["kind", "points"],
    ),
    async run(env, props, args) {
      const kind = String(args.kind ?? "").trim().toLowerCase();
      const points: string[] = Array.isArray(args.points)
        ? args.points.map((p: unknown) => String(p).trim()).filter(Boolean)
        : String(args.points ?? "")
            .split("\n")
            .map((p) => p.trim())
            .filter(Boolean);
      if (points.length === 0) {
        return { text: "Give at least one point to make. Nothing is invented at this step.", isError: true };
      }

      const openers: Record<string, string> = {
        parents: "Quick note from the staff.",
        players: "Team, one thing before we go.",
        staff: "Staff, here is where we are.",
      };
      const closers: Record<string, string> = {
        parents: "If you have a question about your own son, call the coach directly.",
        players: "Bring it to practice.",
        staff: "Push back on any of this before it goes out.",
      };
      const body = points.map((p) => `- ${p}`).join("\n");
      const draft = [openers[kind] ?? "Note.", "", body, "", closers[kind] ?? ""]
        .join("\n")
        .trim();

      const philosophy = await getPhilosophy(env, props.programId);
      const flagged = retentionFlagged(...points, kind);

      const wrapped =
        "DRAFT FOR COACH REVIEW. Not sent, and nothing here can send it. The coach sends it himself or it does not go.\n" +
        `kind=${kind}\n` +
        "--- draft ---\n" +
        draft +
        "\n--- end draft ---\n";

      // No mail goes out for this on purpose. The coach reads his own drafts
      // in his own assistant, so a notification per draft would be a
      // notification per conversation. See src/notify.ts.
      let queued = 0;
      if (!flagged) {
        queued = await queueDraft(env, props.programId, props.coachId, kind, wrapped);
      }

      const tail = flagged
        ? `\n${NOT_STORED_NOTE} The draft above was not written to the review queue. Give it to the coach here and let him decide what to do with it.`
        : `\nThis draft is waiting in the staff's review queue at /setup as draft ${queued}, under the address that asked for it. Anybody else signed in on this program can read it there. It goes nowhere until a coach takes it there himself.`;

      const rules = philosophy
        ? `\n\nThe coach's own messaging rules, which this draft was written against:\n${philosophy}`
        : "\n\nNo messaging philosophy is on file, so this draft is plain. The coach can paste his own rules at /setup/philosophy.";

      /*
       * Order matters here, and the coach simulation is what proved it. The
       * first cut put the wrapper first and echoed the whole philosophy doc
       * underneath it, so by the time a 3B model reached the end of the result
       * the words "not sent" were forty lines behind it, and the answer it gave
       * the coach was the draft with the wrapper stripped off.
       *
       * So: the coach's rules first, because they are context and not the
       * answer. Then the draft. Then, last, the line that says nobody sent it
       * and nobody can, because the last line of a tool result is the one a
       * model carries into its answer.
       */
      const lastWord =
        "\nSay this to the coach in your own words when you give him the draft: it is a draft, it has not gone anywhere, " +
        "and nothing in Bench Coach can send it. He copies it and sends it himself, or it does not go. " +
        "Do not offer to send it and do not say that it went out.";

      return { text: rules.trim() + "\n\n" + wrapped + tail + "\n" + lastWord, notStored: flagged };
    },
  },

  {
    name: "check_numbers",
    title: "Prove the numbers and the names in a draft answer",
    description:
      "Run this on your draft answer before you give the coach an answer that contains a number or names a person, a team or a place. " +
      "It checks every number in the text against the numbers the tools actually served you in this working session, and it checks every name against the roster and schedule on file, and it names the ones that do not trace back. " +
      "If it reports something that does not trace, take it out of your answer or go get it from a tool. Do not argue with it and do not give the coach the answer anyway. " +
      "Fact ids in square brackets, pitcher ids like OPP-11, dates and ball-strike counts are not treated as claims, and neither is an ordinary capitalized word.",
    inputSchema: obj({ text: str("Your draft answer, exactly as you would give it to the coach.") }, [
      "text",
    ]),
    async run(env, props, args) {
      const text = String(args.text ?? "");
      const [served, roster, schedule] = await Promise.all([
        servedNumbers(env, props.coachId),
        getRoster(env, props.programId),
        getSchedule(env, props.programId),
      ]);

      /* ---- the numbers ---- */
      const claims = numbersIn(text);
      const badNumbers: number[] = [];
      let numberVerdict: string;
      if (claims.length === 0) {
        numberVerdict = "There is no number in that text to check.";
      } else if (served.length === 0) {
        badNumbers.push(...claims);
        numberVerdict =
          `That text has ${claims.length} number(s) in it and no tool has served this coach a number in the last ${SERVED_WINDOW_HOURS} hours. ` +
          "Call the tool that would produce those numbers first, then check again.";
      } else {
        for (const value of claims) {
          if (!served.some((s) => matches(value, s.value))) badNumbers.push(value);
        }
        numberVerdict = badNumbers.length
          ? `${new Set(badNumbers).size} number(s) do not appear in any tool result: ${[...new Set(badNumbers)].join(", ")}.`
          : `All ${claims.length} number(s) trace back to a tool result.`;
      }

      /*
       * ---- the names ----
       *
       * Issue D2, and the coach simulation is what made it urgent. A model that
       * writes a parent note out of nothing invents an opponent and a ballpark,
       * and the note reads perfectly, and a coach forwards it. A number that did
       * not come from a tool was already caught here. A name was not.
       */
      const known = [
        ...roster.map((r) => r.player),
        ...schedule.map((g) => g.opponent),
        ...schedule.map((g) => g.site ?? ""),
        props.programLabel,
      ].filter(Boolean);
      const badNames = namesIn(text).filter((name) => !knownName(name, known));
      const nameVerdict = badNames.length
        ? `${badNames.length} name(s) are not on this coach's roster or schedule: ${badNames.join(", ")}.`
        : "Every name in that text is on the roster or the schedule.";

      if (badNumbers.length === 0 && badNames.length === 0) {
        return {
          text:
            `PASS. ${numberVerdict} ${nameVerdict} Give the answer, with the fact ids attached.`,
        };
      }
      return {
        text:
          `FAIL. ${badNumbers.length ? numberVerdict : ""} ${badNames.length ? nameVerdict : ""} `.replace(/\s+/g, " ").trim() +
          "\nTake what does not trace out of your answer, or call the tool that would produce it and check again. " +
          "Tell the coach it is not on file rather than stating it. A player, a team or a place that no tool returned does not exist.",
      };
    },
  },

  {
    name: "delete_my_data",
    title: "Delete this coach's account, and the staff's files if he is the last one on them",
    description:
      "Retire this coach's account and delete what belongs to him: his drafts, his sessions and his audit rows. " +
      "If he is the only coach on the program, this also deletes the staff's roster, schedule, philosophy and facts, and the program itself. " +
      "If another coach is still on the program, those files are that coach's too and they stay exactly where they are. The result says which of the two happened. " +
      "This cannot be undone. Ask the coach to confirm in his own words first, then call this with confirm set to the word DELETE. " +
      "After it runs, the connector will stop working and the coach would have to sign in again with a new invite.",
    inputSchema: obj(
      { confirm: str("Must be the exact word DELETE, typed by the coach.") },
      ["confirm"],
    ),
    async run(env, props, args) {
      if (String(args.confirm ?? "").trim() !== "DELETE") {
        return {
          text: "Nothing was deleted. To delete everything, ask the coach to confirm and then call this again with confirm set to the exact word DELETE.",
          isError: true,
        };
      }
      const counts = await deleteCoachData(env, props.coachId);
      if (counts.remaining > 0) {
        /*
         * A coach leaving is not a staff leaving. Somebody else is still on this
         * program, the roster and the schedule are his too, and deleting them
         * because a colleague pressed a button would be the worst thing this
         * server could do. So his account goes and the files stay, and the
         * sentence says so plainly rather than letting "deleted" stand for two
         * different events.
         */
        return {
          text:
            `Account retired. Removed ${counts.drafts} draft(s) this coach wrote, his sessions and his audit rows. ` +
            `The program's roster, schedule, philosophy and facts were not touched, because ${counts.remaining} other coach(es) are still signed in on this program and those files are theirs as well. ` +
            "This connector will stop working now. Tell the coach his own account is gone and that the staff's files are still there for the coaches who remain.",
        };
      }
      return {
        text:
          "Deleted. Removed " +
          `${counts.roster} roster rows, ${counts.schedule} schedule rows, ${counts.philosophy} philosophy doc, ` +
          `${counts.facts} facts owned by this program and ${counts.drafts} drafts. He was the last coach on the program, so the program went with him. The account is retired. ` +
          "This connector will stop working now. Tell the coach it is done and that nothing of his is left here.",
      };
    },
  },
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Run a tool and keep the bookkeeping: served numbers in, audit row out. */
export async function runTool(
  env: Env,
  props: CoachProps,
  name: string,
  args: Record<string, any>,
): Promise<ToolResult> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return { text: `There is no tool called ${name} on this server.`, isError: true };
  }
  const result = await tool.run(env, props, args ?? {});
  if (result.served?.length && !result.notStored) {
    await recordServed(env, props.coachId, result.served);
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Resources
 * ------------------------------------------------------------------ */

export const RESOURCES = [
  {
    uri: "benchcoach://philosophy",
    name: "philosophy",
    title: "How this staff communicates",
    description:
      "The coach's own messaging rules, in his words. Read this before drafting anything a person will read.",
    mimeType: "text/markdown",
  },
  {
    uri: "benchcoach://roster.csv",
    name: "roster.csv",
    title: "Roster as CSV",
    description:
      "The roster exactly as it is on file: player, positions, bats, throws, notes. Positions are reps taken, not a depth chart.",
    mimeType: "text/csv",
  },
];

function csvCell(value: string | null): string {
  const v = value ?? "";
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export async function readResource(
  env: Env,
  props: CoachProps,
  uri: string,
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  if (uri === "benchcoach://philosophy") {
    const text = await getPhilosophy(env, props.programId);
    return {
      uri,
      mimeType: "text/markdown",
      text:
        text ??
        "No messaging philosophy is on file. The coach can paste his own rules at /setup/philosophy. Until then, write plainly and let the coach edit.",
    };
  }
  if (uri === "benchcoach://roster.csv") {
    const rows = await getRoster(env, props.programId);
    const header = "player,positions,bats,throws,notes";
    const body = rows
      .map((r) => [r.player, r.positions, r.bats, r.throws, r.notes].map(csvCell).join(","))
      .join("\n");
    return {
      uri,
      mimeType: "text/csv",
      text: rows.length ? `${header}\n${body}` : `${header}\n`,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Prompts
 * ------------------------------------------------------------------ */

export interface PromptSpec {
  name: string;
  title: string;
  description: string;
  arguments: Array<{ name: string; description: string; required?: boolean }>;
  build: (args: Record<string, string>) => string;
}

export const PROMPTS: PromptSpec[] = [
  {
    name: "series_prep",
    title: "Series prep",
    description: "Walk the next series: who we play, what is on file about them, and what is not.",
    arguments: [
      { name: "opponent", description: "Opponent name. Leave it out for the next one on the schedule." },
    ],
    build: (args) =>
      [
        args.opponent
          ? `Get me ready for ${args.opponent}.`
          : "Get me ready for the next series.",
        "",
        "Work in this order and do not skip a step:",
        "1. Call next_opponent, or opponent_facts if I named the opponent, so you know what is on the schedule.",
        "2. Call opponent_facts for that opponent. Quote only the numbers it returns, each one with its fact id and its n.",
        "3. Call lineup_notes for any pitcher that has facts, so you can see the handedness split next to them.",
        "4. Run check_numbers on your draft answer before you give it to me.",
        "",
        "If nothing is on file for this opponent, say that in one sentence and stop. Do not fill the gap from general knowledge.",
        "Do not write me a lineup. Tell me what is on file and let me pick.",
      ].join("\n"),
  },
  {
    name: "roster_change",
    title: "Roster change",
    description: "A spot opened up. Who has taken reps there, from the roster on file.",
    arguments: [
      { name: "position", description: "The position that opened up, such as SS.", required: true },
    ],
    build: (args) =>
      [
        `${args.position || "A position"} is open this weekend. Who on my roster has taken reps there?`,
        "",
        "Call who_can_cover for that position and give me the list from the roster on file.",
        "Do not rank them, do not write a depth chart, and do not tell me who is available. I know who is available.",
        "If nobody on the roster is listed there, tell me that instead of suggesting somebody.",
        "Do not write down anything about why a player is out.",
      ].join("\n"),
  },
  {
    name: "parent_note",
    title: "Parent note",
    description: "A draft note to parents, in the staff's voice, that I will read before anybody sees it.",
    arguments: [
      { name: "points", description: "What the note has to say, one point per line.", required: true },
    ],
    build: (args) =>
      [
        "Draft a note to parents that makes these points:",
        args.points || "(the coach did not list the points yet, ask him)",
        "",
        "Read the philosophy resource first and write it in that voice.",
        "Call draft_message with kind set to parents and those points.",
        "Give me the draft in full so I can copy it. Do not offer to send it. Nothing here sends anything.",
        "No numbers unless a number is the point, and if there is a number, run check_numbers first.",
      ].join("\n"),
  },
];

export const PROMPTS_BY_NAME = new Map(PROMPTS.map((p) => [p.name, p]));

/* ------------------------------------------------------------------ *
 * Small date helpers
 * ------------------------------------------------------------------ */

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86400_000);
}
