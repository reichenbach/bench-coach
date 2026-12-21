/** Signing and hashing. One key, used through HMAC-SHA256 for both jobs. */

const encoder = new TextEncoder();

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function encodeText(value: string): string {
  return toBase64Url(encoder.encode(value));
}

export function decodeText(value: string): string {
  return new TextDecoder().decode(fromBase64Url(value));
}

export async function hmac(secret: string, message: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await key(secret), encoder.encode(message));
  return toBase64Url(new Uint8Array(signature));
}

/** Constant time compare, so a wrong code leaks nothing through timing. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Pack a value plus its signature into one opaque form field or cookie. */
export async function sign(secret: string, payload: unknown): Promise<string> {
  const body = encodeText(JSON.stringify(payload));
  return `${body}.${await hmac(secret, body)}`;
}

export async function unsign<T>(secret: string, token: string): Promise<T | null> {
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!safeEqual(signature, await hmac(secret, body))) return null;
  try {
    return JSON.parse(decodeText(body)) as T;
  } catch {
    return null;
  }
}

/**
 * No O, no zero, no I, no one, and no L. The first four were already out. L
 * came out because docs/coach_issues.md A4 asked for it and the first cut kept
 * it anyway: a capital L in a sans-serif face on a phone is a one and an I, and
 * a coach reading a code off a screen at a field has no context to tell them
 * apart. Thirty one characters left, which is plenty.
 *
 * Existing codes are not affected. What is stored is an HMAC of the normalized
 * string, and normalizeCode still accepts every letter, so a code issued before
 * this change keeps working.
 */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A code a coach types on a phone. No look alike characters, grouped in fours. */
export function newCode(groups = 3): string {
  const want = groups * 4;
  const chars: string[] = [];
  // Rejection sampling rather than a modulo over 256, so no character is more
  // likely than another. The bar is the largest multiple of the alphabet that
  // fits in a byte.
  const bar = 256 - (256 % CODE_ALPHABET.length);
  while (chars.length < want) {
    const bytes = new Uint8Array(want);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= bar) continue;
      chars.push(CODE_ALPHABET[b % CODE_ALPHABET.length]);
      if (chars.length === want) break;
    }
  }
  const out: string[] = [];
  for (let i = 0; i < groups; i++) out.push(chars.slice(i * 4, i * 4 + 4).join(""));
  return out.join("-");
}

export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}
