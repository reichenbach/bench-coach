/**
 * The worker as a whole, over HTTP, through the OAuth provider that wraps it.
 */

import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { FOOTER_LINE } from "../src/ui";

const E = env as any;
const admin = { authorization: `Bearer ${E.ADMIN_TOKEN}` };

describe("/health", () => {
  it("says ok and names the endpoint a coach pastes", async () => {
    const response = await SELF.fetch("https://example.com/health");
    expect(response.status).toBe(200);
    const body = await response.json<any>();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("benchcoach");
    expect(body.database).toMatch(/ok|empty/);
    expect(body.mcp_endpoint).toContain("/mcp");
    expect(body.protocol_versions).toContain("2025-06-18");
  });
});

describe("the MCP endpoint without a token", () => {
  it("refuses, and points at the metadata document that says how to get one", async () => {
    const response = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("refuses a made up token", async () => {
    const response = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer nonsense" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });
});

describe("what a client discovers before it can connect", () => {
  it("publishes authorization server metadata with PKCE and registration", async () => {
    const meta = await (
      await SELF.fetch("https://example.com/.well-known/oauth-authorization-server")
    ).json<any>();
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(meta.registration_endpoint).toContain("/register");
    expect(meta.grant_types_supported).toContain("authorization_code");
    expect(meta.response_types_supported).toEqual(["code"]);
  });

  it("publishes protected resource metadata, which is what a 401 points at", async () => {
    const meta = await (
      await SELF.fetch("https://example.com/.well-known/oauth-protected-resource")
    ).json<any>();
    expect(meta.resource).toBeTruthy();
    expect(meta.authorization_servers).toHaveLength(1);
  });

  it("registers a client dynamically, which is how a connector sets itself up", async () => {
    const response = await SELF.fetch("https://example.com/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test Connector",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(response.status).toBe(201);
    const client = await response.json<any>();
    expect(client.client_id).toBeTruthy();
    expect(client.client_name).toBe("Test Connector");
  });
});

describe("the pages", () => {
  it("sends the bare origin to setup", async () => {
    const response = await SELF.fetch("https://example.com/", { redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/setup");
  });

  it("asks a stranger to sign in rather than showing anything", async () => {
    const html = await (await SELF.fetch("https://example.com/setup")).text();
    expect(html).toContain("Sign in to Bench Coach");
    expect(html).not.toContain("What is on file");
  });

  it("puts the promise in the footer of every page", async () => {
    for (const path of ["/setup", "/setup/connect", "/setup/signin"]) {
      const html = await (await SELF.fetch(`https://example.com${path}`)).text();
      expect(html, path).toContain(FOOTER_LINE);
    }
  });

  it("ships no script tag anywhere", async () => {
    for (const path of ["/setup", "/setup/connect", "/setup/signin"]) {
      const html = await (await SELF.fetch(`https://example.com${path}`)).text();
      expect(html.toLowerCase(), path).not.toContain("<script");
    }
  });

  it("uses no emdash in anything a coach reads", async () => {
    for (const path of ["/setup", "/setup/connect", "/setup/signin"]) {
      const html = await (await SELF.fetch(`https://example.com${path}`)).text();
      expect(html, path).not.toContain("—");
    }
  });

  it("shows the connect page signed out, with the address to paste", async () => {
    const html = await (await SELF.fetch("https://example.com/setup/connect")).text();
    expect(html).toContain("/mcp");
    expect(html).toContain("Claude");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("There is no send path in it");
  });

  it("is mobile first, which starts with the viewport tag", async () => {
    const html = await (await SELF.fetch("https://example.com/setup/signin")).text();
    expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1"');
  });
});

describe("sign in", () => {
  it("turns down a code that is not an invite", async () => {
    const response = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "nobody@example.com", code: "ZZZZ-ZZZZ-ZZZZ" }),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("not a live invite");
  });

  it("takes an invite once, shows the returning code once, and takes it again after", async () => {
    const invite = (
      await (
        await SELF.fetch("https://example.com/admin/invite", {
          method: "POST",
          headers: { ...admin, "content-type": "application/json" },
          body: JSON.stringify({ note: "worker test" }),
        })
      ).json<any>()
    ).invite_code;

    const first = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        // Lower case, spaces instead of dashes: what a coach on a phone types.
        email: "Coach.Worker@Example.com ",
        code: invite.toLowerCase().replace(/-/g, " "),
        program: "Worker Test Program",
      }),
      redirect: "manual",
    });
    const html = await first.text();
    expect(html).toContain("Write this code down now");
    const returning = html.match(/class="codebox">([^<]+)</)![1].trim();
    expect(returning).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(first.headers.get("set-cookie")).toContain("HttpOnly");

    // The same invite cannot be used twice.
    const reuse = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "someone.else@example.com", code: invite }),
    });
    expect(await reuse.text()).toContain("not a live invite");

    // The returning code works, and lands on the setup pages.
    const second = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "coach.worker@example.com", code: returning }),
      redirect: "manual",
    });
    expect(second.status).toBe(303);
    expect(second.headers.get("location")).toBe("/setup");

    const cookie = second.headers.get("set-cookie")!.split(";")[0];
    const dashboard = await (
      await SELF.fetch("https://example.com/setup", { headers: { cookie } })
    ).text();
    expect(dashboard).toContain("What is on file");
    expect(dashboard).toContain("coach.worker@example.com");

    // A wrong code against a known email does not silently make a second coach.
    const wrong = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "coach.worker@example.com", code: "AAAA-BBBB-CCCC" }),
    });
    expect(await wrong.text()).toContain("already set up here");

    // Signing out ends the session, so the cookie stops working.
    await SELF.fetch("https://example.com/setup/signout", { headers: { cookie }, redirect: "manual" });
    const after = await (
      await SELF.fetch("https://example.com/setup", { headers: { cookie } })
    ).text();
    expect(after).toContain("Sign in to Bench Coach");
  });
});

describe("the upload flow", () => {
  async function signedInCookie(email: string): Promise<string> {
    const invite = (
      await (
        await SELF.fetch("https://example.com/admin/invite", {
          method: "POST",
          headers: { ...admin, "content-type": "application/json" },
          body: JSON.stringify({ note: email }),
        })
      ).json<any>()
    ).invite_code;
    const response = await SELF.fetch("https://example.com/setup/signin", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email, code: invite, program: "Upload Test" }),
      redirect: "manual",
    });
    await response.text();
    return response.headers.get("set-cookie")!.split(";")[0];
  }

  it("previews before it saves, and only saves when the coach confirms", async () => {
    const cookie = await signedInCookie("upload@example.com");

    const preview = await SELF.fetch("https://example.com/setup/roster", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ pasted: "Player Name,POS,B\nCedar,SS/2B,S\nLarch,SS,R\n" }),
    });
    const html = await preview.text();
    expect(html).toContain("This is what came through");
    expect(html).toContain("Nothing has been saved yet");
    expect(html).toContain("Cedar");

    // Nothing is in the database until the second step.
    let count = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM roster WHERE program_id = (SELECT program_id FROM coaches WHERE email = ?)",
    )
      .bind("upload@example.com")
      .first();
    expect(count.c).toBe(0);

    const payload = html.match(/name="payload" value="([^"]*)"/)![1]
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
    const saved = await SELF.fetch("https://example.com/setup/roster/confirm", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ payload }),
    });
    expect(await saved.text()).toContain("Roster saved. 2 players on file.");

    count = await E.DB.prepare(
      "SELECT COUNT(*) AS c FROM roster WHERE program_id = (SELECT program_id FROM coaches WHERE email = ?)",
    )
      .bind("upload@example.com")
      .first();
    expect(count.c).toBe(2);
  });

  it("explains a header it cannot read instead of saving nothing quietly", async () => {
    const cookie = await signedInCookie("badheader@example.com");
    const response = await SELF.fetch("https://example.com/setup/roster", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ pasted: "uniform,height\n12,six foot\n" }),
    });
    expect(await response.text()).toContain("No player column found");
  });

  it("takes a philosophy and reads it back", async () => {
    const cookie = await signedInCookie("phil@example.com");
    const response = await SELF.fetch("https://example.com/setup/philosophy", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: "To parents: plain language." }),
    });
    const html = await response.text();
    expect(html).toContain("Saved.");
    expect(html).toContain("To parents: plain language.");
  });

  it("deletes only on the exact word, in two steps", async () => {
    const cookie = await signedInCookie("gone@example.com");
    const refused = await SELF.fetch("https://example.com/setup/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "yes please" }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Nothing was deleted");

    const done = await SELF.fetch("https://example.com/setup/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "delete" }),
    });
    expect(await done.text()).toContain("Done. It is gone.");

    // The session died with the data, so the cookie no longer opens anything.
    const after = await (
      await SELF.fetch("https://example.com/setup", { headers: { cookie } })
    ).text();
    expect(after).toContain("Sign in to Bench Coach");
  });
});

describe("the admin endpoints", () => {
  it("refuses without the bearer token", async () => {
    const response = await SELF.fetch("https://example.com/admin/opponent_facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    expect(response.status).toBe(401);
  });

  it("refuses a wrong bearer token", async () => {
    const response = await SELF.fetch("https://example.com/admin/invite", {
      method: "POST",
      headers: { authorization: "Bearer wrong", "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("writes shared facts and updates them in place on a second push", async () => {
    const body = (value: number) =>
      JSON.stringify({
        facts: [
          {
            opponent: "Opponent Q",
            pitcher: "OPP-77",
            fact_id: "f1",
            label: "Fastball usage overall",
            value,
            n: 210,
            source: "public play by play, sample",
            as_of: "2026-09-01",
          },
        ],
      });

    let response = await SELF.fetch("https://example.com/admin/opponent_facts", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: body(50.0),
    });
    expect(await response.json<any>()).toEqual({ written: 1 });

    response = await SELF.fetch("https://example.com/admin/opponent_facts", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: body(51.5),
    });
    expect(await response.json<any>()).toEqual({ written: 1 });

    const rows = await E.DB.prepare(
      "SELECT value FROM opponent_facts WHERE opponent = 'Opponent Q' AND program_id IS NULL",
    ).all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].value).toBe(51.5);
  });

  it("names the row that is wrong rather than half writing the batch", async () => {
    const response = await SELF.fetch("https://example.com/admin/opponent_facts", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify([{ opponent: "Opponent Q", pitcher: "OPP-77" }]),
    });
    expect(response.status).toBe(400);
    expect((await response.json<any>()).error).toContain("Row 0");
  });

  it("issues an invite code in the shape a coach can type", async () => {
    const response = await SELF.fetch("https://example.com/admin/invite", {
      method: "POST",
      headers: { ...admin, "content-type": "application/json" },
      body: JSON.stringify({ note: "shape test" }),
    });
    const { invite_code } = await response.json<any>();
    expect(invite_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    // No characters that look like each other on a phone screen.
    expect(invite_code).not.toMatch(/[OI01]/);
  });
});
