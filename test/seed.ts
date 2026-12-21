/**
 * A coach with data, built the way a real one would be: rows through the same
 * functions the setup pages call, so a test proves the write path too.
 *
 * The names are the synthetic ones from the yds_graph sample data: trees for
 * players, Opponent A through C for schools, OPP-11 and OPP-24 for pitchers.
 * Nothing in this file is a real person, program or number.
 */

import { env as rawEnv } from "cloudflare:test";

import { replaceRoster, replaceSchedule, setPhilosophy, upsertFacts } from "../src/db";
import { parseRoster, parseSchedule } from "../src/parse";
import type { CoachProps, Env } from "../src/types";

// cloudflare:test types env as Cloudflare.Env, a type this project does not
// generate. The worker's own Env is the truthful shape.
const env = rawEnv as unknown as Env;

export const ROSTER_CSV = `player,positions_played,bats,throws,notes
Alder,C,S,L,"freshman, limited reps"
Birch,1B,R,R,took reps at a second spot in fall
Cedar,2B/SS,S,R,everyday starter
Dogwood,SS/3B,S,R,platoon bat
Elm,3B/1B,R,R,took reps at a second spot in fall
Fir,SS/2B/3B,S,L,
Gum,LF/CF,R,R,took reps at a second spot in fall
Hawthorn,CF,R,R,everyday starter
Ironwood,RF/LF,R,R,took reps at a second spot in fall
Juniper,2B/OF,R,L,defensive replacement
Katsura,C/1B,S,R,took reps at a second spot in fall
Larch,SS,R,R,"freshman, limited reps"
Maple,OF,R,R,"freshman, limited reps"
Nyssa,1B/OF,L,L,took reps at a second spot in fall
Oak,3B/SS,R,R,defensive replacement
Poplar,2B,R,R,everyday starter
Quince,CF/RF,R,R,"freshman, limited reps"
Redbud,C/3B,R,R,"freshman, limited reps"
Spruce,SS/OF,R,R,
Tupelo,1B/3B,R,R,platoon bat
`;

/** Far enough ahead that "upcoming" stays true however long this repo sits. */
function futureDate(offsetDays: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export function scheduleCsv(): string {
  return [
    "date,opponent,site,travel",
    `${futureDate(3)},Opponent A,home,none`,
    `${futureDate(4)},Opponent A,home,none`,
    `${futureDate(5)},Opponent A,home,none`,
    `${futureDate(10)},Opponent B,away,"bus, 3 hours"`,
    `${futureDate(11)},Opponent B,away,"bus, 3 hours"`,
    `${futureDate(17)},Opponent C,neutral,"bus, 5 hours"`,
    `${futureDate(18)},Opponent C,neutral,"bus, 5 hours"`,
    "",
  ].join("\n");
}

export const PHILOSOPHY = `# How this staff communicates

To players: short. One thing to work on, not five.

To parents: plain language, no jargon, no numbers unless the number is the
point. Playing time is a conversation with the coach, not a line in a group
message.

Standing rules: nothing goes out over the staff's name without a coach reading
it first. Injury and eligibility details stay verbal.
`;

export const SAMPLE_FACTS = [
  { opponent: "Opponent A", pitcher: "OPP-11", fact_id: "f1", label: "Fastball usage overall", value: 54.2, n: 308 },
  { opponent: "Opponent A", pitcher: "OPP-11", fact_id: "f2", label: "Slider usage overall", value: 25.0, n: 308 },
  { opponent: "Opponent A", pitcher: "OPP-11", fact_id: "f3", label: "Changeup usage overall", value: 20.8, n: 308 },
  { opponent: "Opponent A", pitcher: "OPP-24", fact_id: "f53", label: "Fastball usage overall", value: 61.9, n: 307 },
  { opponent: "Opponent A", pitcher: "OPP-24", fact_id: "f54", label: "Curveball usage overall", value: 38.1, n: 307 },
];

let counter = 0;

/**
 * A coach with everything on file.
 *
 * Each call makes a separate coach, and by default a separate program for him
 * to be alone on, which is what every coach was before programs existed. Pass
 * programId to put this coach on a staff that already exists, which is the
 * second half of the feature and the thing worth testing: two sign-ins, one set
 * of files.
 */
export async function seedCoach(
  overrides: { withData?: boolean; programId?: string; label?: string } = {},
): Promise<CoachProps> {
  const withData = overrides.withData !== false;
  const joining = Boolean(overrides.programId);
  const label = overrides.label ?? "Sample Program";
  const id = `coach_test_${++counter}_${Date.now()}`;
  const email = `${id}@example.com`;
  const programId = overrides.programId ?? `prog_test_${counter}_${Date.now()}`;

  if (!joining) {
    await env.DB.prepare(
      "INSERT INTO programs (id, label, level, sport, created_at) VALUES (?, ?, NULL, NULL, ?)",
    )
      .bind(programId, label, new Date().toISOString())
      .run();
  }

  await env.DB.prepare(
    "INSERT INTO coaches (id, email, program_id, sign_in_code_hash, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, email, programId, "unused-in-these-tests", new Date().toISOString())
    .run();

  // A coach joining an existing staff does not upload anything. The files are
  // already there and they are what he is joining for.
  if (withData && !joining) {
    await replaceRoster(env, programId, parseRoster(ROSTER_CSV).rows);
    await replaceSchedule(env, programId, parseSchedule(scheduleCsv()).rows);
    await setPhilosophy(env, programId, PHILOSOPHY);
    await upsertFacts(
      env,
      SAMPLE_FACTS.map((f) => ({
        ...f,
        source: "public play by play, sample",
        as_of: "2026-09-01",
        coach_email: email,
      })),
    );
  }

  return { coachId: id, programId, email, programLabel: label };
}

/** A second sign-in on a staff that already has its files. */
export async function seedColleague(props: CoachProps): Promise<CoachProps> {
  return seedCoach({ programId: props.programId, label: props.programLabel });
}
