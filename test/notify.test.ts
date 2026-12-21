/**
 * POST /admin/notify, the one mail path in the system.
 *
 * Three things are proved. The door is the same door as the rest of /admin: no
 * token and a wrong token get a 401 with no hint. The limits hold, and they
 * hold before anything is sent, so a caller with a bad body never reaches the
 * mail provider. And with a stubbed EMAIL binding the message that comes out
 * is a well formed plain text MIME addressed to the verified destination, with
 * an audit row behind it either way.
 *
 * The stub is a plain object with a send method, standing in for the
 * send_email binding, which has no local implementation to run against.
 */

import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { buildMime, handleNotify, notifyFirstSignIn, readNotice, NOTIFY_TO, SUBJECT_MAX, TEXT_MAX } from "../src/notify";
import type { Env } from "../src/types";

const E = env as unknown as Env & { ADMIN_TOKEN: string };
const admin = { authorization: `Bearer ${E.ADMIN_TOKEN}`, "content-type": "application/json" };

/**
 * The MIME an EmailMessage was built with. workerd keeps it on the instance
 * under a namespaced key rather than a plain `raw` property, so this reads
 * whichever one is there, and handles a stream in case that ever changes.
 */
async function rawOf(message: any): Promise<string> {
  const value = message.raw ?? message["EmailMessage::raw"];
  if (typeof value === "string") return value;
  if (value) return new Response(value as ReadableStream).text();
  return "";
}

/** An env with a fake send_email binding that records what it was handed. */
function stubbed(behavior: "ok" | "throw" = "ok") {
  const sent: { from: string; to: string; raw: string }[] = [];
  const stub = {
    async send(message: any) {
      if (behavior === "throw") throw new Error("could not send email: destination not verified");
      sent.push({ from: message.from, to: message.to, raw: await rawOf(message) });
      return undefined as any;
    },
  };
  const patched = Object.assign(Object.create(null), E, { EMAIL: stub }) as unknown as Env;
  return { env: patched, sent };
}

function post(body: unknown, headers: Record<string, string> = admin): Request {
  return new Request("https://example.com/admin/notify", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function auditRows(): Promise<any[]> {
  const { results } = await E.DB.prepare(
    "SELECT tool, ok, note FROM audit WHERE tool = 'notify' ORDER BY id DESC LIMIT 5",
  ).all<any>();
  return results ?? [];
}

describe("/admin/notify, the door", () => {
  it("refuses with no authorization header", async () => {
    const response = await SELF.fetch(post({ subject: "hi", text: "there" }, { "content-type": "application/json" }));
    expect(response.status).toBe(401);
    expect((await response.json<any>()).error).toContain("admin bearer token");
  });

  it("refuses a wrong token of the same length", async () => {
    const wrong = "x".repeat(E.ADMIN_TOKEN.length);
    const response = await SELF.fetch(
      post({ subject: "hi", text: "there" }, { authorization: `Bearer ${wrong}`, "content-type": "application/json" }),
    );
    expect(response.status).toBe(401);
  });

  it("refuses the right token without the Bearer scheme", async () => {
    const response = await SELF.fetch(
      post({ subject: "hi", text: "there" }, { authorization: E.ADMIN_TOKEN, "content-type": "application/json" }),
    );
    expect(response.status).toBe(401);
  });

  it("does not answer a GET", async () => {
    const response = await SELF.fetch("https://example.com/admin/notify", { headers: admin });
    expect(response.status).toBe(404);
  });
});

describe("/admin/notify, the limits", () => {
  const cases: [string, unknown, string][] = [
    ["a body that is not JSON", "not json at all", "JSON"],
    ["a body that is not an object", ["subject"], "JSON object"],
    ["no subject", { text: "there" }, "subject is required"],
    ["an empty subject", { subject: "   ", text: "there" }, "subject cannot be empty"],
    ["an oversized subject", { subject: "s".repeat(SUBJECT_MAX + 1), text: "there" }, "longer than"],
    ["a subject with a newline in it", { subject: "one\r\nBcc: someone@example.com", text: "t" }, "one line"],
    ["no text", { subject: "hi" }, "text is required"],
    ["empty text", { subject: "hi", text: "  " }, "text cannot be empty"],
    ["oversized text", { subject: "hi", text: "x".repeat(TEXT_MAX + 1) }, "larger than"],
    ["text with a control character", { subject: "hi", text: "ab" }, "plain text"],
    ["a reply_to that is not an address", { subject: "hi", text: "t", reply_to: "not an address" }, "reply_to"],
  ];

  for (const [name, body, fragment] of cases) {
    it(`refuses ${name}`, async () => {
      const response = await SELF.fetch(post(body));
      expect(response.status).toBe(400);
      expect((await response.json<any>()).error).toContain(fragment);
    });
  }

  it("takes a subject exactly at the limit", () => {
    expect(readNotice({ subject: "s".repeat(SUBJECT_MAX), text: "t" }).error).toBeUndefined();
  });

  it("counts text in bytes, not characters", () => {
    // A multi-byte character is three bytes, so half the limit in characters
    // is over the limit in bytes.
    const text = "é".repeat(TEXT_MAX);
    expect(readNotice({ subject: "hi", text }).error).toContain("larger than");
  });
});

describe("/admin/notify, sending", () => {
  it("hands a well formed message to the binding and answers 202", async () => {
    const { env: patched, sent } = stubbed();
    const response = await handleNotify(post({ subject: "Intake from Test Program", text: "one\ntwo" }), patched);

    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json<any>()).queued).toBe(true);

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(NOTIFY_TO);
    expect(sent[0].from).toBe("intake@yourdatascouting.com");
    expect(sent[0].raw).toContain("Subject: Intake from Test Program");
    expect(sent[0].raw).toContain("Content-Type: text/plain; charset=utf-8");
    // Headers, a blank line, then the body with network newlines.
    expect(sent[0].raw).toContain("\r\n\r\none\r\ntwo\r\n");
  });

  it("carries a reply_to when one is given, and none when it is not", async () => {
    const { env: patched, sent } = stubbed();
    await handleNotify(post({ subject: "hi", text: "t", reply_to: "coach@example.com" }), patched);
    await handleNotify(post({ subject: "hi", text: "t" }), patched);
    expect(sent[0].raw).toContain("Reply-To: <coach@example.com>");
    expect(sent[1].raw).not.toContain("Reply-To:");
  });

  it("leaves an audit row that says it worked", async () => {
    const { env: patched } = stubbed();
    await handleNotify(post({ subject: "Audited notice", text: "t" }), patched);
    const rows = await auditRows();
    expect(rows[0].tool).toBe("notify");
    expect(rows[0].ok).toBe(1);
    expect(rows[0].note).toBe("Audited notice");
  });

  it("gives back the provider's own words and a 502 when the send fails", async () => {
    const { env: patched } = stubbed("throw");
    const response = await handleNotify(post({ subject: "Failing notice", text: "t" }), patched);
    expect(response.status).toBe(502);
    expect((await response.json<any>()).error).toContain("destination not verified");
    const rows = await auditRows();
    expect(rows[0].ok).toBe(0);
    expect(rows[0].note).toContain("destination not verified");
  });

  it("says so rather than throwing when there is no binding at all", async () => {
    // The local runtime does provide an EMAIL binding, because wrangler.toml
    // declares one. This is the shape a worker deployed without it would see.
    const bare = Object.assign(Object.create(null), E, { EMAIL: undefined }) as unknown as Env;
    const response = await handleNotify(post({ subject: "No binding", text: "t" }), bare);
    expect(response.status).toBe(502);
    expect((await response.json<any>()).error).toContain("No EMAIL binding");
  });
});

describe("the first sign-in notice", () => {
  it("names the program in the subject", async () => {
    const { env: patched, sent } = stubbed();
    const result = await notifyFirstSignIn(patched, {
      id: "coach_x",
      email: "coach@example.com",
      program_label: "Sample Program",
    });
    expect(result.ok).toBe(true);
    expect(sent[0].raw).toContain("Subject: New Bench Coach sign-in: Sample Program");
    expect(sent[0].raw).toContain("Coach id: coach_x");
  });

  it("still has a subject when the coach never gave a program", async () => {
    const { env: patched, sent } = stubbed();
    await notifyFirstSignIn(patched, { id: "coach_y", email: "coach@example.com", program_label: null });
    expect(sent[0].raw).toContain("Subject: New Bench Coach sign-in: program not given");
  });
});

describe("the MIME itself", () => {
  it("encodes a non-ASCII subject rather than sending raw bytes in a header", () => {
    const raw = buildMime({ subject: "Intake from Peña", text: "t" }, "id-1", new Date(0));
    expect(raw).toContain("Subject: =?UTF-8?B?");
    expect(raw).not.toContain("Peña");
  });

  it("base64 encodes a non-ASCII body and says so", () => {
    const raw = buildMime({ subject: "hi", text: "café" }, "id-2", new Date(0));
    expect(raw).toContain("Content-Transfer-Encoding: base64");
    expect(raw).toContain("Y2Fmw6k=");
  });

  it("has a date and a unique message id", () => {
    const raw = buildMime({ subject: "hi", text: "t" }, "id-3", new Date(0));
    expect(raw).toContain("Message-ID: <id-3@yourdatascouting.com>");
    expect(raw).toMatch(/Date: .+\+0000/);
  });
});
