/**
 * A staff uploading its own charting.
 *
 * Until this shipped, the only way a number reached this server was a push run
 * by hand, which is fine for one program and no use to a high school pilot. A
 * staff that charts an opponent from behind the backstop now has a door.
 *
 * What these tests hold onto, in order of how much it would cost to lose:
 *
 * 1. The server assigns the id and the server writes the source. A file cannot
 *    set either one, so a number a coach wrote down in the stands can never be
 *    quoted back to him as public data analysis. Everything else here is
 *    plumbing next to that.
 * 2. The n is required. A number in this server never reaches a coach without
 *    the sample it rests on, and a coach's own number is not exempt.
 * 3. His charting and the computed facts are two named groups in the answer,
 *    his own first, and where they disagree the answer says so and gives both.
 *    The server never picks a winner.
 * 4. A re-upload replaces that opponent and nothing else. Not the shared facts,
 *    not another opponent, not another staff.
 * 5. It belongs to the program, so his assistant sees it, and it goes when the
 *    last coach on the program goes.
 */

import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
  chartedOpponents,
  countChartedFacts,
  createInvite,
  deleteCoachData,
  factsFor,
  replaceChartedFacts,
  upsertFacts,
} from "../src/db";
import { MAX_FACT_ROWS, MAX_PROGRAM_FACTS, parseFacts } from "../src/parse";
import { runTool } from "../src/tools";
import { seedCoach, seedColleague } from "./seed";
import type { CoachProps, Env } from "../src/types";

const E = env as unknown as Env;

const GOOD_CSV = `opponent,pitcher,label,value,n,as_of
Opponent A,OPP-11,Fastball usage percent,61,42,2027-03-10
Opponent A,OPP-11,First pitch strike percent,58,42,2027-03-10
Opponent A,Team,Runners going on first move,7,9,2027-03-10
`;

/** A pitch tracking export, the same shape the roster box already refuses. */
const TRACKING = `PitchUID,Pitcher,TaggedPitchType,RelSpeed,SpinRate,PlateLocHeight
abc-1,Somebody,Fastball,88.4,2210,2.8
`;

/* ------------------------------------------------------------------ *
 * Driving the two real pages, the way a coach does
 * ------------------------------------------------------------------ */

async function signedInCookie(email: string): Promise<string> {
  const code = await createInvite(E, `test ${email}`);
  const response = await SELF.fetch("https://example.com/setup/signin", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, code, program: "Test Program" }),
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error(`No session cookie came back for ${email}`);
  return cookie.split(";")[0];
}

async function programOf(email: string): Promise<string> {
  const row = await E.DB.prepare("SELECT program_id FROM coaches WHERE email = ?")
    .bind(email)
    .first<{ program_id: string }>();
  if (!row) throw new Error(`No coach on file for ${email}`);
  return row.program_id;
}

function unescapeHtml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

async function preview(cookie: string, csv: string): Promise<string> {
  const response = await SELF.fetch("https://example.com/setup/facts", {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pasted: csv }),
  });
  return response.text();
}

/** Both steps, as a coach does them: read the preview, press the button. */
async function upload(cookie: string, csv: string): Promise<string> {
  const html = await preview(cookie, csv);
  const payload = /name="payload" value="([^"]*)"/.exec(html);
  if (!payload) throw new Error(`No preview to confirm. The page said: ${html.slice(0, 600)}`);
  const response = await SELF.fetch("https://example.com/setup/facts/confirm", {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ payload: unescapeHtml(payload[1]) }),
  });
  return response.text();
}

/* ------------------------------------------------------------------ *
 * The write
 * ------------------------------------------------------------------ */

describe("a staff uploads its own charting", () => {
  it("writes program scoped rows with server assigned c ids and a server written source", async () => {
    const email = "charting1@example.com";
    const cookie = await signedInCookie(email);
    const html = await upload(cookie, GOOD_CSV);
    expect(html).toContain("Charting saved");

    const programId = await programOf(email);
    const { results } = await E.DB.prepare(
      "SELECT program_id, opponent, pitcher, fact_id, label, value, n, source, as_of" +
        " FROM opponent_facts WHERE program_id = ? ORDER BY pitcher, fact_id",
    )
      .bind(programId)
      .all<any>();

    expect(results).toHaveLength(3);
    for (const row of results!) {
      expect(row.program_id).toBe(programId);
      expect(row.fact_id).toMatch(/^c\d+$/);
      expect(row.source).toMatch(/^charted by this staff, uploaded \d{4}-\d{2}-\d{2}$/);
      expect(row.n).toBeGreaterThan(0);
    }
    // Ids are counted per opponent and pitcher, so one arm's facts read c1, c2.
    const opp11 = results!.filter((r) => r.pitcher === "OPP-11").map((r) => r.fact_id);
    expect(opp11).toEqual(["c1", "c2"]);
    expect(results!.find((r) => r.pitcher === "Team")!.fact_id).toBe("c1");
    expect(results!.find((r) => r.pitcher === "Team")!.value).toBe(7);
    expect(results!.find((r) => r.pitcher === "OPP-11")!.as_of).toBe("2027-03-10");
  });

  it("ignores a fact_id and a source the file tried to set", async () => {
    const email = "charting2@example.com";
    const cookie = await signedInCookie(email);
    await upload(
      cookie,
      `opponent,pitcher,label,value,n,fact_id,source
Opponent A,OPP-11,Fastball usage percent,61,42,f1,public play by play
`,
    );
    const programId = await programOf(email);
    const row = await E.DB.prepare(
      "SELECT fact_id, source FROM opponent_facts WHERE program_id = ?",
    )
      .bind(programId)
      .first<{ fact_id: string; source: string }>();
    expect(row!.fact_id).toBe("c1");
    expect(row!.source).toContain("charted by this staff");
    expect(row!.source).not.toContain("public play by play");
  });

  it("says Team in the pitcher column is how a team level note goes in", async () => {
    const html = await (
      await SELF.fetch("https://example.com/setup/facts", {
        headers: { cookie: await signedInCookie("charting3@example.com") },
      })
    ).text();
    expect(html).toContain("Team");
    expect(html).toContain("There is no fact_id column and no source column");
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toContain("—");
    expect(html).toContain("Bench Coach never sends anything.");
  });
});

/* ------------------------------------------------------------------ *
 * What it refuses, and whether a coach can act on the sentence
 * ------------------------------------------------------------------ */

describe("a row a coach has to fix", () => {
  const cases: Array<[string, string, RegExp]> = [
    [
      "a missing n",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,61,`,
      /has no n\. The n is how many times you saw it/,
    ],
    [
      "a missing value",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,,42`,
      /has no value in it/,
    ],
    [
      "a value that is not a number",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,about 60,42`,
      /"about 60" in the value column, which is not a number/,
    ],
    [
      "a percent sign in the value, because the unit belongs in the label",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage,61%,42`,
      /put the unit in the label/,
    ],
    [
      "an n that is not a whole count",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,61,a lot`,
      /"a lot" in the n column/,
    ],
    [
      "no pitcher",
      `opponent,pitcher,label,value,n
Opponent A,,Fastball usage percent,61,42`,
      /no a pitcher, or the word Team/,
    ],
    [
      "the same label twice for one arm",
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,61,42
Opponent A,OPP-11,Fastball usage percent,58,42`,
      /Two numbers for one label is a disagreement with itself/,
    ],
  ];

  for (const [name, csv, expected] of cases) {
    it(`refuses ${name}, says the row number, and stores nothing`, async () => {
      const out = parseFacts(csv);
      expect(out.rows).toHaveLength(0);
      expect(out.problem).toMatch(expected);
      expect(out.problem).toMatch(/Row \d+/);
      expect(out.problem).toContain("Nothing was stored");
      expect(out.problem).not.toContain("—");
    });
  }

  it("names the columns that are missing rather than complaining in general", async () => {
    const out = parseFacts("opponent,pitcher,label\nOpponent A,OPP-11,Fastball usage percent");
    expect(out.problem).toContain("value, n");
    expect(out.problem).toContain("put Team in the pitcher column");
  });

  it("refuses a tracking export before it reads a row, on the real page", async () => {
    expect(parseFacts(TRACKING).problem).toContain("pitch tracking export");
    const cookie = await signedInCookie("charting4@example.com");
    const html = await preview(cookie, TRACKING);
    expect(html).toContain("pitch tracking export");
    // No preview means no payload, which means there is no path to a write.
    expect(html).not.toContain('name="payload"');
  });

  it("refuses more rows in one file than one upload holds", async () => {
    const rows = Array.from(
      { length: MAX_FACT_ROWS + 1 },
      (_, i) => `Opponent A,OPP-11,Label ${i},1,10`,
    ).join("\n");
    const out = parseFacts(`opponent,pitcher,label,value,n\n${rows}`);
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain(`one upload holds ${MAX_FACT_ROWS}`);
  });

  it("refuses an upload that would put the program over its ceiling", async () => {
    const email = "charting5@example.com";
    const cookie = await signedInCookie(email);
    const programId = await programOf(email);
    await replaceChartedFacts(
      E,
      programId,
      Array.from({ length: MAX_PROGRAM_FACTS }, (_, i) => ({
        opponent: "Opponent B",
        pitcher: "OPP-9",
        label: `Label ${i}`,
        value: i,
        n: 10,
        as_of: null,
      })),
    );
    expect(await countChartedFacts(E, programId)).toBe(MAX_PROGRAM_FACTS);

    const html = await preview(cookie, GOOD_CSV);
    expect(html).toContain(`the ceiling is ${MAX_PROGRAM_FACTS.toLocaleString("en-US")}`);
    expect(html).not.toContain('name="payload"');
    // And nothing from the refused file reached the database.
    expect(await factsFor(E, programId, "Opponent A")).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * Re-charting the same team
 * ------------------------------------------------------------------ */

describe("a re-upload", () => {
  it("replaces that opponent only, and never a shared fact or another opponent", async () => {
    const email = "recharted@example.com";
    const cookie = await signedInCookie(email);
    const programId = await programOf(email);

    // A shared computed fact, the kind the admin push writes, on the same team.
    await upsertFacts(E, [
      {
        opponent: "Opponent A",
        pitcher: "OPP-11",
        fact_id: "f1",
        label: "Fastball usage percent",
        value: 54.2,
        n: 308,
        source: "public play by play, sample",
        as_of: "2026-09-01",
        coach_email: null,
      },
    ]);

    await upload(cookie, GOOD_CSV);
    await upload(
      cookie,
      `opponent,pitcher,label,value,n
Opponent B,OPP-9,Curveball usage percent,22,30
`,
    );
    await upload(
      cookie,
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,57,90
`,
    );

    const a = await factsFor(E, programId, "Opponent A");
    const charted = a.filter((f) => f.charted === 1);
    expect(charted).toHaveLength(1);
    expect(charted[0].value).toBe(57);
    expect(charted[0].n).toBe(90);
    expect(charted[0].fact_id).toBe("c1");

    // The shared fact is untouched, and so is the other opponent.
    const shared = a.filter((f) => f.charted === 0);
    expect(shared).toHaveLength(1);
    expect(shared[0].fact_id).toBe("f1");
    expect(shared[0].value).toBe(54.2);
    expect(await factsFor(E, programId, "Opponent B")).toHaveLength(1);
  });

  it("does not touch another staff's charting for the same opponent", async () => {
    const mine = await signedInCookie("staff-a@example.com");
    const theirs = await signedInCookie("staff-b@example.com");
    const mineProgram = await programOf("staff-a@example.com");
    const theirsProgram = await programOf("staff-b@example.com");

    await upload(theirs, GOOD_CSV);
    await upload(
      mine,
      `opponent,pitcher,label,value,n
Opponent A,OPP-11,Fastball usage percent,44,12
`,
    );

    const mineCharted = (await factsFor(E, mineProgram, "Opponent A")).filter(
      (f) => f.charted === 1,
    );
    const theirsCharted = (await factsFor(E, theirsProgram, "Opponent A")).filter(
      (f) => f.charted === 1,
    );
    expect(theirsCharted).toHaveLength(3);
    expect(mineCharted).toHaveLength(1);
    expect(mineCharted[0].value).toBe(44);
  });
});

/* ------------------------------------------------------------------ *
 * What the coach's assistant reads back
 * ------------------------------------------------------------------ */

describe("opponent_facts with both kinds on file", () => {
  async function seedBoth(): Promise<CoachProps> {
    const props = await seedCoach();
    // seedCoach's facts are computed ones, f ids, on Opponent A. Add the
    // staff's own charting over the top of two of the same labels.
    await replaceChartedFacts(E, props.programId, [
      { opponent: "Opponent A", pitcher: "OPP-11", label: "Fastball usage overall", value: 61, n: 42, as_of: "2027-03-10" },
      { opponent: "Opponent A", pitcher: "OPP-11", label: "First pitch strike percent", value: 58, n: 42, as_of: "2027-03-10" },
    ]);
    return props;
  }

  it("prints the staff's own charting first, as its own named group", async () => {
    const props = await seedBoth();
    const out = await runTool(E, props, "opponent_facts", { opponent: "Opponent A" });
    const own = out.text.indexOf("Your staff's own charting");
    const computed = out.text.indexOf("Computed facts, not charted by your staff");
    expect(own).toBeGreaterThan(-1);
    expect(computed).toBeGreaterThan(own);
    expect(out.text).toContain("[c1] Fastball usage overall: 61 (n=42)");
    expect(out.text).toContain("[f1] Fastball usage overall: 54.2 (n=308)");
    expect(out.text).toContain("charted by this staff, uploaded");
    expect(out.text).toContain("source public play by play, sample");
  });

  it("says the two disagree, gives both, and does not choose", async () => {
    const props = await seedBoth();
    const out = await runTool(E, props, "opponent_facts", { opponent: "Opponent A" });
    expect(out.text).toContain("These two groups disagree on one label for OPP-11 of Opponent A");
    expect(out.text).toContain(
      "- Fastball usage overall: your staff charted 61 [c1] (n=42), the computed facts say 54.2 [f1] (n=308).",
    );
    expect(out.text).toContain("this server does not choose between them");
    expect(out.text).toContain("Do not average them and do not drop either one");
    // Neither number is dropped, and neither is presented as the other's kind.
    expect(out.text).toContain("Never merge the two");
  });

  it("leaves an answer with no charting in it exactly as it was", async () => {
    const props = await seedCoach();
    const out = await runTool(E, props, "opponent_facts", { opponent: "Opponent A" });
    expect(out.text).toContain("Facts for OPP-11 of Opponent A | source public play by play, sample");
    expect(out.text).not.toContain("Your staff's own charting");
  });

  it("carries the same two groups into lineup_notes", async () => {
    const props = await seedBoth();
    const out = await runTool(E, props, "lineup_notes", {
      opponent: "Opponent A",
      pitcher: "OPP-11",
    });
    expect(out.text).toContain("Your staff's own charting");
    expect(out.text).toContain("Computed facts, not charted by your staff");
    expect(out.text).toContain("[c1]");
  });

  it("tells the assistant, in the description, not to pick between them", async () => {
    const { TOOLS } = await import("../src/tools");
    const spec = TOOLS.find((t) => t.name === "opponent_facts")!;
    expect(spec.description).toContain("ids begin with c");
    expect(spec.description).toContain("do not choose between them or average them");
    // And no tool anywhere writes a fact. The model reads them and nothing else.
    for (const tool of TOOLS) {
      expect(tool.description).not.toMatch(/upload (a|your) fact/i);
    }
    expect(TOOLS.map((t) => t.name)).not.toContain("add_fact");
  });
});

/* ------------------------------------------------------------------ *
 * It belongs to the program
 * ------------------------------------------------------------------ */

describe("charting belongs to the staff, not to the coach who uploaded it", () => {
  it("is there for the second coach on the program", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);
    await replaceChartedFacts(E, head.programId, [
      { opponent: "Opponent A", pitcher: "OPP-11", label: "Pickoff attempts", value: 4, n: 11, as_of: null },
    ]);
    const out = await runTool(E, assistant, "opponent_facts", { opponent: "Opponent A" });
    expect(out.text).toContain("[c1] Pickoff attempts: 4 (n=11)");
    expect(out.text).toContain("Your staff's own charting");
    expect(await chartedOpponents(E, assistant.programId)).toHaveLength(1);
  });

  it("stays when one coach of two leaves, and goes with the last one out", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);
    await replaceChartedFacts(E, head.programId, [
      { opponent: "Opponent A", pitcher: "OPP-11", label: "Pickoff attempts", value: 4, n: 11, as_of: null },
    ]);

    await deleteCoachData(E, head.coachId);
    expect(await countChartedFacts(E, head.programId)).toBe(1);

    const counts = await deleteCoachData(E, assistant.coachId);
    expect(counts.programRemoved).toBe(true);
    expect(await countChartedFacts(E, head.programId)).toBe(0);
    const left = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM opponent_facts WHERE program_id = ?",
    )
      .bind(head.programId)
      .first<{ c: number }>();
    expect(left!.c).toBe(0);
  });
});
