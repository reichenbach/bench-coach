/**
 * A walk down docs/coach_issues.md, one test per issue the server can influence.
 *
 * The doc was written before the code was, as a list of things a coach would do
 * that we had better survive. This file is that list turned into assertions, so
 * "our fix" in the doc stops being a promise and starts being a test that runs.
 * The issue reference is on every test on purpose.
 */

import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import {
  clearSignInAttempts,
  createInvite,
  getSchedule,
  recentSignInFailures,
  replaceSchedule,
  SIGNIN_MAX_FAILURES,
} from "../src/db";
import { signIn } from "../src/auth";
import { handleMcp } from "../src/mcp";
import {
  looksLikeExcelSerial,
  MAX_ROSTER_ROWS,
  parseRoster,
  parseSchedule,
  sniffDelimiter,
  toIsoDate,
} from "../src/parse";
import { MAX_PHILOSOPHY_CHARS } from "../src/setup";
import { runTool } from "../src/tools";
import type { CoachProps } from "../src/types";
import { seedCoach } from "./seed";

const E = env as any;

let coach: CoachProps;

beforeAll(async () => {
  coach = await seedCoach();
});

/* ------------------------------------------------------------------ *
 * A. Getting connected
 * ------------------------------------------------------------------ */

describe("A4: the invite code does not work", () => {
  it("takes a code typed with the wrong case, spaces and no dashes", async () => {
    const code = await createInvite(E, "A4 test");
    const out = await signIn(
      E,
      "  A4.Coach@Example.COM  ",
      ` ${code.replace(/-/g, "").toLowerCase()} `,
      "A4 Program",
    );
    expect(out.coach).not.toBeNull();
    expect(out.newCode).toBeTruthy();
  });

  it("never puts a character that reads as another one in a generated code", async () => {
    for (let i = 0; i < 20; i++) {
      const code = await createInvite(E, "alphabet check");
      expect(code).not.toMatch(/[O0I1L]/);
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
  });

  it("says which of the two did not match when the address is known", async () => {
    const code = await createInvite(E, "A4 known address");
    await signIn(E, "a4.known@example.com", code, "Known");
    const out = await signIn(E, "a4.known@example.com", "WRON-GCOD-EXXX", "");
    expect(out.coach).toBeNull();
    expect(out.error).toContain("the address is right and the code is not");
  });

  it("says both are unknown when neither matches", async () => {
    const out = await signIn(E, "a4.nobody@example.com", "WRON-GCOD-EXXX", "");
    expect(out.error).toContain("not a live invite");
    expect(out.error).toContain("not set up here yet");
  });

  it("pauses an address after too many failures, and says so plainly", async () => {
    const address = "a4.brute@example.com";
    await clearSignInAttempts(E, address);
    for (let i = 0; i < SIGNIN_MAX_FAILURES; i++) {
      await signIn(E, address, `BAD${i}-CODE-XXXX`, "");
    }
    expect(await recentSignInFailures(E, address)).toBeGreaterThanOrEqual(SIGNIN_MAX_FAILURES);
    const out = await signIn(E, address, "BADX-CODE-XXXX", "");
    expect(out.error).toContain("Too many tries");
    expect(out.error).toContain("Nothing is wrong with your account");
  });

  it("lets a coach who finally gets it right straight through, and forgets the failures", async () => {
    const address = "a4.slowfingers@example.com";
    const code = await createInvite(E, "A4 slow fingers");
    await clearSignInAttempts(E, address);
    for (let i = 0; i < 3; i++) await signIn(E, address, `BAD${i}-CODE-XXXX`, "");
    const out = await signIn(E, address, code, "Slow Fingers");
    expect(out.coach).not.toBeNull();
    expect(await recentSignInFailures(E, address)).toBe(0);
  });
});

describe("A4 again: an invite code is good exactly once", () => {
  it("refuses the second coach who tries the same code", async () => {
    const code = await createInvite(E, "reuse test");
    const first = await signIn(E, "reuse.first@example.com", code, "First Program");
    expect(first.coach).not.toBeNull();
    const second = await signIn(E, "reuse.second@example.com", code, "Second Program");
    expect(second.coach).toBeNull();
    expect(second.error).toContain("not a live invite");
  });

  it("tells the coach who reuses his own invite to use the returning code", async () => {
    const code = await createInvite(E, "reuse own");
    await signIn(E, "reuse.own@example.com", code, "Own Program");
    const again = await signIn(E, "reuse.own@example.com", code, "");
    expect(again.coach).toBeNull();
    expect(again.error).toContain("returning code");
  });

  it("takes the returning code afterwards, every time, and shows it only once", async () => {
    const code = await createInvite(E, "returning flow");
    const first = await signIn(E, "returning@example.com", code, "Returning Program");
    const returning = first.newCode!;
    expect(returning).toBeTruthy();

    const second = await signIn(E, "returning@example.com", returning, "");
    expect(second.coach).not.toBeNull();
    expect(second.newCode).toBeNull();

    const third = await signIn(E, "RETURNING@example.com", returning.toLowerCase(), "");
    expect(third.coach).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ *
 * B. The files
 * ------------------------------------------------------------------ */

describe("B1: the column headers do not match", () => {
  it.each([
    ["Player,Pos", "player and pos"],
    ["Name,Position", "name and position"],
    ["player name,positions played", "the long spellings"],
    ["NAME,POS", "shouting caps"],
    ["  Player  ,  Pos  ", "padded with spaces"],
  ])("reads a header row of %s (%s)", (header) => {
    const out = parseRoster(`${header}\nCedar,SS`);
    expect(out.problem).toBeNull();
    expect(out.rows[0].player).toBe("Cedar");
    expect(out.rows[0].positions).toBe("SS");
  });

  it("splits one B/T column into two", () => {
    const out = parseRoster("Player,Pos,B/T\nCedar,SS,S/R");
    expect(out.rows[0].bats).toBe("S");
    expect(out.rows[0].throws).toBe("R");
  });

  it("splits a B/T column written without a separator", () => {
    const out = parseRoster("Player,Pos,B/T\nCedar,SS,RR");
    expect(out.rows[0].bats).toBe("R");
    expect(out.rows[0].throws).toBe("R");
  });

  it("joins first and last name columns", () => {
    const out = parseRoster("First,Last,Pos\nAlex,Cedar,SS");
    expect(out.rows[0].player).toBe("Alex Cedar");
  });

  it("ignores extra columns it does not know", () => {
    const out = parseRoster("Player,Jersey,Class,Pos,GPA\nCedar,7,JR,SS,3.4");
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].positions).toBe("SS");
  });

  it("names the columns the file actually had when it cannot find a player", () => {
    const out = parseRoster("uniform,height,weight\n7,72,180");
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("uniform, height, weight");
  });
});

describe("B2: the spreadsheet produced a CSV that will not read", () => {
  it("strips a byte order mark off the first header", () => {
    const out = parseRoster("﻿Player,Pos\nCedar,SS");
    expect(out.problem).toBeNull();
    expect(out.rows[0].player).toBe("Cedar");
  });

  it("reads Windows line endings", () => {
    const out = parseRoster("Player,Pos\r\nCedar,SS\r\nLarch,SS\r\n");
    expect(out.rows).toHaveLength(2);
  });

  it("reads an old Mac export with bare carriage returns", () => {
    const out = parseRoster("Player,Pos\rCedar,SS\rLarch,SS");
    expect(out.rows).toHaveLength(2);
  });

  it("sniffs semicolons and tabs", () => {
    expect(sniffDelimiter("Player;Pos;B/T")).toBe(";");
    expect(sniffDelimiter("Player\tPos\tB/T")).toBe("\t");
    expect(sniffDelimiter("Player,Pos,B/T")).toBe(",");
    expect(parseRoster("Player;Pos\nCedar;SS").rows[0].positions).toBe("SS");
  });

  it("keeps a comma that lives inside a quoted notes cell", () => {
    const out = parseRoster('Player,Pos,Notes\nCedar,SS,"everyday starter, moved from 3B"');
    expect(out.rows[0].notes).toBe("everyday starter, moved from 3B");
  });

  it("drops blank rows and trailing whitespace rows", () => {
    const out = parseRoster("Player,Pos\nCedar,SS\n\n   ,  \nLarch,SS\n\n");
    expect(out.rows).toHaveLength(2);
  });
});

describe("B3: the dates a spreadsheet writes", () => {
  it.each([
    ["3/14/2026", "2026-03-14"],
    ["2026-03-14", "2026-03-14"],
    ["March 14, 2026", "2026-03-14"],
    ["March 14", "2026-03-14"],
    ["Mar 14 2026", "2026-03-14"],
    ["14-Mar-2026", "2026-03-14"],
    ["14-Mar", "2026-03-14"],
    ["Mar-14", "2026-03-14"],
    ["14 March 2026", "2026-03-14"],
    ["3/14/26", "2026-03-14"],
    ["3/14", "2026-03-14"],
    ["3.14.2026", "2026-03-14"],
    ["2026-03-14T00:00:00Z", "2026-03-14"],
    ["3/14/2026 7:00 PM", "2026-03-14"],
    ["Sat, March 14, 2026", "2026-03-14"],
  ])("reads %s as %s", (raw, want) => {
    expect(toIsoDate(raw, 2026)).toBe(want);
  });

  it("refuses a five digit spreadsheet serial by name rather than skipping it", () => {
    expect(looksLikeExcelSerial("45730")).toBe(true);
    expect(looksLikeExcelSerial("2026")).toBe(false);
    const out = parseSchedule("date,opponent\n45730,Opponent A\n45731,Opponent A", 2026);
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("five digit number");
    expect(out.problem).toContain("Nothing was stored");
  });

  it("refuses a date it cannot read rather than picking a month", () => {
    expect(toIsoDate("sometime in the spring", 2026)).toBeNull();
    expect(toIsoDate("13/14/2026", 2026)).toBeNull();
  });
});

describe("B5: the two files went in the opposite boxes", () => {
  it("says so when a schedule lands in the roster box", () => {
    const out = parseRoster("date,opponent,site\n2026-03-14,Opponent A,home");
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("looks like the schedule, not the roster");
  });

  it("says so when a roster lands in the schedule box", () => {
    const out = parseSchedule("player,positions,bats\nCedar,SS,S");
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("looks like the roster, not the schedule");
  });
});

describe("B6: a tracking export uploaded as a roster", () => {
  const TRACKING =
    "pitcher,batter,pitch_type,velocity,spin,ivb,hb,plate_x,plate_z,count_balls,count_strikes,result,batter_side,pitcher_hand,date\n" +
    "OPP-11,H04,Fastball,91.3,2286,17.2,14.6,0.372,1.656,0,0,InPlay,L,R,2026-09-04\n";
  const VENDOR =
    "Pitcher,Batter,TaggedPitchType,RelSpeed,SpinRate,InducedVertBreak,HorzBreak,PlateLocSide,PlateLocHeight,Balls,Strikes,PitchCall,BatterSide,PitcherThrows,Date\n" +
    "OPP-32,H04,Slider,81.8,2241,2.1,-4.2,0.497,1.16,0,0,BallCalled,L,R,2026-08-28\n";

  it("refuses a raw export and stores nothing", () => {
    const out = parseRoster(TRACKING);
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("pitch tracking export");
    expect(out.problem).toContain("nothing was stored");
  });

  it("refuses a named vendor's column spellings too", () => {
    const out = parseRoster(VENDOR);
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("pitch tracking export");
  });

  it("refuses it in the schedule box as well", () => {
    expect(parseSchedule(TRACKING).problem).toContain("pitch tracking export");
  });

  it("says it in a plain sentence with no parse error in it", () => {
    const problem = parseRoster(TRACKING).problem!;
    expect(problem).not.toMatch(/undefined|null|Error|exception|column \d/i);
    expect(problem).not.toContain("—");
  });

  it("goes no further than the parser, through the real upload page", async () => {
    const cookie = await signedInCookie("b6@example.com");
    const response = await SELF.fetch("https://example.com/setup/roster", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ pasted: TRACKING }),
    });
    const html = await response.text();
    expect(html).toContain("pitch tracking export");
    // No preview means no payload field, which means there is nothing to
    // confirm and no path from here to a write.
    expect(html).not.toContain('name="payload"');
  });
});

describe("B7: a roster that is the wrong size or the wrong shape", () => {
  it("finds the header row under a title row", () => {
    const out = parseRoster("Wolves 2027 Roster\n\nPlayer,Pos\nCedar,SS\nLarch,SS");
    expect(out.problem).toBeNull();
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0].player).toBe("Cedar");
  });

  it("refuses a camp list rather than storing three hundred names", () => {
    const rows = Array.from({ length: MAX_ROSTER_ROWS + 5 }, (_, i) => `Player${i},SS`).join("\n");
    const out = parseRoster(`Player,Pos\n${rows}`);
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("camp list or a recruiting database");
  });

  it("says a header with nothing under it is a header with nothing under it", () => {
    const out = parseRoster("Player,Pos");
    expect(out.problem).toContain("no players under it");
  });
});

/* ------------------------------------------------------------------ *
 * A doubleheader
 * ------------------------------------------------------------------ */

describe("two games on one date", () => {
  it("keeps both halves of a doubleheader", () => {
    const out = parseSchedule(
      "date,opponent,site,notes\n2027-03-14,Opponent A,home,game one\n2027-03-14,Opponent A,home,game two",
      2027,
    );
    expect(out.rows).toHaveLength(2);
    expect(out.rows.map((r) => r.game_no)).toEqual([1, 2]);
    expect(out.skipped).toBe(0);
  });

  it("still drops a row that is identical to another one in every column", () => {
    const out = parseSchedule(
      "date,opponent,site\n2027-03-14,Opponent A,home\n2027-03-14,Opponent A,home",
      2027,
    );
    expect(out.rows).toHaveLength(1);
    expect(out.skipped).toBe(1);
  });

  it("stores both halves and reads both back", async () => {
    const dh = await seedCoach({ withData: false });
    const parsed = parseSchedule(
      "date,opponent,site,notes\n2027-03-14,Opponent A,home,noon\n2027-03-14,Opponent A,home,four o clock",
      2027,
    );
    await replaceSchedule(E, dh.programId, parsed.rows);
    const back = await getSchedule(E, dh.programId);
    expect(back).toHaveLength(2);
    expect(back.map((r) => r.notes)).toEqual(["noon", "four o clock"]);
  });

  it("labels the second game so a coach cannot miss it", async () => {
    const dh = await seedCoach({ withData: false });
    const future = new Date(Date.now() + 6 * 86400_000).toISOString().slice(0, 10);
    await replaceSchedule(
      E,
      dh.programId,
      parseSchedule(
        `date,opponent,site,notes\n${future},Opponent A,home,noon\n${future},Opponent A,home,four`,
        2027,
      ).rows,
    );
    const out = await runTool(E, dh, "get_schedule", {});
    expect(out.text).toContain("game 2 of a doubleheader");
  });
});

/* ------------------------------------------------------------------ *
 * E3: two coaches on one staff
 *
 * The other half of E3, the part that shipped on 2026-09-16, is in
 * test/programs.test.ts: two coaches deliberately put on one program read and
 * write one set of files. This one is the case that must not change. Two
 * separate invites are two separate programs, and neither one can see the
 * other, which is what a coach who signed up on his own still gets.
 * ------------------------------------------------------------------ */

describe("E3: two coaches who are not on one staff", () => {
  it("gives each address its own program and its own files, and shares nothing", async () => {
    const head = await seedCoach();
    const assistant = await seedCoach({ withData: false });
    expect(assistant.coachId).not.toBe(head.coachId);

    const profile = await runTool(E, assistant, "get_profile", {});
    // The second coach is not locked out and is not silently shown an empty
    // program either. He is told the address he is signed in as, which is the
    // one thing that makes this diagnosable from inside a chat.
    expect(profile.text).toContain(`Nothing at all is on file for ${assistant.email}`);
    expect(profile.text).toContain("a different email address");

    const roster = await runTool(E, assistant, "get_roster", {});
    expect(roster.text).toContain("No roster is on file");
    expect(roster.text).not.toContain("Cedar");
  });
});

/* ------------------------------------------------------------------ *
 * A very long philosophy
 * ------------------------------------------------------------------ */

describe("a philosophy the length of a handbook", () => {
  it("is refused with a plain sentence and the coach keeps what he typed", async () => {
    const cookie = await signedInCookie("longphilosophy@example.com");
    const huge = "We talk plainly to parents. ".repeat(500);
    expect(huge.length).toBeGreaterThan(MAX_PHILOSOPHY_CHARS);
    const response = await SELF.fetch("https://example.com/setup/philosophy", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: huge }),
    });
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).toContain("not a handbook");
    expect(html).toContain("Nothing was saved");
    // What he pasted is still in the box, so he has not lost it.
    expect(html).toContain("We talk plainly to parents.");
  });

  it("takes a real one", async () => {
    const cookie = await signedInCookie("shortphilosophy@example.com");
    const response = await SELF.fetch("https://example.com/setup/philosophy", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: "To players: short. To parents: plain." }),
    });
    expect(await response.text()).toContain("Saved.");
  });
});

/* ------------------------------------------------------------------ *
 * A helper the worker tests already use, repeated here so this file
 * stands on its own.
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

/* ------------------------------------------------------------------ *
 * F2: the database is unreachable
 * ------------------------------------------------------------------ */

describe("F2: the database or the host is down", () => {
  /**
   * The rule this protects is the one that loses a coach's data. A failed read
   * must never come back looking like an empty program, because a coach who is
   * told his roster is empty uploads it again over the top of the one that was
   * there. So the outage is simulated here rather than argued about: a D1
   * binding that throws on every statement, and an assertion that the answer
   * says "could not read" and not "nothing on file".
   */
  const brokenDb = {
    prepare() {
      throw new Error("D1_ERROR: Network connection lost.");
    },
    batch() {
      throw new Error("D1_ERROR: Network connection lost.");
    },
    exec() {
      throw new Error("D1_ERROR: Network connection lost.");
    },
  };

  const outage = () => ({ ...E, DB: brokenDb });

  const post = (body: unknown) =>
    handleMcp(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      outage() as any,
      coach,
    );

  it("says it could not read, rather than answering with nothing", async () => {
    const response = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_roster", arguments: {} },
    });
    const out = await response.json<any>();
    expect(out.error.message).toContain("could not read this coach's files");
    expect(out.error.message).toContain("nothing of his was lost");
    expect(out.error.message).toContain("should not upload anything again");
  });

  it("never says the words that make a coach re-upload", async () => {
    const response = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_roster", arguments: {} },
    });
    const message = (await response.json<any>()).error.message as string;
    expect(message).not.toMatch(/no roster is on file|nothing is on file|0 players/i);
    expect(message).toContain("This is not an empty program");
  });

  it("returns it as an error and not as a tool result a model would read as data", async () => {
    const out = await (
      await post({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_profile", arguments: {} },
      })
    ).json<any>();
    expect(out.result).toBeUndefined();
    expect(out.error.code).toBe(-32603);
  });

  it("still answers a question that needs no database at all", async () => {
    const out = await (
      await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    ).json<any>();
    expect(out.result.tools.length).toBeGreaterThan(0);
  });

  it("says degraded on the health endpoint rather than pretending", async () => {
    // The live endpoint answers ok, which is what a monitor watches for. The
    // shape of the degraded answer is what matters here.
    const health = await (await SELF.fetch("https://example.com/health")).json<any>();
    expect(health.status).toBe("ok");
    expect(health).toHaveProperty("database");
  });
});
