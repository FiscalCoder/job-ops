import { bestCountryOption, showsCountry } from "./countries";
import { raceChoices } from "../../../server/src/plan/race-choices";
import { bestRange } from "../../../server/src/plan/ranges";
import { bestEquivalentOption } from "./equivalents";

/** Timing and option matching that every driver (and site help) shares. */

export const OPTION_WAIT_MS = 5_000;
export const POLL_MS = 120;
export const FORM_WAIT_MS = 15_000;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const digits = (s: string) => s.replace(/\D/g, "");

/** At most a country code in front: "+91 79048 95653" shows "7904895653", "4000004000000" doesn't show "4000000". */
const MAX_PREFIX_DIGITS = 3;

/** The field holds the same number: its digits, give or take a country code in front. */
export function sameNumber(shown: string, wanted: string): boolean {
  const got = digits(shown);
  const want = digits(wanted);
  return (
    want.length > 0 &&
    got.endsWith(want) &&
    got.length - want.length <= MAX_PREFIX_DIGITS
  );
}

/** A numbers-only field kept just the number of the answer ("4000000" for "4000000 INR per year"). */
export const keptNumber = (shown: string, wanted: string): boolean =>
  shown.trim() !== "" &&
  !/[a-z]/i.test(shown) &&
  digits(wanted).length > 0 &&
  digits(shown) === digits(wanted);

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** What a word can't start right after ("DR.Mr." is one word). */
const JOINS_BEFORE = /[\p{L}\p{N}.]/u;

/**
 * `part` appears in `whole` as whole words: "+91" in "India +91", but not "male" in "female",
 * "+91" in "+9+91" or "Mr." in "DR.Mr.".
 */
export function containsWords(whole: string, part: string): boolean {
  if (!part) return false;
  for (
    let at = whole.indexOf(part);
    at >= 0;
    at = whole.indexOf(part, at + 1)
  ) {
    const before = whole[at - 1] ?? " ";
    const after = whole[at + part.length] ?? " ";
    if (!JOINS_BEFORE.test(before) && !WORD_CHAR.test(after)) return true;
  }
  return false;
}

/** "High School Diploma" holds the word "Diploma", and is no PG Diploma: only for an answer that is high school. */
const HIGH_SCHOOL = /\b(high school|ged|higher secondary|secondary school)\b/i;

/**
 * Dropdown option ranking: exact > starts-with > whole word > contains (as whole words, so
 * "Male" never picks "Female"). Among options starting with your answer, one where it's
 * followed by punctuation ("Bengaluru, Karnataka", "India +91") is the place itself; one
 * where another word follows ("Bengaluru Rural") ranks just below.
 */
export function rankOption(label: string, wanted: string): number {
  const s = label.toLowerCase().replace(/\s+/g, " ").trim();
  const w = wanted.toLowerCase().replace(/\s+/g, " ").trim();
  if (!w) return 9;
  if (s === w) return 0;
  if (/diploma/.test(w) && HIGH_SCHOOL.test(s) && !HIGH_SCHOOL.test(w)) return 9;
  if (s.startsWith(w))
    return /^ [\p{L}\p{N}]/u.test(s.slice(w.length)) ? 1.5 : 1;
  const words = (t: string) => ` ${t.replace(/[^a-z0-9]+/g, " ").trim()} `;
  if (words(s).includes(words(w))) return 2;
  if (containsWords(s, w)) return 3;
  return 9;
}

/** Each choice's rank for your answer; a race only among the choices it may take by itself. */
const rankAll = (labels: readonly string[], wanted: string) =>
  raceChoices(labels.map((label, index) => ({ label, index })), wanted, (c) => c.label).map(
    ({ label, index }) => ({ index, rank: rankOption(label, wanted) }),
  );

export function bestOption(
  labels: readonly string[],
  wanted: string,
): number | null {
  const ranked = rankAll(labels, wanted)
    .filter((r) => r.rank < 9)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (labels[a.index]?.length ?? 0) - (labels[b.index]?.length ?? 0),
    );
  // Nothing words it the same: the same country another way ("+91" or "IN +91" for "India"),
  // the same degree, state or source as the list words it ("BS" for "B.Tech"), or the range
  // your number is in ("5–7 years" for "6").
  return (
    ranked[0]?.index ??
    bestCountryOption(labels, wanted) ??
    bestEquivalentOption(labels, wanted) ??
    bestRange(labels, wanted) ??
    lookalikeOption(labels, wanted)
  );
}

/** Capital I as small l, then lower case: "LinkedIn" and "Linkedln" become the same. */
const lookalike = (text: string) =>
  text.replace(/I/g, "l").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The same wording but for a capital I typed as a small l, or the other way round: the two look
 * the same in most fonts, so a list typed by hand mixes them up ("Linkedln" for "LinkedIn").
 * The whole wording only; a small i is never an l ("Mail" isn't "Mall").
 */
export function sameButLookalike(label: string, wanted: string): boolean {
  const w = lookalike(wanted);
  return w !== "" && lookalike(label) === w;
}

/** Last of all, when nothing else matched: the option that is your answer but for I and l. */
function lookalikeOption(labels: readonly string[], wanted: string): number | null {
  const at = labels.findIndex((label) => sameButLookalike(label, wanted));
  return at >= 0 ? at : null;
}

/**
 * The best option for your answer and the plan's alternatives together ("Bachelor's Degree",
 * then your resume's "B.Com"): any of them as the list words it comes first, in their order,
 * and only then one of them worded another way. So the level never wins a subject guess over
 * your own degree, which the list may well have.
 */
export function bestOptionAmong(
  labels: readonly string[],
  candidates: readonly string[],
): number | null {
  const tried = candidates.filter((c) => c.trim());
  for (const candidate of tried) {
    const direct = rankAll(labels, candidate)
      .filter((r) => r.rank < 9)
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          (labels[a.index]?.length ?? 0) - (labels[b.index]?.length ?? 0),
      )[0];
    if (direct) return direct.index;
  }
  for (const candidate of tried) {
    const other =
      bestCountryOption(labels, candidate) ??
      bestEquivalentOption(labels, candidate) ??
      bestRange(labels, candidate);
    if (other !== null) return other;
  }
  for (const candidate of tried) {
    const alike = lookalikeOption(labels, candidate);
    if (alike !== null) return alike;
  }
  return null;
}

/** Words that don't change what a choice means ("Bachelor of Science" = "Bachelors Science"). */
const SMALL_WORDS = new Set(["and", "the", "of", "in", "for", "with", "a", "an", "&"]);

const wordSet = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}+#]+/u)
      .filter((w) => w && !SMALL_WORDS.has(w))
      .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)),
  );

/**
 * The same words in any order ("Management Information Systems" for "Information System
 * Management"): plurals and small words aside, none more and none fewer.
 */
export function sameWords(label: string, wanted: string): boolean {
  const a = wordSet(label);
  const b = wordSet(wanted);
  return a.size > 0 && a.size === b.size && [...a].every((w) => b.has(w));
}

/** What kind of school it is, not which one. */
const SCHOOL_KIND = /\b(college|university|institute|institution|school|academy)\b/gi;
/** Fewer distinctive words than this could be two different schools ("Loyola College"). */
const MIN_SCHOOL_WORDS = 3;

/**
 * The same school under another kind: "Saint Example Mission University" for
 * "… College". Only for a name of several words of its own, all the same in both.
 */
export function sameSchool(label: string, wanted: string): boolean {
  const name = (text: string) => text.replace(SCHOOL_KIND, " ");
  if (name(label) === label || name(wanted) === wanted) return false;
  return wordSet(name(wanted)).size >= MIN_SCHOOL_WORDS && sameWords(name(label), name(wanted));
}

/**
 * Among every choice seen (across searches), the one that is your answer: as the list words
 * it (bestOption), else the same words in another order, else the same school called a
 * university, not a college. Null when none is: Claude picks then.
 */
export function bestFound(found: readonly string[], wanted: string): string | null {
  const index = bestOption(found, wanted);
  if (index !== null) return found[index] ?? null;
  return (
    found.find((label) => sameWords(label, wanted)) ??
    found.find((label) => sameSchool(label, wanted)) ??
    null
  );
}

/** An answer's words worth searching a list for on their own ("Machine", "Learning"). */
export function searchWords(wanted: string, max = 4): string[] {
  return [
    ...new Set(
      wanted
        .split(/[^\p{L}\p{N}+#.]+/u)
        .filter((w) => w.length > 2 && !SMALL_WORDS.has(w.toLowerCase())),
    ),
  ].slice(0, max);
}

/**
 * Read-back for a dropdown: some widgets show only part of the chosen option (the phone
 * country picker shows "+91" for "India +91"), so either containing the other as whole
 * words counts ("Female" doesn't show "Male").
 */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A job's month as planned ("09/2025", "2025-09" or "2025-09-01") and a date the field shows in
 * the same month: "09/01/2025", "2025-09-01", "Sep 2025". Day-first dates ("01/09/2025") aren't
 * read as a match: they're ambiguous, so the usual pick decides.
 */
export function sameMonth(shown: string, wanted: string): boolean {
  const w = wanted.trim();
  const planned = /^(\d{1,2})\/(\d{4})$/.exec(w) ?? /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(w);
  if (!planned) return false;
  const [a = "", b = ""] = planned.slice(1);
  const [year, month] = a.length === 4 ? [Number(a), Number(b)] : [Number(b), Number(a)];
  const s = shown.trim().toLowerCase();
  const us = /^(\d{1,2})\/\d{1,2}\/(\d{4})$/.exec(s);
  if (us) return Number(us[1]) === month && Number(us[2]) === year;
  const iso = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(s);
  if (iso) return Number(iso[1]) === year && Number(iso[2]) === month;
  const named = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s);
  return named !== null && MONTHS.indexOf(named[1] ?? "") + 1 === month && Number(named[2]) === year;
}

export function selectionMatches(shown: string, picked: string): boolean {
  const a = shown.trim().toLowerCase();
  const b = picked.trim().toLowerCase();
  // Nothing shown means nothing was chosen (e.g. text typed but the menu never closed).
  if (!a) return false;
  return (
    a === b ||
    containsWords(b, a) ||
    containsWords(a, b) ||
    // Its name twice (a flag's and the text's): "IndiaIndia".
    a === b + b ||
    // A phone field's country picker shows "+91" or "IN" for "India".
    showsCountry(shown, picked) ||
    // The list's own wording of it, with I and l mixed up: "Linkedln" shows "LinkedIn".
    sameButLookalike(shown, picked)
  );
}
