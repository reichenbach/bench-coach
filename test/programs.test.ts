/**
 * The shared program: two coaches on one staff, one set of files, and an audit
 * that still says which of them did what.
 *
 * This is issue E3 in docs/coach_issues.md and it was the top of the open list
 * for a week. What it has to prove, in order:
 *
 * 1. Two sign-ins on one program read the same roster, schedule, philosophy and
 *    opponent facts, and a write by one is there for the other.
 * 2. Every audit row and every draft still names the coach who did it. A shared
 *    set of files that cannot say who changed it is worse than two copies.
 * 3. An invite bound to a program joins it. An invite bound to nothing makes a
 *    new one, which is what every invite did before this existed.
 * 4. Deleting one coach of two leaves the staff's files alone and the survivor
 *    working. Deleting the last one takes the program with him.
 * 5. A coach on his own sees exactly what he saw before any of this.
 */

import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
  coachByEmail,
  coachesOnProgram,
  deleteCoachData,
  getPhilosophy,
  getRoster,
  getSchedule,
  programById,
  replaceRoster,
  setPhilosophy,
  upsertFacts,
} from "../src/db";
import { handleMcp } from "../src/mcp";
import { runTool } from "../src/tools";
import { seedCoach, seedColleague } from "./seed";
import type { CoachProps, Env } from "../src/types";

const E = env as unknown as Env & { ADMIN_TOKEN: string };
const admin = { authorization: `Bearer ${E.ADMIN_TOKEN}` };

/** One tools/call through the real transport, as the coach in props. */
async function call(props: CoachProps, name: string, args: Record<string, unknown> = {}) {
  const response = await handleMcp(
    new Request("https://mcp.example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    E,
    props,
  );
  return response.json<any>();
}

async function issueInvite(body: Record<string, unknown>) {
  const response = await SELF.fetch("https://example.com/admin/invites", {
    method: "POST",
    headers: { ...admin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json<any>() };
}

/** Sign in through the real form, the way a coach with a code does. */
async function signIn(email: string, code: string, program: string) {
  const response = await SELF.fetch("https://example.com/setup/signin", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, code, program }),
    redirect: "manual",
  });
  const html = await response.text();
  return { status: response.status, html, cookie: response.headers.get("set-cookie") };
}

/* ------------------------------------------------------------------ *
 * One staff, one set of files
 * ------------------------------------------------------------------ */

describe("two coaches on one program", () => {
  it("read the same roster, schedule, philosophy and opponent facts", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);
    expect(assistant.coachId).not.toBe(head.coachId);
    expect(assistant.programId).toBe(head.programId);

    for (const tool of ["get_roster", "get_schedule"]) {
      const a = await runTool(E, head, tool, {});
      const b = await runTool(E, assistant, tool, {});
      expect(b.text).toBe(a.text);
    }

    // The assistant uploaded nothing. Everything he can read is the head
    // coach's upload, which is the entire point of the feature.
    const roster = await runTool(E, assistant, "get_roster", {});
    expect(roster.text).toContain("Cedar");
    expect(roster.text).not.toContain("No roster is on file");

    const philosophy = await getPhilosophy(E, assistant.programId);
    expect(philosophy).toContain("How this staff communicates");

    const facts = await runTool(E, assistant, "opponent_facts", { opponent: "Opponent A" });
    expect(facts.text).toContain("OPP-11");
    expect(facts.text).toContain("54.2");
  });

  it("sees a write by one of them in the other's answer", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    await replaceRoster(E, assistant.programId, [
      { player: "Sycamore", positions: "SS", bats: "R", throws: "R", notes: "the assistant added him" },
    ]);
    const headSees = await runTool(E, head, "get_roster", {});
    expect(headSees.text).toContain("Sycamore");
    expect(headSees.text).not.toContain("Cedar");

    await setPhilosophy(E, head.programId, "To parents: one paragraph, no numbers.");
    expect(await getPhilosophy(E, assistant.programId)).toBe(
      "To parents: one paragraph, no numbers.",
    );
  });

  it("shares a draft queue, and every draft in it says who asked", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    await runTool(E, assistant, "draft_message", {
      kind: "parents",
      points: ["The bus leaves at two."],
    });
    const row = await E.DB.prepare(
      "SELECT program_id, coach_id FROM review_queue ORDER BY id DESC LIMIT 1",
    ).first<{ program_id: string; coach_id: string }>();
    expect(row!.program_id).toBe(head.programId);
    // Shared queue, and the row still names the assistant rather than the staff.
    expect(row!.coach_id).toBe(assistant.coachId);
  });

  it("names the other coaches, by address, in get_profile", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    const headProfile = await runTool(E, head, "get_profile", {});
    expect(headProfile.text).toContain("This is a shared program");
    expect(headProfile.text).toContain(assistant.email);
    expect(headProfile.text).not.toContain(`${head.email},`);

    const assistantProfile = await runTool(E, assistant, "get_profile", {});
    expect(assistantProfile.text).toContain(head.email);
    expect(assistantProfile.text).toContain(`Signed in as ${assistant.email}`);
  });
});

/* ------------------------------------------------------------------ *
 * Attribution. The whole reason this is not just a shared login.
 * ------------------------------------------------------------------ */

describe("the audit still says which coach", () => {
  it("writes each call against the coach who made it and the program they share", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    await call(head, "get_roster");
    await call(assistant, "get_schedule");

    const { results } = await E.DB.prepare(
      "SELECT coach_id, program_id, tool FROM audit WHERE program_id = ? ORDER BY id DESC LIMIT 2",
    )
      .bind(head.programId)
      .all<{ coach_id: string; program_id: string; tool: string }>();

    const rows = results ?? [];
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.tool === "get_schedule")!.coach_id).toBe(assistant.coachId);
    expect(rows.find((r) => r.tool === "get_roster")!.coach_id).toBe(head.coachId);
    // Both rows filter to the one staff, which is what makes a shared program
    // readable in one place without losing who did what.
    for (const row of rows) expect(row.program_id).toBe(head.programId);
  });
});

/* ------------------------------------------------------------------ *
 * Getting onto a staff: the invite, and only the invite
 * ------------------------------------------------------------------ */

describe("an invite bound to a program", () => {
  it("joins that program instead of creating one", async () => {
    const head = await seedCoach();
    const { body } = await issueInvite({ note: "second coach", program_id: head.programId });
    expect(body.program_id).toBe(head.programId);

    const email = `joiner_${Date.now()}@example.com`;
    const { html } = await signIn(email, body.invite_code, "A Name He Typed");
    expect(html).toContain("Write this code down now");

    const joined = await coachByEmail(E, email);
    expect(joined!.program_id).toBe(head.programId);
    // The program keeps its own label. A staff is not renamed by whoever signs
    // in last, and the label is the one the files were uploaded under.
    expect(joined!.program_label).toBe(head.programLabel);

    const staff = await coachesOnProgram(E, head.programId);
    expect(staff.map((c) => c.id).sort()).toEqual([head.coachId, joined!.id].sort());

    // He walks into a roster he never uploaded.
    const props = {
      coachId: joined!.id,
      programId: joined!.program_id,
      email: joined!.email,
      programLabel: joined!.program_label ?? "",
    };
    expect(await getRoster(E, props.programId)).toHaveLength(20);
    expect((await runTool(E, props, "get_roster", {})).text).toContain("Cedar");
  });

  it("can be named by the colleague's email rather than the program id", async () => {
    const head = await seedCoach();
    const { body } = await issueInvite({ note: "by address", coach_email: head.email });
    expect(body.program_id).toBe(head.programId);
  });

  it("is refused when the program does not exist, rather than quietly making one", async () => {
    const { status, body } = await issueInvite({ note: "bad", program_id: "prog_not_a_real_one" });
    expect(status).toBe(404);
    expect(body.error).toContain("prog_not_a_real_one");
  });

  it("is refused when the coach named is not on file", async () => {
    const { status } = await issueInvite({ coach_email: "nobody@example.com" });
    expect(status).toBe(404);
  });
});

describe("an invite bound to nothing", () => {
  it("still makes a new program, which is what it always did", async () => {
    const { body } = await issueInvite({ note: "a new staff" });
    expect(body.program_id).toBe(null);

    const email = `newstaff_${Date.now()}@example.com`;
    await signIn(email, body.invite_code, "Brand New Program");

    const coach = await coachByEmail(E, email);
    expect(coach!.program_label).toBe("Brand New Program");
    expect(await coachesOnProgram(E, coach!.program_id)).toHaveLength(1);
    // Nothing is on file, because nobody has uploaded anything to this new
    // program. A new staff starts empty, exactly as before.
    expect(await getRoster(E, coach!.program_id)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * Leaving
 * ------------------------------------------------------------------ */

describe("deleting one coach of two", () => {
  it("leaves the staff's files alone and the survivor working", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    const out = await runTool(E, assistant, "delete_my_data", { confirm: "DELETE" });
    expect(out.text).toContain("Account retired");
    expect(out.text).toContain("were not touched");

    // The program and its files are untouched.
    expect(await programById(E, head.programId)).toBeTruthy();
    expect(await getRoster(E, head.programId)).toHaveLength(20);
    expect(await getSchedule(E, head.programId)).toHaveLength(7);
    expect(await getPhilosophy(E, head.programId)).toContain("How this staff communicates");

    // The survivor is still answering, and now reads as alone.
    const profile = await runTool(E, head, "get_profile", {});
    expect(profile.text).toContain("Nobody else is on this program");
    expect(profile.text).not.toContain(assistant.email);
    expect((await runTool(E, head, "get_roster", {})).text).toContain("Cedar");

    // The coach who left is gone.
    expect(await coachByEmail(E, assistant.email)).toBe(null);
    expect(await coachesOnProgram(E, head.programId)).toHaveLength(1);
  });

  it("takes only the leaving coach's drafts, and leaves the survivor's", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);
    await runTool(E, head, "draft_message", { kind: "parents", points: ["Head coach note."] });
    await runTool(E, assistant, "draft_message", { kind: "staff", points: ["Assistant note."] });

    await deleteCoachData(E, assistant.coachId);

    const { results } = await E.DB.prepare(
      "SELECT coach_id FROM review_queue WHERE program_id = ?",
    )
      .bind(head.programId)
      .all<{ coach_id: string }>();
    expect(results!.map((r) => r.coach_id)).toEqual([head.coachId]);
  });
});

describe("deleting the last coach on a program", () => {
  it("takes the program and everything on it", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);
    await deleteCoachData(E, assistant.coachId);

    const counts = await deleteCoachData(E, head.coachId);
    expect(counts.remaining).toBe(0);
    expect(counts.programRemoved).toBe(true);
    expect(counts.roster).toBe(20);
    expect(counts.schedule).toBe(7);

    expect(await programById(E, head.programId)).toBe(null);
    expect(await getRoster(E, head.programId)).toHaveLength(0);
    expect(await getSchedule(E, head.programId)).toHaveLength(0);
    expect(await getPhilosophy(E, head.programId)).toBe(null);
    const facts = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM opponent_facts WHERE program_id = ?",
    )
      .bind(head.programId)
      .first<{ c: number }>();
    expect(facts!.c).toBe(0);
  });

  it("unbinds an invite that pointed at the program, so nobody joins a staff that is gone", async () => {
    const head = await seedCoach({ withData: false });
    const { body } = await issueInvite({ note: "for a staff about to go", program_id: head.programId });
    await deleteCoachData(E, head.coachId);

    const invite = await E.DB.prepare("SELECT program_id FROM invites WHERE code = ?")
      .bind(body.invite_code)
      .first<{ program_id: string | null }>();
    expect(invite!.program_id).toBe(null);
  });
});

/* ------------------------------------------------------------------ *
 * The solo coach, who should notice nothing
 * ------------------------------------------------------------------ */

describe("a coach on his own", () => {
  it("reads his own files and nobody else's, exactly as before", async () => {
    const solo = await seedCoach();
    const stranger = await seedCoach();
    expect(solo.programId).not.toBe(stranger.programId);

    await replaceRoster(E, stranger.programId, [
      { player: "Notmine", positions: "C", bats: "R", throws: "R", notes: null },
    ]);

    const roster = await runTool(E, solo, "get_roster", {});
    expect(roster.text).toContain("Cedar");
    expect(roster.text).not.toContain("Notmine");
    expect(roster.text).not.toContain(stranger.email);
  });

  it("is told he is alone rather than told about a program he cannot see", async () => {
    const solo = await seedCoach();
    const profile = await runTool(E, solo, "get_profile", {});
    expect(profile.text).toContain("Nobody else is on this program");
    expect(profile.text).not.toContain("shared program");
    expect(profile.text).toContain(`Signed in as ${solo.email}`);
    expect(profile.text).toContain("[p1] Players on the roster: 20");
  });

  it("deletes everything when he deletes, because he is the last one out", async () => {
    const solo = await seedCoach();
    const out = await runTool(E, solo, "delete_my_data", { confirm: "DELETE" });
    expect(out.text).toContain("Deleted. Removed 20 roster rows");
    expect(out.text).toContain("last coach on the program");
    expect(await getRoster(E, solo.programId)).toHaveLength(0);
    expect(await programById(E, solo.programId)).toBe(null);
  });

  it("keeps his facts to himself when they were pushed for his address", async () => {
    const solo = await seedCoach();
    const stranger = await seedCoach();
    await upsertFacts(E, [
      {
        opponent: "Opponent Z",
        pitcher: "OPP-99",
        fact_id: "z1",
        label: "Fastball usage overall",
        value: 71.5,
        n: 120,
        coach_email: solo.email,
      },
    ]);
    expect((await runTool(E, solo, "opponent_facts", { opponent: "Opponent Z" })).text).toContain(
      "71.5",
    );
    expect(
      (await runTool(E, stranger, "opponent_facts", { opponent: "Opponent Z" })).text,
    ).toContain("No facts are on file");
  });
});

/* ------------------------------------------------------------------ *
 * The setup pages
 * ------------------------------------------------------------------ */

describe("the setup dashboard", () => {
  it("names the other coach on a shared program and says an upload replaces it for everybody", async () => {
    const head = await seedCoach();
    const email = `dash_${Date.now()}@example.com`;
    const { body } = await issueInvite({ program_id: head.programId });
    const { cookie } = await signIn(email, body.invite_code, "ignored");
    const html = await (
      await SELF.fetch("https://example.com/setup", { headers: { cookie: cookie!.split(";")[0] } })
    ).text();

    expect(html).toContain("Who is on this program");
    expect(html).toContain(head.email);
    expect(html).toContain("replaces what is on file for all of you");
    // He never uploaded anything and the dashboard shows him the staff's files.
    expect(html).toContain("20 players");
  });

  it("tells a solo coach he is on his own and how a second coach would join", async () => {
    const email = `solo_${Date.now()}@example.com`;
    const { body } = await issueInvite({ note: "solo dashboard" });
    const { cookie } = await signIn(email, body.invite_code, "Solo Program");
    const html = await (
      await SELF.fetch("https://example.com/setup", { headers: { cookie: cookie!.split(";")[0] } })
    ).text();

    expect(html).toContain("Just you");
    expect(html).toContain("ask for a code for him");
  });

  it("warns on the delete page that the files stay when somebody else is on the program", async () => {
    const head = await seedCoach();
    const email = `deletepage_${Date.now()}@example.com`;
    const { body } = await issueInvite({ program_id: head.programId });
    const { cookie } = await signIn(email, body.invite_code, "ignored");
    const html = await (
      await SELF.fetch("https://example.com/setup/delete", {
        headers: { cookie: cookie!.split(";")[0] },
      })
    ).text();

    expect(html).toContain("other coach is");
    expect(html).toContain("kept");
    expect(html).toContain(head.email);
  });
});

/* ------------------------------------------------------------------ *
 * The operator's read
 * ------------------------------------------------------------------ */

describe("/admin/stats", () => {
  it("reports each program with its member count and member addresses", async () => {
    const head = await seedCoach();
    const assistant = await seedColleague(head);

    const stats = await (
      await SELF.fetch("https://example.com/admin/stats", { headers: admin })
    ).json<any>();

    const row = stats.programs.list.find((p: any) => p.id === head.programId);
    expect(row).toBeTruthy();
    expect(row.members).toBe(2);
    expect(row.member_emails.sort()).toEqual([head.email, assistant.email].sort());
    expect(row.roster_rows).toBe(20);
    expect(row.schedule_rows).toBe(7);
    expect(row.has_philosophy).toBe(true);
    expect(stats.programs.shared).toBeGreaterThanOrEqual(1);
    expect(stats.tables.programs).toBeGreaterThanOrEqual(1);
    // Every coach row says which staff he is on, so the two lists join up.
    const coachRow = stats.coaches.list.find((c: any) => c.id === assistant.coachId);
    expect(coachRow.program_id).toBe(head.programId);
  });
});
