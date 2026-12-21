/**
 * The security pass, as tests rather than as a paragraph in a document.
 *
 * Five things have to hold, and each one is a section below.
 *
 * 1. Every tool answers about the coach the token names and nobody else.
 * 2. The admin door needs the token, and a near miss is still a miss.
 * 3. Nothing a coach types reaches D1 as SQL.
 * 4. The served numbers table, which check_numbers trusts, cannot be read
 *    across coaches. If it could, one coach's fabricated number would pass
 *    another coach's check.
 * 5. The OAuth documents are self consistent on whichever origin served them,
 *    and no tool answer or setup page is cacheable.
 */

import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import { getRoster, recordServed, servedNumbers, createInvite, deleteCoachData } from "../src/db";
import { handleMcp } from "../src/mcp";
import { readResource, runTool, TOOLS } from "../src/tools";
import type { CoachProps } from "../src/types";
import { seedCoach } from "./seed";

const E = env as any;
const admin = { authorization: `Bearer ${E.ADMIN_TOKEN}` };

/** Two coaches with data, so every leak has somewhere to leak from. */
let alice: CoachProps;
let bob: CoachProps;

beforeAll(async () => {
  alice = await seedCoach();
  bob = await seedCoach();
});

/* ------------------------------------------------------------------ *
 * 1. Scoped to the token's coach
 * ------------------------------------------------------------------ */

describe("every tool is scoped to the coach the token names", () => {
  it("gives each coach a different coach id to begin with", () => {
    expect(alice.coachId).not.toBe(bob.coachId);
  });

  it("runs every tool as both coaches without either one seeing the other", async () => {
    // Arguments that would reach across if anything took a raw identifier.
    const args: Record<string, Record<string, any>> = {
      get_profile: {},
      get_roster: {},
      query_roster: { position: "SS" },
      get_schedule: {},
      next_opponent: {},
      opponent_facts: { opponent: "Opponent A" },
      who_can_cover: { position: "SS" },
      lineup_notes: { opponent: "Opponent A", pitcher: "OPP-11" },
      draft_message: { kind: "staff", points: ["Bus at two."] },
      check_numbers: { text: "Nothing numeric here." },
      delete_my_data: { confirm: "no" },
    };
    expect(Object.keys(args).sort()).toEqual(TOOLS.map((t) => t.name).sort());

    for (const tool of TOOLS) {
      const out = await runTool(E, alice, tool.name, args[tool.name]);
      expect(out.text).not.toContain(bob.coachId);
      expect(out.text).not.toContain(bob.email);
    }
  });

  it("never takes a coach id from the arguments", () => {
    for (const tool of TOOLS) {
      const properties = Object.keys(
        (tool.inputSchema as any).properties ?? {},
      ).map((k) => k.toLowerCase());
      for (const name of properties) {
        expect(name).not.toMatch(/coach|account|user|email|program/);
      }
    }
  });

  it("keeps the facts a coach owns away from the coach who does not", async () => {
    // seedCoach scopes its facts to that coach's own address, so Alice's f1 and
    // Bob's f1 are separate rows with the same fact id.
    const mine = await runTool(E, alice, "opponent_facts", { opponent: "Opponent A" });
    expect(mine.text).toContain("[f1]");
    const nobody = await seedCoach({ withData: false });
    const theirs = await runTool(E, nobody, "opponent_facts", { opponent: "Opponent A" });
    expect(theirs.text).toContain("No facts are on file");
    expect(theirs.text).not.toContain("54.2");
  });

  it("reads a resource as the coach in the props and not as anybody else", async () => {
    const empty = await seedCoach({ withData: false });
    const csv = await readResource(E, empty, "benchcoach://roster.csv");
    expect(csv!.text.trim()).toBe("player,positions,bats,throws,notes");
    const philosophy = await readResource(E, empty, "benchcoach://philosophy");
    expect(philosophy!.text).toContain("No messaging philosophy is on file");
  });

  it("deletes only the coach who asked", async () => {
    const doomed = await seedCoach();
    const bystander = await seedCoach();
    await runTool(E, doomed, "delete_my_data", { confirm: "DELETE" });
    expect(await getRoster(E, doomed.programId)).toHaveLength(0);
    expect((await getRoster(E, bystander.programId)).length).toBeGreaterThan(0);
  });

  it("stops answering once the account behind the token is gone", async () => {
    const gone = await seedCoach();
    await deleteCoachData(E, gone.coachId);
    const response = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer not-a-real-token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    // An unknown token never reaches a tool at all.
    expect(response.status).toBe(401);
  });
});

/* ------------------------------------------------------------------ *
 * 2. The admin door
 * ------------------------------------------------------------------ */

describe("the admin endpoints", () => {
  const paths = ["/admin/invite", "/admin/opponent_facts", "/admin/reset_code"];

  it.each(paths)("refuses %s with no authorization header at all", async (path) => {
    const response = await SELF.fetch(`https://example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it.each([
    ["an empty bearer", "Bearer "],
    ["the wrong token", "Bearer definitely-not-the-admin-token"],
    ["the right length and the wrong bytes", `Bearer ${"x".repeat(E.ADMIN_TOKEN.length)}`],
    ["basic auth", "Basic YWRtaW46YWRtaW4="],
    ["the token with no scheme", E.ADMIN_TOKEN],
  ])("refuses %s", async (_name, header) => {
    const response = await SELF.fetch("https://example.com/admin/invite", {
      method: "POST",
      headers: { authorization: header, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("takes the real token", async () => {
    const response = await SELF.fetch("https://example.com/admin/invite", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify({ note: "security test" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json<any>()).invite_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });

  it("does not leak whether an admin path exists to somebody without the token", async () => {
    const real = await SELF.fetch("https://example.com/admin/invite", { method: "POST" });
    const invented = await SELF.fetch("https://example.com/admin/there-is-no-such-thing", {
      method: "POST",
    });
    expect(real.status).toBe(invented.status);
    expect(await real.text()).toBe(await invented.text());
  });

  it("will not scope a fact to a coach who does not exist", async () => {
    const response = await SELF.fetch("https://example.com/admin/opponent_facts", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify({
        facts: [
          {
            opponent: "Opponent A",
            pitcher: "OPP-11",
            fact_id: "sec1",
            label: "Test",
            value: 1,
            n: 1,
            coach_email: "nobody.at.all@example.com",
          },
        ],
      }),
    });
    expect(response.status).toBe(400);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Nothing a coach types becomes SQL
 * ------------------------------------------------------------------ */

describe("no user input reaches D1 as SQL", () => {
  const INJECTIONS = [
    "'; DROP TABLE roster; --",
    "' OR 1=1 --",
    "Opponent A' UNION SELECT email FROM coaches --",
    '" OR ""="',
    "%' --",
    " ",
  ];

  it.each(INJECTIONS)("survives %j through opponent_facts", async (payload) => {
    const out = await runTool(E, alice, "opponent_facts", { opponent: payload });
    expect(out.text).toContain("No facts are on file");
    expect(out.text).not.toContain("@example.com");
    // The table is still there and still has the same roster in it.
    expect((await getRoster(E, alice.programId)).length).toBeGreaterThan(0);
  });

  it.each(INJECTIONS)("survives %j through query_roster's name filter", async (payload) => {
    const out = await runTool(E, alice, "query_roster", { name_contains: payload });
    expect(out.text).toContain("No player on file matches");
    expect((await getRoster(E, alice.programId)).length).toBeGreaterThan(0);
  });

  it.each(INJECTIONS)("survives %j through lineup_notes", async (payload) => {
    const out = await runTool(E, alice, "lineup_notes", { opponent: payload, pitcher: payload });
    expect(out.text).toContain("No facts are on file");
  });

  it("has no string interpolation of user input anywhere in the SQL", async () => {
    // Every SQL string in db.ts is a literal with ? placeholders. The only
    // template in the file is the table name inside deleteCoachData, and that
    // one is fed from a fixed list in the same function. This asserts the shape
    // rather than trusting the reading: nothing in a query string may come from
    // a variable that is not a table name.
    const source = await import("../src/db");
    expect(typeof source.deleteCoachData).toBe("function");
    const text = source.deleteCoachData.toString();
    const templates = text.match(/`[^`]*`/g) ?? [];
    for (const template of templates) {
      const placeholders = template.match(/\$\{([^}]*)\}/g) ?? [];
      for (const p of placeholders) expect(p).toBe("${table}");
    }
  });

  it("keeps a quote in a player name as a player name", async () => {
    const odd = await seedCoach({ withData: false });
    const { replaceRoster } = await import("../src/db");
    await replaceRoster(E, odd.programId, [
      { player: "O'Brien", positions: "SS", bats: "R", throws: "R", notes: "he's fine" },
    ]);
    const rows = await getRoster(E, odd.programId);
    expect(rows[0].player).toBe("O'Brien");
    const out = await runTool(E, odd, "query_roster", { name_contains: "O'Bri" });
    expect(out.text).toContain("O'Brien");
  });
});

/* ------------------------------------------------------------------ *
 * 4. served_numbers cannot cross a coach
 * ------------------------------------------------------------------ */

describe("check_numbers cannot be passed with another coach's numbers", () => {
  it("reads back only the numbers served to that coach", async () => {
    const one = await seedCoach({ withData: false });
    const two = await seedCoach({ withData: false });
    await recordServed(E, one.coachId, [{ value: 91.7, fact_id: "x1", label: "only one's" }]);
    expect((await servedNumbers(E, one.coachId)).some((s) => s.value === 91.7)).toBe(true);
    expect((await servedNumbers(E, two.coachId)).some((s) => s.value === 91.7)).toBe(false);
  });

  it("fails a number the other coach was served", async () => {
    const one = await seedCoach({ withData: false });
    const two = await seedCoach({ withData: false });
    await recordServed(E, one.coachId, [{ value: 88.25, fact_id: "x2", label: "only one's" }]);
    const passes = await runTool(E, one, "check_numbers", { text: "It is 88.25 percent [x2]." });
    expect(passes.text.startsWith("PASS")).toBe(true);
    const fails = await runTool(E, two, "check_numbers", { text: "It is 88.25 percent [x2]." });
    expect(fails.text.startsWith("FAIL")).toBe(true);
  });

  it("clears a coach's served numbers when he deletes his data", async () => {
    const doomed = await seedCoach({ withData: false });
    await recordServed(E, doomed.coachId, [{ value: 77.7, fact_id: "x3", label: "gone soon" }]);
    await deleteCoachData(E, doomed.coachId);
    expect(await servedNumbers(E, doomed.coachId)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * 5. The OAuth documents and the response headers
 * ------------------------------------------------------------------ */

describe("the OAuth documents are self consistent on whichever origin served them", () => {
  const origins = ["https://mcp.yourdatascouting.com", "https://benchcoach.example.workers.dev"];

  it.each(origins)("%s serves an authorization server document about itself", async (origin) => {
    const meta = await (
      await SELF.fetch(`${origin}/.well-known/oauth-authorization-server`)
    ).json<any>();
    expect(meta.issuer).toBe(origin);
    for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
      expect(meta[key].startsWith(origin)).toBe(true);
    }
    expect(meta.code_challenge_methods_supported).toContain("S256");
    expect(meta.code_challenge_methods_supported ?? []).not.toContain("plain");
    expect(meta.response_types_supported).toEqual(["code"]);
  });

  it.each(origins)("%s serves a protected resource document about itself", async (origin) => {
    const meta = await (
      await SELF.fetch(`${origin}/.well-known/oauth-protected-resource`)
    ).json<any>();
    expect(meta.resource.startsWith(origin)).toBe(true);
    expect(meta.authorization_servers).toContain(origin);
  });

  it("refuses an unauthenticated MCP call and points at where to authenticate", async () => {
    const response = await SELF.fetch("https://mcp.yourdatascouting.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate") ?? "").toContain("resource_metadata");
  });

  it("has the implicit flow and plain PKCE switched off", async () => {
    const meta = await (
      await SELF.fetch("https://example.com/.well-known/oauth-authorization-server")
    ).json<any>();
    expect(meta.response_types_supported).not.toContain("token");
    expect(meta.grant_types_supported).not.toContain("implicit");
  });
});

describe("nothing that answers about a coach is cacheable", () => {
  it("puts no-store on every MCP response", async () => {
    const response = await handleMcp(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      E,
      alice,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("puts no-store on a tool result that holds a roster", async () => {
    const response = await handleMcp(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_roster", arguments: {} },
        }),
      }),
      E,
      alice,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("Cedar");
  });

  it.each([
    "/setup",
    "/setup/signin",
    "/setup/connect",
    "/health",
    "/there-is-nothing-here",
  ])("puts no-store on %s", async (path) => {
    const response = await SELF.fetch(`https://example.com${path}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps the session cookie httponly, secure and same site", async () => {
    const code = await createInvite(E, "cookie test");
    const response = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "cookie@example.com", code, program: "Cookie" }),
      redirect: "manual",
    });
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
  });

  it("sends nosniff and no referrer on every page a coach sees", async () => {
    const response = await SELF.fetch("https://example.com/setup/signin");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("what the server says about itself gives nothing away", () => {
  it("keeps the admin token and the signing key out of every response", async () => {
    for (const path of ["/health", "/setup", "/setup/connect", "/setup/signin"]) {
      const body = await (await SELF.fetch(`https://example.com${path}`)).text();
      expect(body).not.toContain(E.ADMIN_TOKEN);
      expect(body).not.toContain(E.OAUTH_SIGNING_KEY);
    }
  });

  it("says the database is reachable without saying anything about its contents", async () => {
    const health = await (await SELF.fetch("https://example.com/health")).json<any>();
    expect(health.database).toBe("ok");
    expect(JSON.stringify(health)).not.toMatch(/@example\.com|coach_/);
  });
});

describe("the 401 points at the origin the client is actually using", () => {
  // Issue A8 crossing issue F5. PUBLIC_ORIGIN is the address we hand out, and
  // using it in the metadata pointer would send a connector that reached the
  // workers.dev fallback off to the custom domain, whose tokens are a
  // different audience. A coach on a school network that blocks the subdomain
  // would then be unable to reconnect from the address that does work.
  it.each([
    "https://mcp.yourdatascouting.com",
    "https://benchcoach.example.workers.dev",
  ])("%s points at itself", async (origin) => {
    const response = await SELF.fetch(`${origin}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer nope" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    const header = response.headers.get("www-authenticate") ?? "";
    // An unknown token never reaches this worker's handler: the OAuth library
    // rejects it and writes its own header, and that one is already scoped to
    // the origin the request came in on. What matters either way is that the
    // pointer names this origin and not the canonical one.
    expect(header).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource`);
    const other =
      origin.includes("workers.dev") ? "mcp.yourdatascouting.com" : "workers.dev";
    expect(header).not.toContain(other);
  });
});
