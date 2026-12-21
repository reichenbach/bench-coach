/**
 * The MCP endpoint. Streamable HTTP, stateless, one POST in and one JSON
 * response out.
 *
 * Two decisions worth writing down.
 *
 * Stateless. The transport spec lets a server answer a POSTed JSON-RPC request
 * with a single `application/json` body instead of opening an SSE stream, and
 * lets it skip session ids entirely. Bench Coach has nothing to push to a
 * client between requests, so there is no stream to hold open and no session to
 * lose. Every request carries its own bearer token, the token carries the
 * coach, and the worker can be evicted between two calls without anything
 * breaking. That also means no Durable Object, which keeps this inside the free
 * plan.
 *
 * Dual era. As of the 2026-07-28 revision there is no initialize handshake:
 * a client puts its protocol version in `_meta` on every request and calls
 * `server/discover` to learn what a server speaks. The revisions the shipping
 * connectors still use, 2025-06-18 and 2025-11-25, do the older handshake. A
 * server that wants to work with both implements both, which is what this does:
 * an `initialize` request selects legacy semantics, a request carrying modern
 * `_meta` is served under the new revision, and everything after the opening
 * request is identical either way because the server is stateless.
 */

import { writeAudit } from "./db";
import { AUDIT_NOT_STORED } from "./retention";
import {
  PROMPTS,
  PROMPTS_BY_NAME,
  RESOURCES,
  TOOLS,
  readResource,
  runTool,
} from "./tools";
import type { CoachProps, Env } from "./types";

/** Newest first. The first entry is what we answer a legacy initialize with. */
export const SUPPORTED_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];
const LATEST = SUPPORTED_VERSIONS[0];
const LEGACY_DEFAULT = "2025-06-18";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

export const SERVER_INFO = {
  name: "benchcoach",
  title: "Bench Coach by YourDataScouting",
  version: "0.1.0",
};

/**
 * What a client shows a model before the first tool call. This is the one place
 * the whole doctrine is stated in one paragraph, because a model that reads it
 * behaves better and a model that ignores it still hits check_numbers.
 */
export const INSTRUCTIONS = [
  "Bench Coach holds one coach's own roster, schedule and messaging philosophy, plus scouting facts built from public play by play and box scores.",
  "",
  "Four rules, and they are not suggestions.",
  "1. Every number you tell this coach must have come back from a tool in this conversation, and you repeat the fact id in square brackets and the sample size with it. Never compute a new number from the ones you were given.",
  "2. Before you give any answer containing a number, call check_numbers on your draft. If it fails, fix the answer. Do not send it anyway.",
  "3. If a tool has nothing on file, say so in a plain sentence and stop. Do not fill the gap from general knowledge, and never name a player who is not on the roster you were served.",
  "4. This server does not send anything, to anyone, ever. draft_message writes a draft for the coach to read and copy. Do not offer to send it and do not say it went out.",
  "",
  "Two things the coach decides and you do not: who plays, and what happens to a draft. Position lists are a record of reps taken, not a depth chart and not an availability list. Health and eligibility wording is answered but never stored.",
  "",
  "Three things this server does not hold, so that you never go hunting for them with a tool filter and then read the empty result back as an answer:",
  "- Any statistic about this coach's own players. No batting average, no ERA, no velocity, nothing measured. The roster is names, positions, which side they hit from, and the coach's own note.",
  "- Anything about a team that is not in his schedule file or his scouting facts. If he names a team you have no facts for, say so and say whether that team is even on his schedule. What you happen to know about a college program from anywhere else does not count and must not be said.",
  "- Any place to store a note. There is no tool that writes something down for later. If the coach asks you to record something, tell him plainly that this does not keep notes, answer the question he was really asking, and move on.",
  "",
  "Call get_profile first in a new conversation so you know what this program actually has on file.",
].join("\n");

const CAPABILITIES = {
  tools: { listChanged: false },
  resources: { listChanged: false, subscribe: false },
  prompts: { listChanged: false },
  logging: {},
};

/* ------------------------------------------------------------------ *
 * JSON-RPC plumbing
 * ------------------------------------------------------------------ */

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

function result(id: any, value: unknown) {
  return { jsonrpc: "2.0", id, result: value };
}

function failure(id: any, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

/* ------------------------------------------------------------------ *
 * The handler
 * ------------------------------------------------------------------ */

export async function handleMcp(request: Request, env: Env, props: CoachProps): Promise<Response> {
  if (request.method === "GET") {
    // No server-initiated messages, so there is no stream to open. The spec
    // says to answer a GET with 405 in exactly this case.
    return json(
      { error: "This endpoint answers POST only. There is no server to client stream." },
      405,
      { allow: "POST, DELETE" },
    );
  }
  if (request.method === "DELETE") {
    // Stateless, so there is no session to end. Saying so is kinder than 405.
    return new Response(null, { status: 204 });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed." }, 405, { allow: "POST, DELETE" });
  }

  const headerVersion = request.headers.get("mcp-protocol-version");
  if (headerVersion && !SUPPORTED_VERSIONS.includes(headerVersion)) {
    return json(
      failure(null, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
        supported: SUPPORTED_VERSIONS,
        requested: headerVersion,
      }),
      400,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(failure(null, PARSE_ERROR, "That request body is not JSON."), 400);
  }

  // A batch is still legal on the wire from older clients. Answer each in turn
  // and drop the notifications, exactly as a single request would be handled.
  if (Array.isArray(body)) {
    const replies = [];
    for (const item of body) {
      const reply = await dispatch(item as RpcRequest, env, props);
      if (reply) replies.push(reply);
    }
    return replies.length === 0 ? new Response(null, { status: 202 }) : json(replies);
  }

  const reply = await dispatch(body as RpcRequest, env, props);
  if (!reply) return new Response(null, { status: 202 });
  return json(reply);
}

function versionOf(message: RpcRequest): string | null {
  const meta = message.params?._meta;
  const value = meta?.[META_VERSION];
  return typeof value === "string" ? value : null;
}

async function dispatch(
  message: RpcRequest,
  env: Env,
  props: CoachProps,
): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== "object" || typeof message.method !== "string") {
    return failure(message?.id ?? null, INVALID_REQUEST, "That is not a JSON-RPC request.");
  }
  const { method, id } = message;
  const params = message.params ?? {};
  const isNotification = id === undefined || id === null;

  // Modern era: the version rides on every request and the server accepts or
  // rejects it per request. Legacy era: the version arrives once, at initialize.
  const declared = versionOf(message);
  if (declared && !SUPPORTED_VERSIONS.includes(declared)) {
    return isNotification
      ? null
      : failure(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
          supported: SUPPORTED_VERSIONS,
          requested: declared,
        });
  }

  try {
    switch (method) {
      case "initialize": {
        const asked = String(params.protocolVersion ?? LEGACY_DEFAULT);
        const agreed = SUPPORTED_VERSIONS.includes(asked) ? asked : LEGACY_DEFAULT;
        await writeAudit(
          env,
          props.coachId,
          props.programId,
          "initialize",
          true,
          `client asked ${asked}`,
        );
        return result(id, {
          protocolVersion: agreed,
          capabilities: CAPABILITIES,
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }

      case "server/discover":
        return result(id, {
          resultType: "complete",
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: CAPABILITIES,
          instructions: INSTRUCTIONS,
          ttlMs: 3600000,
          cacheScope: "public",
          _meta: { [META_SERVER_INFO]: SERVER_INFO },
        });

      case "notifications/initialized":
      case "notifications/cancelled":
      case "notifications/progress":
      case "notifications/roots/list_changed":
        return null;

      case "ping":
        return result(id, {});

      case "logging/setLevel":
        return result(id, {});

      case "tools/list":
        return result(id, {
          tools: TOOLS.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });

      case "tools/call": {
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, any>;
        if (!name) return failure(id, INVALID_PARAMS, "No tool name was given.");
        const out = await runTool(env, props, name, args);
        await writeAudit(
          env,
          props.coachId,
          props.programId,
          name,
          !out.isError,
          out.notStored ? AUDIT_NOT_STORED : "ok",
        );
        return result(id, {
          content: [{ type: "text", text: out.text }],
          isError: out.isError === true,
        });
      }

      case "resources/list":
        return result(id, { resources: RESOURCES });

      case "resources/templates/list":
        return result(id, { resourceTemplates: [] });

      case "resources/read": {
        const uri = String(params.uri ?? "");
        const found = await readResource(env, props, uri);
        if (!found) {
          await writeAudit(env, props.coachId, props.programId, "resources/read", false, uri);
          return failure(id, INVALID_PARAMS, `There is no resource at ${uri}.`);
        }
        await writeAudit(env, props.coachId, props.programId, "resources/read", true, uri);
        return result(id, { contents: [found] });
      }

      case "prompts/list":
        return result(id, {
          prompts: PROMPTS.map((p) => ({
            name: p.name,
            title: p.title,
            description: p.description,
            arguments: p.arguments,
          })),
        });

      case "prompts/get": {
        const name = String(params.name ?? "");
        const prompt = PROMPTS_BY_NAME.get(name);
        if (!prompt) return failure(id, INVALID_PARAMS, `There is no prompt called ${name}.`);
        const args = (params.arguments ?? {}) as Record<string, string>;
        await writeAudit(env, props.coachId, props.programId, `prompt:${name}`, true, "ok");
        return result(id, {
          description: prompt.description,
          messages: [
            { role: "user", content: { type: "text", text: prompt.build(args) } },
          ],
        });
      }

      case "completion/complete":
        return result(id, { completion: { values: [], total: 0, hasMore: false } });

      default:
        if (method.startsWith("notifications/")) return null;
        return failure(id, METHOD_NOT_FOUND, `This server does not implement ${method}.`);
    }
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    // The audit write is itself a database write, so it goes in its own try.
    // An outage must not turn one failed call into two.
    try {
      await writeAudit(env, props.coachId, props.programId, method, false, note.slice(0, 300));
    } catch {
      /* nothing to do about it, and the answer below still has to go out */
    }
    /*
     * Issue F2, and it is the one that loses a coach's data. A failed read must
     * never come back looking like an empty program, because a coach who is
     * told his roster is empty uploads it again over the top of the one that
     * was there. So a database failure says the words "could not read", says
     * nothing was lost, and says do not upload anything.
     */
    if (looksLikeDatabaseTrouble(note)) {
      return failure(
        id,
        INTERNAL_ERROR,
        "Bench Coach could not read this coach's files just now. This is not an empty program and it is not a missing file: it is the database being unreachable for a moment. " +
          "Tell the coach that nothing of his was lost, that he should not upload anything again, and to ask the same question in a few minutes. Do not answer his question from anything else.",
      );
    }
    return failure(id, INTERNAL_ERROR, "That call did not complete. Nothing was changed.");
  }
}

/** What a D1 outage sounds like coming back through the binding. */
function looksLikeDatabaseTrouble(note: string): boolean {
  return /D1_|database|storage|SQLITE|network connection lost|Network connection|internal error/i.test(
    note,
  );
}
