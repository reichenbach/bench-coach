/**
 * The transport, driven the way a client drives it: one JSON-RPC POST at a
 * time, with a bearer already established.
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import { handleMcp, SUPPORTED_VERSIONS } from "../src/mcp";
import type { CoachProps } from "../src/types";
import { seedCoach } from "./seed";

const E = env as any;
let coach: CoachProps;

beforeAll(async () => {
  coach = await seedCoach();
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return handleMcp(
    new Request("https://mcp.example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    }),
    E,
    coach,
  );
}

const rpc = async (body: unknown, headers?: Record<string, string>) =>
  (await post(body, headers)).json<any>();

describe("the legacy handshake the shipping connectors use", () => {
  it("answers initialize with the version the client asked for", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } },
    });
    expect(out.result.protocolVersion).toBe("2025-06-18");
    expect(out.result.serverInfo.name).toBe("benchcoach");
    expect(out.result.capabilities).toHaveProperty("tools");
    expect(out.result.instructions).toContain("check_numbers");
    expect(out.result.instructions).toContain("does not send anything");
  });

  it("falls back to a version it speaks when asked for one it does not", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(SUPPORTED_VERSIONS).toContain(out.result.protocolVersion);
  });

  it("takes the initialized notification and answers nothing, with a 202", async () => {
    const response = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });
});

describe("the modern per request version", () => {
  it("implements server/discover", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "server/discover",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
    });
    expect(out.result.supportedVersions).toEqual(SUPPORTED_VERSIONS);
    expect(out.result.resultType).toBe("complete");
    expect(out.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("benchcoach");
  });

  it("rejects a version it does not speak, and says which it does", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "1900-01-01" } },
    });
    expect(out.error.code).toBe(-32022);
    expect(out.error.data.supported).toEqual(SUPPORTED_VERSIONS);
    expect(out.error.data.requested).toBe("1900-01-01");
  });

  it("rejects an unknown version in the header before reading the body", async () => {
    const response = await post({ jsonrpc: "2.0", id: 4, method: "ping" }, {
      "mcp-protocol-version": "1900-01-01",
    });
    expect(response.status).toBe(400);
    expect((await response.json<any>()).error.code).toBe(-32022);
  });

  it("accepts a version it speaks in the header", async () => {
    const response = await post({ jsonrpc: "2.0", id: 5, method: "ping" }, {
      "mcp-protocol-version": "2025-06-18",
    });
    expect(response.status).toBe(200);
  });
});

describe("the rest of the surface", () => {
  it("lists tools, prompts and resources", async () => {
    const tools = await rpc({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    expect(tools.result.tools).toHaveLength(11);
    expect(tools.result.tools[0]).toHaveProperty("inputSchema");

    const prompts = await rpc({ jsonrpc: "2.0", id: 7, method: "prompts/list" });
    expect(prompts.result.prompts.map((p: any) => p.name)).toContain("series_prep");

    const resources = await rpc({ jsonrpc: "2.0", id: 8, method: "resources/list" });
    expect(resources.result.resources.map((r: any) => r.uri)).toEqual([
      "benchcoach://philosophy",
      "benchcoach://roster.csv",
    ]);
  });

  it("calls a tool and returns text content", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "get_profile", arguments: {} },
    });
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].type).toBe("text");
    expect(out.result.content[0].text).toContain("[p1]");
  });

  it("marks a tool error as a tool error and not a protocol error", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "delete_my_data", arguments: { confirm: "maybe" } },
    });
    expect(out.error).toBeUndefined();
    expect(out.result.isError).toBe(true);
  });

  it("reads a resource and refuses one it does not have", async () => {
    const good = await rpc({
      jsonrpc: "2.0",
      id: 11,
      method: "resources/read",
      params: { uri: "benchcoach://roster.csv" },
    });
    expect(good.result.contents[0].mimeType).toBe("text/csv");

    const bad = await rpc({
      jsonrpc: "2.0",
      id: 12,
      method: "resources/read",
      params: { uri: "benchcoach://secrets" },
    });
    expect(bad.error.code).toBe(-32602);
  });

  it("builds a prompt", async () => {
    const out = await rpc({
      jsonrpc: "2.0",
      id: 13,
      method: "prompts/get",
      params: { name: "roster_change", arguments: { position: "SS" } },
    });
    expect(out.result.messages[0].content.text).toContain("SS is open");
  });

  it("says method not found rather than failing silently", async () => {
    const out = await rpc({ jsonrpc: "2.0", id: 14, method: "tools/send" });
    expect(out.error.code).toBe(-32601);
  });

  it("answers a batch and drops the notifications out of the reply", async () => {
    const response = await post([
      { jsonrpc: "2.0", id: 15, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 16, method: "tools/list" },
    ]);
    const out = await response.json<any[]>();
    expect(out).toHaveLength(2);
    expect(out.map((r) => r.id)).toEqual([15, 16]);
  });

  it("says a body that is not JSON is not JSON", async () => {
    const response = await handleMcp(
      new Request("https://mcp.example.com/mcp", { method: "POST", body: "not json" }),
      E,
      coach,
    );
    expect(response.status).toBe(400);
    expect((await response.json<any>()).error.code).toBe(-32700);
  });
});

describe("the other HTTP methods", () => {
  it("answers GET with 405 because there is no stream to open", async () => {
    const response = await handleMcp(
      new Request("https://mcp.example.com/mcp", { method: "GET" }),
      E,
      coach,
    );
    expect(response.status).toBe(405);
  });

  it("answers DELETE with 204 because there is no session to end", async () => {
    const response = await handleMcp(
      new Request("https://mcp.example.com/mcp", { method: "DELETE" }),
      E,
      coach,
    );
    expect(response.status).toBe(204);
  });
});

describe("the audit trail", () => {
  it("writes a row saying not stored when the retention rule fired", async () => {
    await rpc({
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: {
        name: "draft_message",
        arguments: { kind: "staff", points: ["He has a concussion."] },
      },
    });
    const row = await E.DB.prepare(
      "SELECT tool, note FROM audit WHERE coach_id = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(coach.coachId)
      .first();
    expect(row.tool).toBe("draft_message");
    expect(row.note).toBe("not stored");
  });

  it("writes an ordinary row for an ordinary call", async () => {
    await rpc({
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: { name: "get_roster", arguments: {} },
    });
    const row = await E.DB.prepare(
      "SELECT tool, ok, note FROM audit WHERE coach_id = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(coach.coachId)
      .first();
    expect(row.tool).toBe("get_roster");
    expect(row.ok).toBe(1);
    expect(row.note).toBe("ok");
  });
});
