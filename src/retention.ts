/**
 * The retention rule.
 *
 * A coach can ask about an injured player and get a useful answer. What the
 * server will not do is keep the sentence. If a question or a draft touches
 * injury, health or eligibility, the answer goes back to the coach and nothing
 * about it is written to the database. The audit row for that call says
 * "not stored", so there is a record that the call happened and a record that
 * the words were not kept.
 *
 * This is the staff's own standing rule from the philosophy doc, enforced in
 * code rather than asked for in a prompt.
 */

/**
 * The words that fire the rule.
 *
 * The first cut of this list had the clinical words on it and none of the words
 * a coach types. A coach does not write "player injured". He writes "tweaked
 * his hamstring", "sore arm", "we shut him down", "he is in concussion
 * protocol". The coach simulation found this: a draft carrying "tweaked his
 * hamstring at practice" went into the review queue and stayed there, because
 * not one word in it was on the list. Body parts and the verbs that go with
 * them are the vocabulary this rule actually has to catch.
 *
 * Matching is substring and lower case, so a stem covers its whole family:
 * "injur" takes injury, injured and injuries.
 */
const FLAGGED = [
  // The clinical words.
  "injur",
  "hurt",
  "concussion",
  "protocol",
  "surgery",
  "mri",
  "x-ray",
  "xray",
  "doctor",
  "trainer",
  "medical",
  "diagnos",
  "rehab",
  "physical therapy",
  "cleared to play",
  "not cleared",
  // What a coach actually types.
  "tweak",
  "sore",
  "soreness",
  "strain",
  "sprain",
  "pulled a",
  "tightness",
  "swollen",
  "swelling",
  "bruis",
  "limping",
  "shut him down",
  "shut down",
  "day to day",
  "out for the",
  "banged up",
  "stinger",
  "sick",
  "illness",
  "flu",
  "fever",
  // Body parts, because that is how the sentence usually arrives.
  "hamstring",
  "shoulder",
  "elbow",
  "ucl",
  "tommy john",
  "oblique",
  "quad",
  "groin",
  "ankle",
  "knee",
  "wrist",
  "forearm",
  "labrum",
  "rotator cuff",
  "back spasm",
  // Eligibility.
  "eligibility",
  "eligible",
  "ineligible",
  "academic",
  "grades",
  "suspend",
  "suspension",
  "discipline",
  "transfer portal",
];

export function retentionFlagged(...texts: Array<string | null | undefined>): boolean {
  const haystack = texts.filter(Boolean).join(" ").toLowerCase();
  return FLAGGED.some((word) => haystack.includes(word));
}

/** The sentence a coach sees when the rule fires. Plain, and it says why. */
export const NOT_STORED_NOTE =
  "Health and eligibility detail is not written down here. This answer was given and nothing about it was stored.";

/** What the audit row says when the rule fires. */
export const AUDIT_NOT_STORED = "not stored";
