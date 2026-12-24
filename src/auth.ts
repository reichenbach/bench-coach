/**
 * Signing a coach in, and the consent screen an MCP client sends him to.
 *
 * How a coach gets an account, and the trade-off, written down on purpose:
 *
 * There is no email sending anywhere in this server. No verification link, no
 * password reset, no magic link, no SMTP credential, no third party with a copy
 * of a coach's address. That is deliberate. It costs nothing to run, it cannot
 * leak an inbox, and it means the whole account system is two short tables.
 *
 * What it costs: the operator issues an invite code out of band, in the
 * conversation already happening with that coach. On first sign-in the coach types his
 * email and that invite code, and the server shows him a returning code once,
 * on screen. That returning code is what he uses from then on. It is stored as
 * an HMAC, so nobody, including the operator, can look it up later. A coach
 * who loses it does not get it mailed to him; he asks the operator, who issues a new invite or
 * resets the code from the admin endpoint, and the coach writes the new one
 * down. For a small number of coaches the operator knows, that is a
 * text message. At a few hundred it would not be, and that is the point at
 * which this design gets replaced rather than stretched.
 *
 * The email address is an identifier here and nothing else. It is never
 * verified, because nothing is ever sent to it.
 */

import {
  checkSignInCode,
  clearSignInAttempts,
  coachByEmail,
  newSession,
  normalizeEmail,
  recentSignInFailures,
  recordSignInAttempt,
  redeemInvite,
  SIGNIN_MAX_FAILURES,
  SIGNIN_WINDOW_MINUTES,
} from "./db";
import { sign, unsign } from "./crypto";
import { escapeHtml, banner, page } from "./ui";
import type { CoachRow, Env } from "./types";

export const SESSION_COOKIE = "bc_session";

export function cookieHeader(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * The sign-in form, used by both the OAuth flow and /setup
 * ------------------------------------------------------------------ */

export interface SignInOptions {
  action: string;
  heading: string;
  intro: string;
  hidden?: Record<string, string>;
  error?: string;
}

export function signInPage(options: SignInOptions): Response {
  const hidden = Object.entries(options.hidden ?? {})
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  return page({
    title: "Sign in",
    status: options.error ? 400 : 200,
    body: `
<h1>${escapeHtml(options.heading)}</h1>
<p class="lede">${escapeHtml(options.intro)}</p>
${options.error ? banner("bad", options.error) : ""}
<div class="card">
<form method="post" action="${escapeHtml(options.action)}">
  ${hidden}
  <label for="email">Your email</label>
  <input type="email" id="email" name="email" required autocomplete="email"
         autocapitalize="off" spellcheck="false" inputmode="email">
  <p class="note">This is how the server tells one coach from another. Nothing is ever sent to it.</p>

  <label for="code">Your code</label>
  <input type="text" id="code" name="code" required autocomplete="one-time-code"
         autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH-JKLM">
  <p class="note">First time in, this is the invite code you were given. After that it is the returning code
     you were shown on screen. Dashes and lower case are fine.</p>

  <label for="program">Program name (first time only)</label>
  <input type="text" id="program" name="program" autocomplete="off"
         placeholder="How you want it referred to">
  <p class="note">Only used the first time, and only so answers can name your program.</p>

  <button type="submit">Sign in</button>
</form>
</div>
<p class="note">No code? The person who set this up for you issues them by hand.
There is no email step here and nothing to reset by link.</p>
`,
  });
}

export interface SignInOutcome {
  coach: CoachRow | null;
  /** Shown once, on screen, and never recoverable afterwards. */
  newCode: string | null;
  error: string | null;
}

/**
 * One code field does both jobs. Try it as this coach's returning code first,
 * then as an unused invite. A coach on a phone should not have to know which
 * kind of code he is holding.
 */
export async function signIn(
  env: Env,
  email: string,
  code: string,
  program: string,
): Promise<SignInOutcome> {
  const address = normalizeEmail(email);
  if (!address || !address.includes("@")) {
    return { coach: null, newCode: null, error: "That does not look like an email address." };
  }
  if (!code.trim()) {
    return { coach: null, newCode: null, error: "Type the code you were given." };
  }

  // Issue A4. Count the failures per address before anything else happens, so
  // a script cannot walk the code space while a coach is asleep. A person who
  // fat fingers a code on a phone six times in ten minutes waits a few minutes
  // and is told so in plain words, which is the right trade.
  if ((await recentSignInFailures(env, address)) >= SIGNIN_MAX_FAILURES) {
    return {
      coach: null,
      newCode: null,
      error:
        `Too many tries on ${address} in the last few minutes, so this address is paused for about ${SIGNIN_WINDOW_MINUTES} minutes. ` +
        "Nothing is wrong with your account. Wait it out and try again, or ask for a fresh code if you think you have the wrong one.",
    };
  }

  const existing = await coachByEmail(env, address);
  if (existing) {
    const coach = await checkSignInCode(env, address, code);
    if (coach) {
      await clearSignInAttempts(env, address);
      return { coach, newCode: null, error: null };
    }
    await recordSignInAttempt(env, address, false);
    return {
      coach: null,
      newCode: null,
      // Issue A4 asks which of the two did not match, and this says it: the
      // address is known, so it is the code that is wrong.
      error:
        "That email is already set up here, so the address is right and the code is not. Use the returning code you were shown on screen the first time, not the invite code. If you do not have it, ask for a new one.",
    };
  }

  const created = await redeemInvite(env, address, code, program.trim());
  if (created) {
    await clearSignInAttempts(env, address);
    return { coach: created.coach, newCode: created.signInCode, error: null };
  }
  await recordSignInAttempt(env, address, false);
  return {
    coach: null,
    newCode: null,
    error:
      "That code is not a live invite, and that email address is not set up here yet. Check both for a typo. " +
      "Each invite works once, so if you have already signed in with it, the code you want is the returning code you were shown afterwards.",
  };
}

/** Start a browser session and hand back the cookie for it. */
export async function startSession(env: Env, coach: CoachRow): Promise<string> {
  const id = await newSession(env, coach.id);
  return cookieHeader(id, 30 * 86400);
}

/* ------------------------------------------------------------------ *
 * The page a coach sees exactly once
 * ------------------------------------------------------------------ */

export function returningCodePage(code: string, continueTo: string, hidden: Record<string, string>): Response {
  const fields = Object.entries(hidden)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  return page({
    title: "Write this down",
    body: `
<h1>Write this code down now</h1>
<p class="lede">This is your returning code. It is how you sign in from now on, and this is the only
time it is shown.</p>
<div class="card">
  <p class="codebox">${escapeHtml(code)}</p>
  <p class="note">Put it in your phone notes, or your password manager, or on the inside of your lineup card.
  The server keeps a scrambled copy it cannot read back, so nobody can look this up for you later.
  If you lose it, ask for a new invite and you will be given a new one.</p>
</div>
<form method="post" action="${escapeHtml(continueTo)}">
  ${fields}
  <button type="submit">I wrote it down, keep going</button>
</form>
`,
  });
}

/* ------------------------------------------------------------------ *
 * Consent
 * ------------------------------------------------------------------ */

export function consentPage(
  clientName: string,
  coachEmail: string,
  state: string,
  error?: string,
): Response {
  return page({
    title: "Connect",
    body: `
<h1>Connect ${escapeHtml(clientName)} to Bench Coach</h1>
${error ? banner("bad", error) : ""}
<p class="lede">Signed in as ${escapeHtml(coachEmail)}.</p>
<div class="card">
  <p><strong>${escapeHtml(clientName)}</strong> is asking to read your Bench Coach data. If you say yes it will be able to:</p>
  <ul>
    <li>Read your roster, your schedule and your messaging philosophy.</li>
    <li>Read the scouting facts on file for the opponents you play.</li>
    <li>Write a draft message into your review queue, which nobody sees but you.</li>
    <li>Delete everything you have here, but only if you tell it to, in those words.</li>
  </ul>
  <p>It cannot send a message, an email or a text. Nothing here can. There is no send path in this server.</p>
  <p class="note">You can end this at any time by deleting your data at /setup/delete, or by removing the
  connector in the app you are connecting.</p>
  <form method="post" action="/authorize/approve">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <button type="submit" name="decision" value="approve">Yes, connect it</button>
    <button type="submit" name="decision" value="deny" class="quiet">No</button>
  </form>
</div>
`,
  });
}

/** The signed blob that carries the OAuth request across the sign-in pages. */
export async function packState<T>(env: Env, payload: T): Promise<string> {
  return sign(env.OAUTH_SIGNING_KEY, payload);
}

export async function unpackState<T>(env: Env, token: string): Promise<T | null> {
  return unsign<T>(env.OAUTH_SIGNING_KEY, token);
}
