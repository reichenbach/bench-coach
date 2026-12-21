/**
 * GET /admin/stats and POST /admin/invites.
 *
 * Two things are being proved here. That the door is shut: no token, a wrong
 * token, a token without the Bearer scheme and a token of the wrong length all
 * get the same 401, and none of them get a hint. And that the document has the
 * shape the ops console reads, because the console has no database binding and
 * cannot fall back to a query when a key is missing.
 */

import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { queueDraft, writeAudit, recordSignInAttempt, recordServed } from "../src/db";
import { seedCoach } from "./seed";
import type { Env } from "../src/types";

const E = env as unknown as Env & { ADMIN_TOKEN: string };
const admin = { authorization: `Bearer ${E.ADMIN_TOKEN}` };

async function stats(): Promise<any> {
  const response = await SELF.fetch("https://example.com/admin/stats", { headers: admin });
  expect(response.status).toBe(200);
  return response.json<any>();
}

describe("/admin/stats, the door", () => {
  it("refuses with no authorization header at all", async () => {
    const response = await SELF.fetch("https://example.com/admin/stats");
    expect(response.status).toBe(401);
    const body = await response.json<any>();
    expect(body.error).toContain("admin bearer token");
  });

  it("refuses a wrong token of the same length", async () => {
    const wrong = "x".repeat(E.ADMIN_TOKEN.length);
    const response = await SELF.fetch("https://example.com/admin/stats", {
      headers: { authorization: `Bearer ${wrong}` },
    });
    expect(response.status).toBe(401);
  });

  it("refuses the right token without the Bearer scheme", async () => {
    const response = await SELF.fetch("https://example.com/admin/stats", {
      headers: { authorization: E.ADMIN_TOKEN },
    });
    expect(response.status).toBe(401);
  });

  it("refuses a token that is a prefix of the real one", async () => {
    const response = await SELF.fetch("https://example.com/admin/stats", {
      headers: { authorization: `Bearer ${E.ADMIN_TOKEN.slice(0, -1)}` },
    });
    expect(response.status).toBe(401);
  });

  it("is a GET, and does not answer a POST", async () => {
    const response = await SELF.fetch("https://example.com/admin/stats", {
      method: "POST",
      headers: admin,
    });
    expect(response.status).toBe(404);
  });

  it("is never cached, because it is a live number", async () => {
    const response = await SELF.fetch("https://example.com/admin/stats", { headers: admin });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("/admin/stats, the document", () => {
  it("has every section the console renders", async () => {
    const body = await stats();
    expect(Object.keys(body).sort()).toEqual(
      [
        "audit",
        "coaches",
        "generated_at",
        "invites",
        "programs",
        "review_queue",
        "served_numbers",
        "signin_attempts",
        "tables",
      ].sort(),
    );
    expect(body.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(typeof body.coaches.total).toBe("number");
    expect(typeof body.coaches.active).toBe("number");
    expect(typeof body.coaches.deleted).toBe("number");
    expect(Array.isArray(body.coaches.list)).toBe(true);
    expect(typeof body.invites.unused).toBe("number");
    expect(typeof body.invites.used).toBe("number");
    expect(Array.isArray(body.invites.unused_list)).toBe(true);
    expect(typeof body.review_queue.pending).toBe("number");
    expect(Array.isArray(body.review_queue.recent)).toBe(true);
    expect(Array.isArray(body.audit.recent)).toBe(true);
    expect(Array.isArray(body.audit.last_24h.by_tool)).toBe(true);
    expect(Array.isArray(body.audit.last_7d.by_tool)).toBe(true);
    expect(typeof body.served_numbers.rows).toBe("number");
    expect(body.served_numbers.window_hours).toBe(12);
    expect(typeof body.signin_attempts.last_24h).toBe("number");
    expect(body.signin_attempts.window_minutes).toBe(10);
  });

  it("counts every table in the schema", async () => {
    const body = await stats();
    for (const table of [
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
    ]) {
      expect(typeof body.tables[table]).toBe("number");
    }
  });

  it("describes a coach by what he has on file, not by what is in his files", async () => {
    const coach = await seedCoach();
    const body = await stats();
    const row = body.coaches.list.find((c: any) => c.id === coach.coachId);
    expect(row).toBeTruthy();
    expect(row.email).toBe(coach.email);
    expect(row.program_label).toBe("Sample Program");
    expect(row.roster_rows).toBe(20);
    expect(row.schedule_rows).toBe(7);
    expect(row.has_philosophy).toBe(true);
    expect(row.opponents_with_facts).toContain("Opponent A");

    // The whole document, as a string, must not carry a player name, a
    // philosophy sentence or a returning code hash.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("Hawthorn");
    expect(raw).not.toContain("Injury and eligibility details stay verbal");
    expect(raw).not.toContain("sign_in_code_hash");
  });

  it("counts a coach who deleted everything as deleted and drops him from the list", async () => {
    const coach = await seedCoach({ withData: false });
    const before = await stats();
    expect(before.coaches.list.some((c: any) => c.id === coach.coachId)).toBe(true);

    await E.DB.prepare("UPDATE coaches SET deleted_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), coach.coachId)
      .run();

    const after = await stats();
    expect(after.coaches.list.some((c: any) => c.id === coach.coachId)).toBe(false);
    expect(after.coaches.deleted).toBeGreaterThanOrEqual(1);
    expect(after.coaches.total).toBe(after.coaches.active + after.coaches.deleted);
  });

  it("shows a waiting draft by its first eighty characters and no more", async () => {
    const coach = await seedCoach({ withData: false });
    const long = "x".repeat(500);
    await queueDraft(E, coach.programId, coach.coachId, "parents", long);

    const body = await stats();
    const row = body.review_queue.recent.find((r: any) => r.coach === coach.email);
    expect(row).toBeTruthy();
    expect(row.kind).toBe("parents");
    expect(row.preview.length).toBe(80);
    expect(body.review_queue.pending).toBeGreaterThanOrEqual(1);
  });

  it("groups the audit by tool and by whether the call worked", async () => {
    const coach = await seedCoach({ withData: false });
    await writeAudit(E, coach.coachId, coach.programId, "get_roster", true, "ok");
    await writeAudit(E, coach.coachId, coach.programId, "get_roster", true, "ok");
    await writeAudit(E, coach.coachId, coach.programId, "get_roster", false, "boom");

    const body = await stats();
    const row = body.audit.last_24h.by_tool.find((t: any) => t.tool === "get_roster");
    expect(row.ok).toBeGreaterThanOrEqual(2);
    expect(row.not_ok).toBeGreaterThanOrEqual(1);
    expect(row.total).toBe(row.ok + row.not_ok);
    expect(body.audit.last_7d.total).toBeGreaterThanOrEqual(body.audit.last_24h.total);
    expect(body.audit.recent.length).toBeLessThanOrEqual(30);
    expect(body.audit.recent[0].ok).toBe(false);
  });

  it("counts served numbers and sign-in attempts", async () => {
    const coach = await seedCoach({ withData: false });
    await recordServed(E, coach.coachId, [{ value: 12, fact_id: "f1", label: "a number" }]);
    await recordSignInAttempt(E, "someone@example.com", false);

    const body = await stats();
    expect(body.served_numbers.rows).toBeGreaterThanOrEqual(1);
    expect(body.signin_attempts.last_24h).toBeGreaterThanOrEqual(1);
    expect(body.signin_attempts.failed_24h).toBeGreaterThanOrEqual(1);
  });
});

describe("POST /admin/invites", () => {
  it("refuses without the token", async () => {
    const response = await SELF.fetch("https://example.com/admin/invites", { method: "POST" });
    expect(response.status).toBe(401);
  });

  it("creates an invite, returns the code once, and puts the note on it", async () => {
    const before = await stats();
    const response = await SELF.fetch("https://example.com/admin/invites", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify({ note: "a test staff" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json<any>();
    expect(body.invite_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(body.note).toBe("a test staff");

    const after = await stats();
    expect(after.invites.unused).toBe(before.invites.unused + 1);
    expect(after.invites.unused_list.some((i: any) => i.note === "a test staff")).toBe(true);
    // The code is shown once, at creation. The stats document must not be a
    // second way to read it.
    expect(JSON.stringify(after.invites)).not.toContain(body.invite_code);
  });

  it("takes an empty body and still issues a code", async () => {
    const response = await SELF.fetch("https://example.com/admin/invites", {
      method: "POST",
      headers: admin,
    });
    expect(response.status).toBe(200);
    const body = await response.json<any>();
    expect(body.invite_code).toBeTruthy();
    expect(body.note).toBe(null);
  });

  it("still answers on the singular path the handoff documents", async () => {
    const response = await SELF.fetch("https://example.com/admin/invite", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify({ note: "the documented path" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json<any>()).invite_code).toBeTruthy();
  });
});
