/**
 * Bench Coach by YourDataScouting: the worker.
 *
 * Three surfaces on one origin.
 *
 *   /mcp      the MCP endpoint an assistant connects to. Behind OAuth, which
 *             workers-oauth-provider implements: dynamic client registration,
 *             PKCE, the authorization server metadata document and the
 *             protected resource metadata document that a 401 points at. A
 *             coach never sees a token and never pastes a key.
 *   /setup    the pages a coach uses, behind a signed cookie.
 *   /admin    the operator's endpoints: the machine that pushes public-data
 *             facts in, issuing an invite, resetting a coach's returning code,
 *             and one read-only document of everything the server knows about
 *             itself. All behind a bearer token that only the operator has.
 *
 * The OAuth provider owns /authorize, /token and /register as far as clients
 * are concerned, and hands everything else, including the authorize screen
 * itself, to the handler below.
 */

import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import {
  consentPage,
  packState,
  readCookie,
  returningCodePage,
  SESSION_COOKIE,
  signIn,
  signInPage,
  startSession,
  unpackState,
} from "./auth";
import { adminStats } from "./admin";
import { handleNotify, notifyFirstSignIn } from "./notify";
import {
  coachByEmail,
  coachById,
  createInvite,
  endSession,
  programById,
  resetSignInCode,
  sessionCoach,
  upsertFacts,
} from "./db";
import { handleMcp, SERVER_INFO, SUPPORTED_VERSIONS } from "./mcp";
import {
  connectPage,
  deleteConfirm,
  deletePage,
  factsConfirm,
  factsPage,
  factsPreview,
  philosophyPage,
  philosophySave,
  redirect,
  rosterConfirm,
  rosterPage,
  rosterPreview,
  scheduleConfirm,
  schedulePage,
  schedulePreview,
  setupHome,
} from "./setup";
import { banner, page } from "./ui";
import type { AdminFact, AuthState, CoachProps, Env } from "./types";

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function originOf(request: Request, env: Env): string {
  return env.PUBLIC_ORIGIN?.startsWith("http") ? env.PUBLIC_ORIGIN : new URL(request.url).origin;
}

function adminOk(request: Request, env: Env): boolean {
  const header = request.headers.get("authorization") ?? "";
  // The scheme is required, not optional. The first cut stripped an optional
  // "Bearer " prefix, which meant a bare token in the header was accepted too.
  // RFC 6750 says Bearer, every caller of this sends Bearer, and one accepted
  // shape is easier to reason about than two.
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header.trim());
  const token = match?.[1] ?? "";
  if (!env.ADMIN_TOKEN || !token || token.length !== env.ADMIN_TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ env.ADMIN_TOKEN.charCodeAt(i);
  return diff === 0;
}

function notFound(): Response {
  return page({
    title: "Not here",
    status: 404,
    body: `<h1>Nothing at that address</h1>
<p class="lede">Try <a href="/setup">the setup pages</a>.</p>`,
  });
}

/* ------------------------------------------------------------------ *
 * Everything that is not the MCP endpoint
 * ------------------------------------------------------------------ */

const defaultHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    /* ---- health ------------------------------------------------- */
    if (path === "/health") {
      let db = "down";
      try {
        const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM coaches").first<{ c: number }>();
        db = row ? "ok" : "empty";
      } catch (error) {
        db = `error: ${error instanceof Error ? error.message : "unknown"}`;
      }
      return json({
        status: db === "ok" || db === "empty" ? "ok" : "degraded",
        service: SERVER_INFO.name,
        version: SERVER_INFO.version,
        mcp_endpoint: `${originOf(request, env)}/mcp`,
        protocol_versions: SUPPORTED_VERSIONS,
        database: db,
        time: new Date().toISOString(),
      });
    }

    if (path === "/") return redirect("/setup");

    /* ---- OAuth: sign in, then consent --------------------------- */

    if (path === "/authorize" && method === "GET") {
      let authRequest;
      try {
        authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      } catch (error) {
        return page({
          title: "Cannot connect",
          status: 400,
          body: `<h1>That connection request did not come through</h1>
${banner("bad", error instanceof Error ? error.message : "The app sent something this server could not read.")}
<p>Remove the connector in the app you are connecting and add it again. If it keeps happening, the app and
this server disagree about something and that is worth reporting.</p>`,
        });
      }
      const client = await env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
      const state = await packState<AuthState>(env, {
        req: authRequest,
        client: client?.clientName ?? "an app",
      });
      return signInPage({
        action: "/authorize",
        heading: `Connect ${client?.clientName ?? "an app"} to Bench Coach`,
        intro: "Sign in first. Same email and code you use on the setup pages.",
        hidden: { state },
      });
    }

    if (path === "/authorize" && method === "POST") {
      const form = await request.formData();
      const state = String(form.get("state") ?? "");
      const packed = await unpackState<AuthState>(env, state);
      if (!packed) return redirect("/setup");

      const outcome = await signIn(
        env,
        String(form.get("email") ?? ""),
        String(form.get("code") ?? ""),
        String(form.get("program") ?? ""),
      );
      if (!outcome.coach) {
        return signInPage({
          action: "/authorize",
          heading: `Connect ${packed.client} to Bench Coach`,
          intro: "Sign in first. Same email and code you use on the setup pages.",
          hidden: { state },
          error: outcome.error ?? "That did not work.",
        });
      }

      const signed = await packState<AuthState>(env, { ...packed, coachId: outcome.coach.id });
      if (outcome.newCode) {
        // A new code means a new account. Tell the operator, out of band of the
        // response, so a coach never waits on a mail server.
        ctx.waitUntil(notifyFirstSignIn(env, outcome.coach));
        return returningCodePage(outcome.newCode, "/authorize/approve", {
          state: signed,
          decision: "shown",
        });
      }
      return consentPage(packed.client, outcome.coach.email, signed);
    }

    if (path === "/authorize/approve" && method === "POST") {
      const form = await request.formData();
      const packed = await unpackState<AuthState>(env, String(form.get("state") ?? ""));
      if (!packed?.coachId) return redirect("/setup");
      const coach = await coachById(env, packed.coachId);
      if (!coach) return redirect("/setup");

      const decision = String(form.get("decision") ?? "");
      // The page shown once after a first sign-in posts here to continue, and
      // lands on consent rather than skipping it.
      if (decision === "shown") {
        return consentPage(packed.client, coach.email, String(form.get("state")));
      }
      if (decision !== "approve") {
        return page({
          title: "Not connected",
          body: `<h1>Nothing was connected</h1>
<p class="lede">You said no, so no app was given access. You can close this page.</p>`,
        });
      }

      const props: CoachProps = {
        coachId: coach.id,
        programId: coach.program_id,
        email: coach.email,
        programLabel: coach.program_label ?? "",
      };
      const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
        request: packed.req,
        userId: coach.id,
        metadata: { label: coach.email },
        scope: packed.req.scope?.length ? packed.req.scope : ["mcp"],
        props,
      });
      // Sign the coach into the setup pages while he is here anyway.
      const cookie = await startSession(env, coach);
      return new Response(null, {
        status: 303,
        headers: { location: redirectTo, "set-cookie": cookie, "cache-control": "no-store" },
      });
    }

    /* ---- the setup pages ---------------------------------------- */

    if (path === "/setup/signin") {
      if (method === "POST") {
        const form = await request.formData();
        const outcome = await signIn(
          env,
          String(form.get("email") ?? ""),
          String(form.get("code") ?? ""),
          String(form.get("program") ?? ""),
        );
        if (!outcome.coach) {
          return signInPage({
            action: "/setup/signin",
            heading: "Sign in to Bench Coach",
            intro: "Your email and the code you were given.",
            error: outcome.error ?? "That did not work.",
          });
        }
        const cookie = await startSession(env, outcome.coach);
        if (outcome.newCode) {
          // Same event, reached through the setup pages instead of a connector.
          ctx.waitUntil(notifyFirstSignIn(env, outcome.coach));
          const shown = returningCodePage(outcome.newCode, "/setup", {});
          const withCookie = new Response(shown.body, shown);
          withCookie.headers.append("set-cookie", cookie);
          return withCookie;
        }
        return new Response(null, {
          status: 303,
          headers: { location: "/setup", "set-cookie": cookie, "cache-control": "no-store" },
        });
      }
      return signInPage({
        action: "/setup/signin",
        heading: "Sign in to Bench Coach",
        intro: "Your email and the code you were given.",
      });
    }

    if (path === "/setup/signout") {
      const sessionId = readCookie(request, SESSION_COOKIE);
      if (sessionId) await endSession(env, sessionId);
      return new Response(null, {
        status: 303,
        headers: {
          location: "/setup/signin",
          "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
          "cache-control": "no-store",
        },
      });
    }

    if (path === "/setup" || path.startsWith("/setup/")) {
      // The connect page is the same for everyone, so it is readable signed out
      // and a coach can look at it before he commits to anything.
      if (path === "/setup/connect" && method === "GET") {
        return connectPage(originOf(request, env));
      }
      const sessionId = readCookie(request, SESSION_COOKIE);
      const coach = sessionId ? await sessionCoach(env, sessionId) : null;
      if (!coach) {
        return signInPage({
          action: "/setup/signin",
          heading: "Sign in to Bench Coach",
          intro: "Your email and the code you were given.",
        });
      }

      if (path === "/setup" && method === "GET") return setupHome(env, coach);
      if (path === "/setup/roster") {
        return method === "POST"
          ? rosterPreview(env, coach, await request.formData())
          : rosterPage(env, coach);
      }
      if (path === "/setup/roster/confirm" && method === "POST") {
        return rosterConfirm(env, coach, await request.formData());
      }
      if (path === "/setup/schedule") {
        return method === "POST"
          ? schedulePreview(env, coach, await request.formData())
          : schedulePage(env, coach);
      }
      if (path === "/setup/schedule/confirm" && method === "POST") {
        return scheduleConfirm(env, coach, await request.formData());
      }
      if (path === "/setup/facts") {
        return method === "POST"
          ? factsPreview(env, coach, await request.formData())
          : factsPage(env, coach);
      }
      if (path === "/setup/facts/confirm" && method === "POST") {
        return factsConfirm(env, coach, await request.formData());
      }
      if (path === "/setup/philosophy") {
        return method === "POST"
          ? philosophySave(env, coach, await request.formData())
          : philosophyPage(env, coach);
      }
      if (path === "/setup/delete") {
        return method === "POST"
          ? deleteConfirm(env, coach, await request.formData())
          : deletePage(env, coach);
      }
      return notFound();
    }

    /* ---- admin -------------------------------------------------- */

    if (path.startsWith("/admin/")) {
      if (!adminOk(request, env)) {
        return json({ error: "This endpoint needs the admin bearer token." }, 401);
      }
      if (path === "/admin/opponent_facts" && method === "POST") {
        let payload: any;
        try {
          payload = await request.json();
        } catch {
          return json({ error: "Body must be JSON." }, 400);
        }
        const facts: AdminFact[] = Array.isArray(payload) ? payload : payload?.facts;
        if (!Array.isArray(facts)) {
          return json({ error: "Send either an array of facts or an object with a facts array." }, 400);
        }
        const bad = facts.findIndex(
          (f) => !f || !f.opponent || !f.pitcher || !f.fact_id || !f.label,
        );
        if (bad !== -1) {
          return json(
            {
              error: `Row ${bad} is missing a required field. Each fact needs opponent, pitcher, fact_id and label, plus value and n.`,
            },
            400,
          );
        }
        try {
          const written = await upsertFacts(env, facts);
          return json({ written });
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "Write failed." }, 400);
        }
      }
      /*
       * The read. Everything that otherwise takes eight wrangler queries,
       * in one document, so the ops console on the tailnet can render it
       * without a database binding of its own. Read only, no caching, and it
       * carries no credential and no coach file: counts, identifiers and the
       * first eighty characters of a draft. See src/admin.ts for what is left
       * out on purpose.
       */
      if (path === "/admin/stats" && method === "GET") {
        return json(await adminStats(env));
      }
      /*
       * Issuing an invite. /admin/invite is the documented name and
       * it keeps working; /admin/invites is the same thing under the plural
       * the console posts to. One implementation, two spellings, because a
       * command in a runbook that stops working is worse than an alias.
       *
       * The code comes back once. It is stored in the clear in the invites
       * table until it is redeemed, but nothing reads it back out to an
       * operator, so whoever creates it is the only one who sees it here.
       *
       * An optional program binds the code to an existing staff, and that is
       * the whole mechanism for adding a second coach to one. Name it either by
       * program_id, which /admin/stats prints, or by coach_email, which is what
       * the operator actually has in the conversation already happening. A code with
       * no program on it behaves exactly as every code did before programs
       * existed: it makes a new program for a new coach.
       */
      if ((path === "/admin/invite" || path === "/admin/invites") && method === "POST") {
        let note = "";
        let programId: string | null = null;
        let coachEmail = "";
        try {
          const body = (await request.json()) as any;
          note = String(body?.note ?? "");
          programId = body?.program_id ? String(body.program_id) : null;
          coachEmail = String(body?.coach_email ?? "");
        } catch {
          note = "";
        }
        if (!programId && coachEmail) {
          const coach = await coachByEmail(env, coachEmail);
          if (!coach) {
            return json({ error: `No coach on file for ${coachEmail}.` }, 404);
          }
          programId = coach.program_id;
        }
        if (programId && !(await programById(env, programId))) {
          // Refused rather than quietly issued unbound, because a code that was
          // meant to join a staff and silently starts a new one is how a second
          // coach ends up uploading the roster twice, which is the exact thing
          // this feature exists to stop.
          return json({ error: `No program with the id ${programId}.` }, 404);
        }
        const code = await createInvite(env, note, programId);
        return json({
          invite_code: code,
          note: note || null,
          program_id: programId,
          created_at: new Date().toISOString(),
        });
      }
      /*
       * The mail path. A Pages project cannot hold a send_email binding, so
       * the public site's coach intake form posts here instead of mailing
       * anybody itself. See src/notify.ts for what is and is not in a notice.
       */
      if (path === "/admin/notify" && method === "POST") {
        return handleNotify(request, env);
      }
      if (path === "/admin/reset_code" && method === "POST") {
        let coachId = "";
        try {
          coachId = String(((await request.json()) as any)?.coach_id ?? "");
        } catch {
          coachId = "";
        }
        const coach = coachId ? await coachById(env, coachId) : null;
        if (!coach) return json({ error: "No coach with that id." }, 404);
        return json({ coach_id: coach.id, sign_in_code: await resetSignInCode(env, coach.id) });
      }
      return json({ error: "No such admin endpoint." }, 404);
    }

    return notFound();
  },
};

/* ------------------------------------------------------------------ *
 * The MCP endpoint, behind a valid access token
 * ------------------------------------------------------------------ */

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = (ctx as unknown as { props: CoachProps }).props;
    if (!props?.coachId) {
      return unauthorized(
        request,
        env,
        "That token does not name a coach. Connect again.",
      );
    }

    /*
     * The token outlives the account. A coach who calls delete_my_data, or who
     * presses Delete everything on the setup page, still holds an access token
     * that the OAuth provider will happily accept until it expires. Without
     * this check every tool would answer him with an empty program, which is
     * issue F2's failure exactly: a coach told his roster is empty re-uploads
     * it, and that is how data comes back that he asked to have destroyed.
     *
     * One row read per MCP request buys that. It is the same read every tool
     * would have made anyway.
     */
    let coach;
    try {
      coach = await coachById(env, props.coachId);
    } catch {
      // D1 is unreachable. Say so. Never fall through to a tool, because a
      // tool that cannot read returns nothing, and nothing reads as empty.
      return json(
        {
          error:
            "Bench Coach cannot reach its database right now, so it cannot read this coach's files. " +
            "Nothing is lost and nothing has changed. Tell the coach it is an outage on the server side, " +
            "that his files are exactly where he left them, and that he should not upload anything again. " +
            "Try the same question in a few minutes.",
        },
        503,
      );
    }
    if (!coach) {
      return unauthorized(
        request,
        env,
        "This account has been deleted, so there is nothing here to read and this connection no longer works. " +
          "Do not tell the coach his files are empty, because that is not what happened: he deleted them, or " +
          "somebody with his sign-in did. If he wants to start again he needs a new invite code.",
      );
    }

    /*
     * The props are rebuilt from the row rather than trusted from the token.
     * Two reasons, and the second one is the live one: a token minted before
     * programs existed carries no programId at all, and a coach who is moved
     * onto a different staff must not keep reading his old one until his token
     * expires. The row is the truth, the read already happened above, and the
     * coach id in the token is still what decides whose row it is.
     */
    const current: CoachProps = {
      coachId: coach.id,
      programId: coach.program_id,
      email: coach.email,
      programLabel: coach.program_label ?? "",
    };
    return handleMcp(request, env, current);
  },
};

/**
 * A 401 that points at the protected resource metadata, which is what tells a
 * connector to send the coach back through sign-in rather than showing him a
 * generic failure. Issue F5.
 */
function unauthorized(request: Request, env: Env, message: string): Response {
  /*
   * The metadata pointer has to name the origin the client is actually talking
   * to, not the canonical one. PUBLIC_ORIGIN is the address we hand out, and
   * using it here would send a connector that reached the workers.dev fallback
   * off to the custom domain, whose tokens are a different audience. That is
   * issue A8 broken by the fix for issue F5, so this deliberately reads the
   * request. /health still advertises PUBLIC_ORIGIN, which is correct there:
   * that one is a recommendation and this one is a protocol pointer.
   */
  const origin = new URL(request.url).origin;
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "www-authenticate": `Bearer realm="benchcoach", error="invalid_token", error_description="${message.slice(0, 120).replace(/"/g, "")}", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    },
  });
}

export default new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: ["mcp"],
  // Every shipping MCP client does the authorization code flow with PKCE, which
  // is the only flow this server wants to exist. The implicit flow stays off.
  allowImplicitFlow: false,
  allowPlainPKCE: false,
});
