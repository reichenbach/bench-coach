/**
 * Pulling the claims out of a sentence.
 *
 * This is the yds_graph post-check, moved into the worker. Every number in a
 * numeric answer has to trace back to a number a tool actually served. The
 * exceptions are the same short list, and they are all identifiers rather than
 * claims: a fact id, a pitcher id, a ball-strike count, a calendar date, a
 * jersey number written with a hash. Nothing else is exempt, and widening this
 * list to make an answer pass is the change that defeats the whole file.
 */

const CITATION = /\[(f\d+|[a-z]+\d+)\]/g;
const IDENTIFIER = /\b[A-Z]{2,}-\d+\b/g;
const COUNT_NOTATION = /\b[0-3]-[0-2]\b/g;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const US_DATE = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g;
const JERSEY = /#\d{1,2}\b/g;
const NUMBER = /\d+(?:\.\d+)?/g;

/** How close a number has to be to a served number to count as the same one. */
export const TOLERANCE = 0.05;

export function numbersIn(text: string): number[] {
  const stripped = String(text ?? "")
    .replace(CITATION, " ")
    .replace(IDENTIFIER, " ")
    .replace(ISO_DATE, " ")
    .replace(US_DATE, " ")
    .replace(COUNT_NOTATION, " ")
    .replace(JERSEY, " ");
  return (stripped.match(NUMBER) ?? []).map(Number);
}

export function citedIds(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(CITATION)) out.push(m[1]);
  return out;
}

export function matches(value: number, served: number): boolean {
  return Math.abs(value - served) <= TOLERANCE;
}

/* ------------------------------------------------------------------ *
 * The same idea, applied to names
 *
 * Issue D2 in docs/coach_issues.md asks for this in so many words: "any name in
 * an answer should be checkable against the roster the same way a number is
 * checked." It was not implemented, and the coach simulation showed exactly why
 * it needs to be. gemma3:4b, asked for a parent note about a travel change,
 * wrote a fluent and completely invented one naming an opponent called the
 * Wildcats, a Northwood Park and a Memorial Field. None of the three exist in
 * any file. check_numbers passed it, because there was no number in it.
 *
 * A number is easy: it either traces to a served number or it does not. A name
 * is harder, because English capitalizes the front of a sentence and the days
 * of the week. So this is deliberately conservative. It skips the first word of
 * every sentence, it skips a long list of ordinary words, and it only reports a
 * capitalized word that looks like it is being used as somebody or somewhere.
 * A missed invention is the failure mode this accepts; a false alarm that makes
 * a model delete a real word from its answer is worse.
 * ------------------------------------------------------------------ */

/**
 * Words that are capitalized in ordinary writing and are not a person or a
 * place. Days, months, the server's own vocabulary, and the words that begin a
 * clause often enough to slip past the sentence-start rule.
 */
const NOT_A_NAME = new Set(
  (
    "the a an and or but so if then when while because although this that these those there here " +
      "i you he she it we they his her their our your my me him them us " +
      "monday tuesday wednesday thursday friday saturday sunday " +
      "january february march april may june july august september october november december " +
      "jan feb mar apr jun jul aug sep sept oct nov dec " +
      "bench coach draft not sent review parents players staff internal program roster schedule " +
      "philosophy facts fact note notes game games series opponent opponents pitcher pitchers " +
      "left right switch home away neutral bats throws positions position players player " +
      "yes no none nothing every all both first second third next last " +
      "pass fail ok yours mine hello thanks thank please " +
      "bus travel practice field park time date day today tomorrow tonight weekend " +
      "he'll they'll we'll it's here's there's"
  ).split(/\s+/),
);

/**
 * Capitalized words in a draft answer that read as a person or a place.
 *
 * Returns candidates, not verdicts. The caller decides what counts as known,
 * because only the caller knows this coach's roster and schedule.
 */
export function namesIn(text: string): string[] {
  const found = new Set<string>();
  // Sentence by sentence, so the first word of each can be skipped.
  for (const sentence of String(text ?? "").split(/(?<=[.!?:\n])\s+/)) {
    const words = sentence.match(/\b[A-Z][A-Za-z'’-]{2,}\b/g) ?? [];
    const firstWord = sentence.trim().split(/\s+/)[0]?.replace(/[^A-Za-z'’-]/g, "");
    for (const word of words) {
      if (word === firstWord) continue;
      if (NOT_A_NAME.has(word.toLowerCase())) continue;
      // A word in shouting caps is a heading or an acronym, not a person.
      if (word === word.toUpperCase()) continue;
      found.add(word);
    }
  }
  return [...found];
}

/** "St. Mary's" and "st marys" are the same school on two different files. */
export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Is this candidate accounted for by something on file?
 *
 * A roster name of "Alex Cedar" accounts for "Alex" and for "Cedar", because a
 * coach and a model both use half a name constantly. An opponent of
 * "Opponent A" accounts for "Opponent".
 */
export function knownName(candidate: string, known: string[]): boolean {
  const wanted = normalizeName(candidate);
  if (!wanted) return true;
  for (const entry of known) {
    if (normalizeName(entry) === wanted) return true;
    for (const part of entry.split(/[\s,'’-]+/)) {
      if (part && normalizeName(part) === wanted) return true;
    }
  }
  return false;
}
