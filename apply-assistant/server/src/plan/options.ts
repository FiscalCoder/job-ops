import Fuse from "fuse.js";
import type { FieldOption } from "./gh-schema.js";
import { raceChoices } from "./race-choices.js";
import { bestRange } from "./ranges.js";

/**
 * Picks a form option for a wanted value. Same ranking that worked in the M0 spike
 * (exact > starts-with > whole word > contains), with fuse.js only for near-miss spellings.
 */

const FUZZY_THRESHOLD = 0.25;

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "High School Diploma" holds the word "Diploma", and is no PG Diploma: only for an answer that is high school. */
const HIGH_SCHOOL = /\b(high school|ged|higher secondary|secondary school)\b/i;
/** The choices an answer may take: a diploma never gets the high school one. */
export const withoutHighSchool = <T>(choices: readonly T[], wanted: string, labelOf: (choice: T) => string): readonly T[] =>
  /diploma/i.test(wanted) && !HIGH_SCHOOL.test(wanted) ? choices.filter((c) => !HIGH_SCHOOL.test(labelOf(c))) : choices;

function rank(label: string, wanted: string): number {
  if (label === wanted) return 4;
  if (label.startsWith(`${wanted} `) || label.startsWith(wanted)) return 3;
  if (new RegExp(`\\b${escapeRegExp(wanted)}\\b`).test(label)) return 2;
  if (label.includes(wanted)) return 1;
  return 0;
}

export function pickOption(
  all: readonly FieldOption[],
  wanted: string,
): FieldOption | null {
  const options = raceChoices(withoutHighSchool(all, wanted, (o) => o.label), wanted, (o) => o.label);
  const target = norm(wanted);
  if (!target || options.length === 0) return null;

  const ranked = options
    .map((option) => ({ option, score: rank(norm(option.label), target) }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || a.option.label.length - b.option.label.length,
    );
  if (ranked[0]) return ranked[0].option;

  const fuse = new Fuse(options as FieldOption[], {
    keys: ["label"],
    threshold: FUZZY_THRESHOLD,
    ignoreLocation: true,
    includeScore: true,
  });
  const near = fuse.search(wanted.trim())[0]?.item;
  if (near) return near;
  const range = bestRange(
    options.map((o) => o.label),
    wanted,
  );
  return range === null ? null : (options[range] ?? null);
}

export function pickOptions(
  options: readonly FieldOption[],
  wanted: readonly string[],
): { picked: FieldOption[]; missing: string[] } {
  const results = wanted.map((w) => ({
    wanted: w,
    option: pickOption(options, w),
  }));
  return {
    picked: results.flatMap((r) => (r.option ? [r.option] : [])),
    missing: results.filter((r) => !r.option).map((r) => r.wanted),
  };
}

const DECLINE =
  /(decline|prefer not|rather not|don'?t wish|do not wish|don'?t want|do not want|not to (answer|say|disclose))/i;

export function findDeclineOption(
  options: readonly FieldOption[],
): FieldOption | null {
  return options.find((o) => DECLINE.test(o.label.replace(/’/g, "'"))) ?? null;
}
