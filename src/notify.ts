/**
 * The one place anything in this system sends mail to the operator.
 *
 * Why it lives here and not where the events happen: a Cloudflare Pages
 * project cannot hold a `send_email` binding. The public site's coach intake
 * form runs on Pages, so it cannot mail anybody itself. This worker can, so it
 * owns the binding and exposes one narrow endpoint, POST /admin/notify, behind
 * the same admin bearer token as the rest of /admin. The site posts a short
 * body to it and forgets about it.
 *
 * What goes in a notice: which coach, what happened, where to look. Never a
 * copy of what a coach typed. The mail is a nudge to open the console, and the
 * console is where the actual material is read.
 *
 * Everything sent leaves an audit row with tool='notify', so /admin/stats
 * shows whether the mail path is working without anybody reading an inbox.
 */

import { writeAudit } from "./db";
import type { Env } from "./types";

/** The verified Email Routing destination. Mail to anywhere else is refused
 *  by Cloudflare, so there is no address parameter on any of this. A placeholder
 *  here: set your own, and the same one in wrangler.toml. */
export const NOTIFY_TO = "operator@example.com";
/** A sender on the zone this worker's domain is on. It receives nothing; a
 *  reply goes to the Reply-To when a caller sets one. */
export const NOTIFY_FROM = "intake@yourdatascouting.com";

export const SUBJECT_MAX = 200;
export const TEXT_MAX = 10 * 1024;

export interface Notice {
  subject: string;
  text: string;
  replyTo?: string | null;
}

export interface SendResult {
  ok: boolean;
  /** The provider's own words when it refuses. Handed back to the caller as
   *  is, because "it did not send" without the reason is a dead end. */
  error?: string;
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

/**
 * Plain text and nothing else. A control character in a subject is how header
 * injection gets in, and a control character in a body is either a bug in the
 * caller or somebody trying something.
 */
function hasControlChars(value: string, allowNewlines: boolean): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9) continue;
    if (allowNewlines && (code === 10 || code === 13)) continue;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;.]+(\.[^\s@<>,;.]+)+$/;

/** Parse and check a request body. Returns either a notice or the sentence a
 *  caller gets back with a 400. */
export function readNotice(payload: unknown): { notice?: Notice; error?: string } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { error: "Body must be a JSON object with subject and text." };
  }
  const body = payload as Record<string, unknown>;

  if (typeof body.subject !== "string") return { error: "subject is required and must be a string." };
  const subject = body.subject.trim();
  if (!subject) return { error: "subject cannot be empty." };
  if (subject.length > SUBJECT_MAX) {
    return { error: `subject is longer than ${SUBJECT_MAX} characters.` };
  }
  if (hasControlChars(subject, false)) return { error: "subject must be one line of plain text." };

  if (typeof body.text !== "string") return { error: "text is required and must be a string." };
  const text = body.text;
  if (!text.trim()) return { error: "text cannot be empty." };
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > TEXT_MAX) return { error: `text is larger than ${TEXT_MAX} bytes.` };
  if (hasControlChars(text, true)) return { error: "text must be plain text." };

  let replyTo: string | null = null;
  if (body.reply_to !== undefined && body.reply_to !== null && body.reply_to !== "") {
    if (typeof body.reply_to !== "string") return { error: "reply_to must be a string." };
    replyTo = body.reply_to.trim();
    if (replyTo.length > 160 || !EMAIL_RE.test(replyTo)) {
      return { error: "reply_to does not look like an email address." };
    }
  }

  return { notice: { subject, text, replyTo } };
}

/* ------------------------------------------------------------------ *
 * The message
 * ------------------------------------------------------------------ */

function isAscii(value: string): boolean {
  for (const ch of value) if ((ch.codePointAt(0) ?? 0) > 127) return false;
  return true;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** RFC 2047, so a subject with a non-ASCII character in it does not arrive as
 *  mojibake or get the whole message rejected. */
function encodeSubject(subject: string): string {
  if (isAscii(subject)) return subject;
  return `=?UTF-8?B?${base64(new TextEncoder().encode(subject))}?=`;
}

/** Build the raw MIME by hand. One dependency fewer, and the message is small
 *  enough that a template is easier to read than a builder. */
export function buildMime(notice: Notice, messageId: string, date: Date): string {
  const body = notice.text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  const ascii = isAscii(body);
  const headers = [
    `From: YourDataScouting <${NOTIFY_FROM}>`,
    `To: <${NOTIFY_TO}>`,
    `Subject: ${encodeSubject(notice.subject)}`,
    `Message-ID: <${messageId}@yourdatascouting.com>`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Transfer-Encoding: ${ascii ? "7bit" : "base64"}`,
  ];
  if (notice.replyTo) headers.splice(2, 0, `Reply-To: <${notice.replyTo}>`);

  const payload = ascii
    ? body + "\r\n"
    : (base64(new TextEncoder().encode(body)).match(/.{1,76}/g) ?? []).join("\r\n") + "\r\n";

  return headers.join("\r\n") + "\r\n\r\n" + payload;
}

/* ------------------------------------------------------------------ *
 * Sending
 * ------------------------------------------------------------------ */

/**
 * Send one notice. Never throws: a notification that fails must not take down
 * whatever it was notifying about, so every caller gets a result object and
 * decides for itself how loud to be.
 */
export async function sendNotice(env: Env, notice: Notice): Promise<SendResult> {
  if (!env.EMAIL) {
    return { ok: false, error: "No EMAIL binding on this worker, so nothing was sent." };
  }
  try {
    const { EmailMessage } = await import("cloudflare:email");
    const raw = buildMime(notice, crypto.randomUUID(), new Date());
    await env.EMAIL.send(new EmailMessage(NOTIFY_FROM, NOTIFY_TO, raw));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Send failed." };
  }
}

/** Send, and leave the audit row either way. The note is the subject, which is
 *  by construction a label and not a coach's material. */
export async function sendAndAudit(env: Env, notice: Notice): Promise<SendResult> {
  const result = await sendNotice(env, notice);
  try {
    await writeAudit(
      env,
      // A notice is the server talking to the operator, not a coach doing something, so
      // the row belongs to nobody: no coach and no program.
      null,
      null,
      "notify",
      result.ok,
      result.ok ? notice.subject.slice(0, 120) : `${notice.subject.slice(0, 80)} | ${(result.error ?? "").slice(0, 120)}`,
    );
  } catch {
    // A notification is not worth failing a request over, and neither is its
    // bookkeeping. The mail either went or it did not; that is the real signal.
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * The endpoint
 * ------------------------------------------------------------------ */

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/**
 * POST /admin/notify. The bearer check has already happened at the /admin/
 * gate in src/index.ts, which is the same check every other admin route gets.
 *
 * 202 means handed to Cloudflare, not delivered; nothing here can know about
 * delivery. A refusal comes back with the provider's own text and a 502, so
 * the caller can put it in a log that a person will read.
 */
export async function handleNotify(request: Request, env: Env): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const { notice, error } = readNotice(payload);
  if (!notice) return json({ error }, 400);

  const result = await sendAndAudit(env, notice);
  if (!result.ok) return json({ error: result.error }, 502);
  return json({ queued: true, subject: notice.subject }, 202);
}

/* ------------------------------------------------------------------ *
 * The one event this worker notifies about itself
 * ------------------------------------------------------------------ */

/**
 * A coach finishing his first sign-in. That is the only thing in Bench Coach
 * worth a mail: it means a new account exists and somebody should look at it.
 *
 * A draft landing in review_queue deliberately does not send anything. The
 * coach reads his own drafts in his own assistant, and a mail per draft would
 * be a mail per conversation.
 */
export async function notifyFirstSignIn(
  env: Env,
  coach: { id: string; email: string; program_label: string | null },
): Promise<SendResult> {
  const label = (coach.program_label ?? "").trim() || "program not given";
  return sendAndAudit(env, {
    subject: `New Bench Coach sign-in: ${label}`,
    text: [
      `${label} signed in to Bench Coach for the first time.`,
      "",
      `Coach id: ${coach.id}`,
      `Email: ${coach.email}`,
      "",
      "Nothing needs doing. This is so a new account is never a surprise.",
    ].join("\n"),
  });
}
