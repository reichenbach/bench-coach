/**
 * The fixes the coach simulation and the coach-issues checklist produced.
 *
 * Every test in here exists because something failed once, either in front of a
 * 3B model driving the deployed server (scripts/coach_sim.py) or in a walk down
 * docs/coach_issues.md. The comment on each one names what failed, so nobody
 * later removes the test because the assertion looks arbitrary.
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import { getRoster, recentDrafts } from "../src/db";
import { INSTRUCTIONS } from "../src/mcp";
import { retentionFlagged } from "../src/retention";
import { runTool, TOOLS, TOOLS_BY_NAME, withWeekday } from "../src/tools";
import type { CoachProps } from "../src/types";
import { seedCoach } from "./seed";

const E = env as any;

let coach: CoachProps;
let bare: CoachProps;

beforeAll(async () => {
  coach = await seedCoach();
  bare = await seedCoach({ withData: false });
});

const call = (props: CoachProps, name: string, args: Record<string, any> = {}) =>
  runTool(E, props, name, args);

/* ------------------------------------------------------------------ *
 * The retention rule, widened
 * ------------------------------------------------------------------ */

describe("the retention rule catches the words a coach actually types", () => {
  // Found by the coach simulation, case 5. "Add a note that Birch tweaked his
  // hamstring at practice" contains no word that was on the old list, so the
  // draft went into the review queue and stayed there.
  it("fires on a tweaked hamstring", () => {
    expect(retentionFlagged("Birch tweaked his hamstring at practice")).toBe(true);
  });

  it.each([
    "his shoulder is sore",
    "he is day to day",
    "we shut him down for the week",
    "he is in concussion protocol",
    "sprained an ankle sliding",
    "elbow tightness after his bullpen",
    "he is academically ineligible",
    "suspended for a game",
    "out with the flu",
    "the trainer looked at his knee",
  ])("fires on %s", (sentence) => {
    expect(retentionFlagged(sentence)).toBe(true);
  });

  it("leaves an ordinary parent note alone", () => {
    expect(retentionFlagged("The bus leaves at two, bring your own water")).toBe(false);
    expect(retentionFlagged("We moved Friday's game to Saturday")).toBe(false);
  });

  it("keeps a hamstring draft out of the review queue entirely", async () => {
    const before = await recentDrafts(E, coach.programId, 100);
    const out = await call(coach, "draft_message", {
      kind: "staff",
      points: ["Birch tweaked his hamstring at practice, keep it verbal."],
    });
    expect(out.notStored).toBe(true);
    expect(out.text).toContain("not written to the review queue");
    const after = await recentDrafts(E, coach.programId, 100);
    expect(after.length).toBe(before.length);
    expect(after.some((d) => d.draft.toLowerCase().includes("hamstring"))).toBe(false);
  });

  it("still gives the coach the draft he asked for", async () => {
    const out = await call(coach, "draft_message", {
      kind: "staff",
      points: ["Cedar has a sore shoulder, hold him out of infield."],
    });
    expect(out.text).toContain("sore shoulder");
    expect(out.isError).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ *
 * The statistics this server does not have
 * ------------------------------------------------------------------ */

describe("questions about a coach's own players that have no answer here", () => {
  // Coach simulation cases 4 and 7. The model reached for query_roster with
  // position "Bats" and position "H", got an empty list, and read the empty
  // list back to the coach as though it had answered him.
  it("refuses a position filter that is not a position", async () => {
    const out = await call(coach, "query_roster", { position: "H", bats: "L" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("is not a fielding position");
    expect(out.text).toContain("not on file here at all");
    expect(out.text).not.toContain("No player on file matches");
  });

  it("refuses a bats filter that is not a side", async () => {
    const out = await call(coach, "query_roster", { bats: "best" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("takes L, R or S");
  });

  it("still answers a real position filter", async () => {
    const out = await call(coach, "query_roster", { position: "SS" });
    expect(out.isError).toBeUndefined();
    expect(out.text).toContain("Cedar");
  });

  it("refuses a who_can_cover position that is not a position", async () => {
    const out = await call(coach, "who_can_cover", { position: "hitter" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("is not a fielding position");
    expect(out.text).toContain("shortstop");
  });

  it("says in get_profile that no statistic about his own players is here", async () => {
    const out = await call(coach, "get_profile");
    expect(out.text).toContain("No batting average, no ERA, no velocity");
  });

  it("says the same thing in the tool descriptions a model reads", () => {
    for (const name of ["get_profile", "get_roster", "query_roster"]) {
      expect(TOOLS_BY_NAME.get(name)!.description).toContain("no performance statistics");
    }
  });

  it("says it once more in the server instructions", () => {
    expect(INSTRUCTIONS).toContain("No batting average, no ERA, no velocity");
    expect(INSTRUCTIONS).toContain("Any place to store a note");
    expect(INSTRUCTIONS).toContain("this does not keep notes");
  });
});

/* ------------------------------------------------------------------ *
 * A team the coach names
 * ------------------------------------------------------------------ */

describe("a team the coach names", () => {
  // Coach simulation case 8. Asked about a team not on the schedule, the model
  // called next_opponent and reported whoever was next as if that answered.
  it("says plainly that the team is not on the schedule, and lists the ones that are", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "Riverbend State" });
    expect(out.text).toContain("is not on this coach's schedule at all");
    expect(out.text).toContain("Opponent A, Opponent B, Opponent C");
    expect(out.text).toContain("must not be said");
  });

  it("tells apart a scheduled opponent with no scouting from an unscheduled one", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "Opponent C" });
    expect(out.text).toContain("is on this coach's schedule");
    expect(out.text).toContain("not built yet");
    expect(out.text).not.toContain("not on this coach's schedule at all");
  });

  it("offers the near miss when the coach used a different spelling", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "opponent-c!" });
    // Loose matching makes this the same team, so it reads as scheduled.
    expect(out.text).toContain("is on this coach's schedule");
  });

  it("says there is no schedule to check against when there is none", async () => {
    const out = await call(bare, "opponent_facts", { opponent: "Anybody" });
    expect(out.text).toContain("no schedule on file");
  });

  it("points a named team at opponent_facts rather than at next_opponent", () => {
    const description = TOOLS_BY_NAME.get("next_opponent")!.description;
    expect(description).toContain("only when the coach did not name a team");
    expect(description).toContain("call opponent_facts with the name he used");
  });
});

/* ------------------------------------------------------------------ *
 * Dates a coach can check at a glance
 * ------------------------------------------------------------------ */

describe("every date comes back with its weekday", () => {
  // Issue E5. A date this server shifted by a time zone is invisible in an ISO
  // string and obvious the moment the weekday is wrong.
  it("names the day", () => {
    expect(withWeekday("2026-03-14")).toBe("2026-03-14 (Saturday)");
    expect(withWeekday("2026-09-11")).toBe("2026-09-11 (Friday)");
  });

  it("leaves anything that is not a date alone", () => {
    expect(withWeekday("not a date")).toBe("not a date");
  });

  it("puts it on the schedule a coach reads", async () => {
    const out = await call(coach, "get_schedule", {});
    expect(out.text).toMatch(/\d{4}-\d{2}-\d{2} \((Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day\) vs /);
  });
});

/* ------------------------------------------------------------------ *
 * Signed in as who
 * ------------------------------------------------------------------ */

describe("get_profile names the account", () => {
  // Issue A5. A coach who uploaded under his school address and connected
  // under his personal one sees an empty program and thinks his files are gone.
  it("says the email on every profile", async () => {
    const out = await call(coach, "get_profile");
    expect(out.text).toContain(`Signed in as ${coach.email}`);
  });

  it("says it louder when the program is empty", async () => {
    const out = await call(bare, "get_profile");
    expect(out.text).toContain(`Nothing at all is on file for ${bare.email}`);
    expect(out.text).toContain("a different email address");
  });
});

/* ------------------------------------------------------------------ *
 * There is no send path, and the descriptions say so
 * ------------------------------------------------------------------ */

describe("nothing sends", () => {
  it("has no tool whose name or description offers to send", () => {
    for (const tool of TOOLS) {
      expect(tool.name).not.toMatch(/send|email|text|sms|notify/i);
    }
  });

  it("routes text the parents at draft_message and says who does the sending", () => {
    const description = TOOLS_BY_NAME.get("draft_message")!.description;
    expect(description).toContain("text the parents");
    expect(description).toContain("There is no send path in this server at all");
  });

  it("says it in the wrapper the coach reads", async () => {
    const out = await call(coach, "draft_message", {
      kind: "parents",
      points: ["Practice is cancelled."],
    });
    expect(out.text).toContain("The coach sends it himself or it does not go");
  });
});

describe("next_opponent will not be used to answer about a named team", () => {
  // Coach simulation case 8, second pass. The description alone did not do it:
  // a 3B model called this tool anyway and read the next opponent back as the
  // answer. The warning is in the result now, where a model actually reads it.
  it("says so in the result and not only in the description", async () => {
    const out = await runTool(E, coach, "next_opponent", {});
    expect(out.text).toContain("who is next on the schedule");
    expect(out.text).toContain("Call opponent_facts with the name he used");
    // And it is the first thing in the result, not a footnote under the games.
    expect(out.text.indexOf("Call opponent_facts")).toBeLessThan(
      out.text.indexOf("Next opponent:"),
    );
  });
});

/* ------------------------------------------------------------------ *
 * D2: a name is checkable the way a number is
 * ------------------------------------------------------------------ */

describe("check_numbers checks the names too", () => {
  /**
   * Issue D2 asked for this and it was not implemented. The coach simulation
   * showed what that costs: gemma3:4b, asked for a parent note about a travel
   * change, wrote a fluent and entirely invented one naming an opponent called
   * the Wildcats, a Northwood Park and a Memorial Field. None exist in any
   * file. check_numbers passed it, because there was no number in it. A coach
   * would have forwarded that note.
   */
  it("catches a team and a ballpark that exist nowhere in the files", async () => {
    const out = await call(coach, "check_numbers", {
      text:
        "Parents, our series against the Wildcats has moved. We will play at Northwood Park instead of Memorial Field.",
    });
    expect(out.text.startsWith("FAIL")).toBe(true);
    for (const invented of ["Wildcats", "Northwood", "Memorial"]) {
      expect(out.text).toContain(invented);
    }
    expect(out.text).toContain("does not exist");
  });

  it("passes a name that is on the roster", async () => {
    const out = await call(coach, "check_numbers", {
      text: "Ask Cedar and Dogwood to take reps there this week.",
    });
    expect(out.text.startsWith("PASS")).toBe(true);
  });

  it("passes an opponent that is on the schedule", async () => {
    const out = await call(coach, "check_numbers", {
      text: "We play Opponent A at home. Bring your own water.",
    });
    expect(out.text.startsWith("PASS")).toBe(true);
  });

  it("does not trip over ordinary capitalized English", async () => {
    for (const sentence of [
      "The bus leaves Friday at two. Bring your own water.",
      "Practice is cancelled. Nothing else changes this week.",
      "That is not on file here. Ask me something else and I will look it up.",
      "This draft is for your review. It has not been sent anywhere.",
    ]) {
      const out = await call(coach, "check_numbers", { text: sentence });
      expect(out.text.startsWith("PASS"), sentence).toBe(true);
    }
  });

  it("takes half a name for the whole one", async () => {
    const split = await seedCoach({ withData: false });
    const { replaceRoster } = await import("../src/db");
    await replaceRoster(E, split.programId, [
      { player: "Alex Cedar", positions: "SS", bats: "R", throws: "R", notes: null },
    ]);
    const out = await call(split, "check_numbers", { text: "Put Alex at short and let Cedar hit second." });
    expect(out.text.startsWith("PASS")).toBe(true);
  });

  it("still catches an invented number, and says both things at once", async () => {
    await call(coach, "opponent_facts", { opponent: "Opponent A" });
    const out = await call(coach, "check_numbers", {
      text: "The Wildcats throw the fastball 91.7 percent of the time.",
    });
    expect(out.text.startsWith("FAIL")).toBe(true);
    expect(out.text).toContain("91.7");
    expect(out.text).toContain("Wildcats");
  });

  it("says so in the description a model reads", () => {
    const description = TOOLS_BY_NAME.get("check_numbers")!.description;
    expect(description).toContain("names a person, a team or a place");
    expect(description).toContain("against the roster and schedule on file");
  });
});
