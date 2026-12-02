import { normalizeCompanyName, normalizeJobTitle } from "./job-matching.js";
import { getCountryIso2Code } from "./location-support.js";

/**
 * Fork: the same role at the same company, however a board decorates the title. Ported from
 * freehire's jobhash.RoleKey, but a trailing clause is dropped only when it names a place or
 * work mode ("Software Engineer - Remote", "SDE 2, Bengaluru"), never a team or stack
 * ("Senior Engineer - Backend" stays apart from "- Frontend").
 */

const WORK_MODES = new Set([
  "remote",
  "hybrid",
  "onsite",
  "on",
  "site",
  "wfh",
  "office",
  "in",
  "from",
  "home",
  "work",
  "anywhere",
  "worldwide",
  "global",
  "based",
]);
/** The last ", x" / " - x" / " | x" / " @ x" / " – x" clause of a title. */
const TRAILING_CLAUSE = /^(.*?)\s*(?:,|\s[-–—|@]\s)\s*([^,|@–—]+)$/;

const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** True when every word of the clause is a work mode, a country, or a word of the job's location. */
function namesAPlace(clause: string, location: string | null | undefined) {
  const here = new Set(wordsOf(location ?? ""));
  const words = wordsOf(clause);
  return (
    words.length > 0 &&
    words.every(
      (word) =>
        WORK_MODES.has(word) ||
        here.has(word) ||
        (word.length >= 3 && getCountryIso2Code(word) !== null),
    )
  );
}

/** One spelling of the words boards write differently. */
const TITLE_SPELLINGS: ReadonlyArray<[RegExp, string]> = [
  [/\bfull stack\b/g, "fullstack"],
  [/\bback end\b/g, "backend"],
  [/\bfront end\b/g, "frontend"],
  [/\bsr\b/g, "senior"],
];

/** "Vanguard India", "Qualcomm India Private" and "Walmart Global Tech India" by their own name. */
function companyKey(name: string): string {
  const full = normalizeCompanyName(name);
  const core = full
    .replace(/\b(pvt|private|india|global tech)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return core || full;
}

/** The title with a trailing place clause dropped (when ≥2 words remain) and brackets unwrapped. */
export function roleKey(title: string, location?: string | null): string {
  let text = title;
  const clause = TRAILING_CLAUSE.exec(text);
  if (
    clause?.[1] &&
    clause[2] &&
    wordsOf(clause[1]).length >= 2 &&
    namesAPlace(clause[2], location)
  )
    text = clause[1];
  return TITLE_SPELLINGS.reduce(
    (out, [pattern, to]) => out.replace(pattern, to),
    normalizeJobTitle(text.replace(/[()[\]{}]/g, " ")),
  );
}

/** Company + role key: equal for reposts of one role. */
export function companyRoleKey(job: {
  employer: string;
  title: string;
  location?: string | null;
}): string {
  return `${companyKey(job.employer)}|${roleKey(job.title, job.location)}`;
}
