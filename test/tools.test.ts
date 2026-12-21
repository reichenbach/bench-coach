/**
 * Every tool, against a real local D1 with a real seeded coach.
 *
 * What these prove is not that the code runs. It is that the promises hold:
 * a number never arrives without a fact id and an n, an empty answer is a
 * plain sentence and not a guess, a draft is never sent, an injury sentence is
 * never written down, and a fabricated number is caught.
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import { getRoster, servedNumbers } from "../src/db";
import { readResource, runTool, PROMPTS_BY_NAME, TOOLS } from "../src/tools";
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

describe("the whole tool list", () => {
  it("is exactly what the plan asked for", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(
      [
        "check_numbers",
        "delete_my_data",
        "draft_message",
        "get_profile",
        "get_roster",
        "get_schedule",
        "lineup_notes",
        "next_opponent",
        "opponent_facts",
        "query_roster",
        "who_can_cover",
      ].sort(),
    );
  });

  it("tells the model to cite fact ids and to run check_numbers", () => {
    for (const name of ["opponent_facts", "lineup_notes"]) {
      const tool = TOOLS.find((t) => t.name === name)!;
      expect(tool.description).toContain("fact id");
      expect(tool.description).toContain("check_numbers");
    }
  });

  it("has no emdash in anything a coach could read", () => {
    for (const tool of TOOLS) {
      expect(tool.description).not.toContain("—");
      expect(tool.title).not.toContain("—");
    }
  });

  it("gives every tool an object schema a client can render", () => {
    for (const tool of TOOLS) {
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    }
  });
});

describe("get_profile", () => {
  it("counts what is on file and carries an n on every number", async () => {
    const out = await call(coach, "get_profile");
    expect(out.text).toContain("[p1] Players on the roster: 20 (n=20)");
    expect(out.text).toContain("[p2] Games on the schedule: 7 (n=7)");
    expect(out.text).toContain("Opponent A");
    expect(out.text).toContain("Messaging philosophy: on file");
  });

  it("says plainly when a coach has nothing yet", async () => {
    const out = await call(bare, "get_profile");
    expect(out.text).toContain("[p1] Players on the roster: 0 (n=0)");
    expect(out.text).toContain("No opponent scouting facts are on file yet");
  });
});

describe("get_roster", () => {
  it("returns every player and says positions are reps and not a depth chart", async () => {
    const out = await call(coach, "get_roster");
    expect(out.text).toContain("[r1] Players on file: 20 (n=20)");
    expect(out.text).toContain("not a depth chart");
    expect(out.text).toContain("Cedar");
  });

  it("points an empty roster at the upload page instead of guessing", async () => {
    const out = await call(bare, "get_roster");
    expect(out.text).toContain("No roster is on file");
    expect(out.text).toContain("/setup/roster");
  });
});

describe("query_roster", () => {
  it("matches a position anywhere in the list of reps", async () => {
    const out = await call(coach, "query_roster", { position: "SS" });
    expect(out.text).toContain("Cedar");
    expect(out.text).toContain("Larch");
    expect(out.text).toMatch(/Players matching position SS: 6 of 20/);
  });

  it("combines filters with and", async () => {
    const out = await call(coach, "query_roster", { position: "C", bats: "S" });
    expect(out.text).toContain("Alder");
    expect(out.text).toContain("Katsura");
    expect(out.text).not.toContain("Redbud");
  });

  it("says nothing matched rather than naming somebody who is not there", async () => {
    const out = await call(coach, "query_roster", { position: "DH", bats: "L" });
    expect(out.text).toContain("No player on file matches");
    expect(out.text).toContain("Say that nothing matched");
  });

  it("cannot be steered into another coach's data", async () => {
    const out = await call(bare, "query_roster", { position: "SS" });
    expect(out.text).toContain("No player on file matches");
    expect(out.text).not.toContain("Cedar");
  });
});

describe("get_schedule and next_opponent", () => {
  it("returns games in date order with an n", async () => {
    const out = await call(coach, "get_schedule", { limit: 3 });
    expect(out.text).toContain("[s1] Games on file: 7 (n=7)");
    expect(out.text).toContain("Opponent A");
  });

  it("finds the next opponent and says which pitchers have facts", async () => {
    const out = await call(coach, "next_opponent");
    expect(out.text).toContain("Next opponent: Opponent A");
    // The weekday rides along with every date now, so an off by one is
    // visible to a coach reading the answer. Issue E5.
    expect(out.text).toMatch(
      /\[n1\] First game: \d{4}-\d{2}-\d{2} \((Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day\), 3 days out/,
    );
    expect(out.text).toContain("OPP-11");
    expect(out.text).toContain("OPP-24");
  });

  it("says there is no schedule rather than inventing one", async () => {
    const out = await call(bare, "next_opponent");
    expect(out.text).toContain("No schedule is on file");
  });
});

describe("opponent_facts", () => {
  it("puts a fact id and an n on every single number", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "Opponent A" });
    expect(out.text).toContain("[f1] Fastball usage overall: 54.2 (n=308)");
    expect(out.text).toContain("[f53] Fastball usage overall: 61.9 (n=307)");
    expect(out.text).toContain("source public play by play, sample");
    for (const line of out.text.split("\n").filter((l) => l.startsWith("["))) {
      expect(line).toMatch(/\(n=\d+\)/);
    }
  });

  it("narrows to one pitcher", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "Opponent A", pitcher: "OPP-24" });
    expect(out.text).toContain("OPP-24");
    expect(out.text).not.toContain("[f1]");
  });

  it("is not case sensitive about the opponent, because a coach types fast", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "opponent a" });
    expect(out.text).toContain("[f1]");
  });

  it("refuses to describe an opponent it has nothing on", async () => {
    const out = await call(coach, "opponent_facts", { opponent: "Opponent Z" });
    expect(out.text).toContain("No facts are on file for Opponent Z");
    expect(out.text).toContain("rather than describing them from general knowledge");
    // Issue C3: a team not on the schedule is told apart from a team on the
    // schedule that simply has no scouting built yet.
    expect(out.text).toContain("is not on this coach's schedule at all");
    expect(out.text).toContain("Opponent A, Opponent B, Opponent C");
  });
});

describe("who_can_cover", () => {
  it("lists reps taken and refuses to rank them", async () => {
    const out = await call(coach, "who_can_cover", { position: "SS" });
    expect(out.text).toContain("[w1] Players who have taken reps at SS: 6 of 20 on the roster (n=20)");
    expect(out.text).toContain("Larch");
    expect(out.text).toContain("The staff decides the order");
    expect(out.text).toContain("not a depth chart");
  });

  it("separates the players listed there first from the rest", async () => {
    const out = await call(coach, "who_can_cover", { position: "3B" });
    expect(out.text).toContain("Listed there first: Elm, Oak.");
    expect(out.text).toContain("Has also taken reps there:");
  });

  it("says nobody rather than suggesting somebody", async () => {
    const out = await call(coach, "who_can_cover", { position: "P" });
    expect(out.text).toContain("Nobody on this roster is listed at P");
    expect(out.text).toContain("do not suggest somebody who is not listed");
  });
});

describe("lineup_notes", () => {
  it("shows the facts next to the handedness split, and refuses to write a lineup", async () => {
    const out = await call(coach, "lineup_notes", { opponent: "Opponent A", pitcher: "OPP-11" });
    expect(out.text).toContain("[f1] Fastball usage overall: 54.2 (n=308)");
    expect(out.text).toContain("[l1] Left handed: 1 (n=20)");
    expect(out.text).toContain("[l2] Right handed: 14 (n=20)");
    expect(out.text).toContain("[l3] Switch: 5 (n=20)");
    expect(out.text).toContain("It is not a lineup, and Bench Coach does not write one");
  });

  it("still says there is nothing on file for an unknown pitcher", async () => {
    const out = await call(coach, "lineup_notes", { opponent: "Opponent A", pitcher: "OPP-99" });
    expect(out.text).toContain("No facts are on file for OPP-99");
    expect(out.text).toContain("do not describe how he pitches");
  });
});

describe("draft_message", () => {
  it("wraps the draft in the words that say it was not sent", async () => {
    const out = await call(coach, "draft_message", {
      kind: "parents",
      points: ["Bus leaves at two.", "Bring your own water."],
    });
    // The wrapper is no longer the first thing in the result: the coach's own
    // rules come first as context, the draft sits in the middle, and the last
    // line is the one that says nobody sent it. That order is deliberate and
    // the coach simulation is why. See the comment in draft_message.
    expect(out.text).toContain(
      "DRAFT FOR COACH REVIEW. Not sent, and nothing here can send it. The coach sends it himself or it does not go.",
    );
    expect(out.text.trimEnd().endsWith("do not say that it went out.")).toBe(true);
    expect(out.text).toContain("- Bus leaves at two.");
    expect(out.text).toContain("call the coach directly");
    expect(out.text).toContain("It goes nowhere until a coach takes it there himself");
  });

  it("writes the draft to the review queue", async () => {
    await call(coach, "draft_message", { kind: "staff", points: ["Bus at two."] });
    const row = await E.DB.prepare(
      "SELECT draft FROM review_queue WHERE coach_id = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(coach.coachId)
      .first();
    expect(row.draft).toContain("DRAFT FOR COACH REVIEW");
  });

  it("uses the coach's own philosophy and hands it back with the draft", async () => {
    const out = await call(coach, "draft_message", { kind: "players", points: ["One thing today."] });
    expect(out.text).toContain("To players: short.");
  });

  it("refuses an empty draft rather than inventing the points", async () => {
    const out = await call(coach, "draft_message", { kind: "parents", points: [] });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Nothing is invented at this step");
  });
});

describe("the retention rule", () => {
  it("answers an injury draft and stores nothing", async () => {
    const before = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM review_queue WHERE coach_id = ?",
    )
      .bind(coach.coachId)
      .first();
    const out = await call(coach, "draft_message", {
      kind: "staff",
      points: ["Our shortstop is hurt, keep it verbal."],
    });
    expect(out.notStored).toBe(true);
    expect(out.text).toContain("not written down here");
    expect(out.text).toContain("was not written to the review queue");
    const after = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM review_queue WHERE coach_id = ?",
    )
      .bind(coach.coachId)
      .first();
    expect(after.c).toBe(before.c);
  });

  it("catches every word on the list", async () => {
    for (const word of [
      "he is injured",
      "he got hurt",
      "possible concussion",
      "an eligibility question",
      "academic issue",
      "he is suspended",
    ]) {
      const out = await call(coach, "draft_message", { kind: "staff", points: [word] });
      expect(out.notStored, word).toBe(true);
    }
  });

  it("leaves an ordinary draft alone", async () => {
    const out = await call(coach, "draft_message", { kind: "staff", points: ["Bus at two."] });
    expect(out.notStored).toBeFalsy();
  });
});

describe("check_numbers", () => {
  it("passes a number that a tool actually served", async () => {
    await call(coach, "opponent_facts", { opponent: "Opponent A" });
    const out = await call(coach, "check_numbers", {
      text: "OPP-11 throws the fastball 54.2 percent of the time [f1], on 308 pitches.",
    });
    expect(out.text.startsWith("PASS")).toBe(true);
  });

  it("catches a number nobody served", async () => {
    await call(coach, "opponent_facts", { opponent: "Opponent A" });
    const out = await call(coach, "check_numbers", {
      text: "OPP-11 throws the fastball 91.7 percent of the time [f1].",
    });
    expect(out.text.startsWith("FAIL")).toBe(true);
    expect(out.text).toContain("91.7");
  });

  it("does not treat a pitcher id, a date or a count as a claim", async () => {
    await call(coach, "opponent_facts", { opponent: "Opponent A" });
    const out = await call(coach, "check_numbers", {
      text: "OPP-24 goes 1-2 on 2026-09-11 and sits fastball 61.9 percent [f53].",
    });
    expect(out.text.startsWith("PASS")).toBe(true);
  });

  it("passes text with no number in it", async () => {
    const out = await call(coach, "check_numbers", { text: "Nothing is on file for them." });
    expect(out.text.startsWith("PASS")).toBe(true);
    expect(out.text).toContain("no number in that text");
  });

  it("fails a number when no tool has served this coach anything", async () => {
    const out = await call(bare, "check_numbers", { text: "They sit 54.2 percent fastball." });
    expect(out.text.startsWith("FAIL")).toBe(true);
    expect(out.text).toContain("do not appear in any tool result");
  });

  it("checks against what was served and not against a shared pool", async () => {
    const other = await seedCoach({ withData: false });
    const out = await call(other, "check_numbers", { text: "They sit 54.2 percent fastball [f1]." });
    expect(out.text.startsWith("FAIL")).toBe(true);
  });
});

describe("what gets recorded as served", () => {
  it("records values and sample sizes so check_numbers can see them", async () => {
    const fresh = await seedCoach();
    await runTool(E, fresh, "opponent_facts", { opponent: "Opponent A" });
    const served = await servedNumbers(E, fresh.coachId);
    const values = served.map((s) => s.value);
    expect(values).toContain(54.2);
    expect(values).toContain(308);
  });

  it("records nothing when the retention rule fired", async () => {
    const fresh = await seedCoach();
    await runTool(E, fresh, "draft_message", { kind: "staff", points: ["He is hurt."] });
    expect(await servedNumbers(E, fresh.coachId)).toHaveLength(0);
  });
});

describe("delete_my_data", () => {
  it("does nothing without the exact word", async () => {
    const victim = await seedCoach();
    const out = await runTool(E, victim, "delete_my_data", { confirm: "yes" });
    expect(out.isError).toBe(true);
    expect(await getRoster(E, victim.programId)).toHaveLength(20);
  });

  it("removes everything and retires the account", async () => {
    const victim = await seedCoach();
    const out = await runTool(E, victim, "delete_my_data", { confirm: "DELETE" });
    expect(out.text).toContain("Deleted.");
    expect(out.text).toContain("20 roster rows");
    expect(await getRoster(E, victim.programId)).toHaveLength(0);
    const row = await E.DB.prepare("SELECT deleted_at FROM coaches WHERE id = ?")
      .bind(victim.coachId)
      .first();
    expect(row.deleted_at).toBeTruthy();
  });
});

describe("resources", () => {
  it("serves the coach's philosophy", async () => {
    const found = await readResource(E, coach, "benchcoach://philosophy");
    expect(found?.mimeType).toBe("text/markdown");
    expect(found?.text).toContain("To players: short.");
  });

  it("says so plainly when there is no philosophy yet", async () => {
    const found = await readResource(E, bare, "benchcoach://philosophy");
    expect(found?.text).toContain("No messaging philosophy is on file");
  });

  it("serves the roster as CSV that survives a comma in a note", async () => {
    const found = await readResource(E, coach, "benchcoach://roster.csv");
    expect(found?.mimeType).toBe("text/csv");
    expect(found?.text.split("\n")[0]).toBe("player,positions,bats,throws,notes");
    expect(found?.text).toContain('"freshman, limited reps"');
    expect(found?.text.trim().split("\n")).toHaveLength(21);
  });

  it("returns nothing for a uri it does not have", async () => {
    expect(await readResource(E, coach, "benchcoach://nope")).toBeNull();
  });
});

describe("prompts", () => {
  it("has the three the plan asked for", () => {
    expect([...PROMPTS_BY_NAME.keys()].sort()).toEqual(["parent_note", "roster_change", "series_prep"]);
  });

  it("series prep tells the model the order and forbids filling gaps", () => {
    const text = PROMPTS_BY_NAME.get("series_prep")!.build({});
    expect(text).toContain("check_numbers");
    expect(text).toContain("Do not fill the gap from general knowledge");
    expect(text).toContain("Do not write me a lineup");
  });

  it("roster change refuses a depth chart and keeps injuries out of writing", () => {
    const text = PROMPTS_BY_NAME.get("roster_change")!.build({ position: "SS" });
    expect(text).toContain("SS is open");
    expect(text).toContain("do not write a depth chart");
    expect(text).toContain("Do not write down anything about why a player is out");
  });

  it("parent note says nothing is sent", () => {
    const text = PROMPTS_BY_NAME.get("parent_note")!.build({ points: "Bus at two." });
    expect(text).toContain("Bus at two.");
    expect(text).toContain("Nothing here sends anything");
  });
});

describe("an unknown tool", () => {
  it("says so rather than throwing", async () => {
    const out = await call(coach, "send_email", { to: "somebody" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("There is no tool called send_email");
  });
});
