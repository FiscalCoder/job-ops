import type { Job } from "@shared/types";

/**
 * Fork: the most a job could score under the live scoring prompt, worked out without AI.
 * Each rule is switched on only when the prompt still states its cap, using the number the
 * prompt gives, so the prompt stays the one place the rules live. A live rule settles the
 * job's score as that upper bound (the AI's score would be at most the same cap); a watch-only
 * rule just logs what it would have done, until a week of logs shows it agrees with the AI.
 */
export type PrescoreRule =
  | "not-regular"
  | "no-listing"
  | "title-language"
  | "not-software"
  | "low-pay";

/** Rules certain enough to skip the AI now; the rest are watch-only. */
export const LIVE_RULES: ReadonlySet<PrescoreRule> = new Set([
  "not-regular",
  "no-listing",
]);

/** Below this bound the AI is skipped: no job capped under it can reach a 70 cutoff. */
export const SKIP_BELOW = 70;

export interface PrescoreRules {
  /** The bound each enabled rule gives, read from the prompt. */
  readonly bounds: Partial<Record<PrescoreRule, number>>;
  /** The prompt's own name for each cap, used in the stored reason. */
  readonly names: Partial<Record<PrescoreRule, string>>;
  readonly salaryFloorInr?: number;
  readonly inrPerUsd?: number;
}

export interface Prescore {
  readonly rule: PrescoreRule;
  readonly bound: number;
  readonly name: string;
  readonly live: boolean;
}

const CAP_NAMES: ReadonlyArray<[PrescoreRule, string]> = [
  ["not-regular", "not a regular job"],
  ["no-listing", "no listing to judge"],
  ["not-software", "not software development"],
  ["low-pay", "below current salary"],
];

const capOf = (prompt: string, name: string) => {
  const match = new RegExp(`"${name}",\\s*cap\\s*(\\d+)`, "i").exec(prompt);
  return match?.[1] ? Number(match[1]) : undefined;
};
const partMax = (prompt: string, part: string, fallback: number) => {
  const match = new RegExp(`${part}:\\s*0\\s*-\\s*(\\d+)`, "i").exec(prompt);
  return match?.[1] ? Number(match[1]) : fallback;
};

/** The rules the prompt still states, with its numbers. */
export function rulesFromPrompt(prompt: string): PrescoreRules {
  const bounds: Partial<Record<PrescoreRule, number>> = {};
  const names: Partial<Record<PrescoreRule, string>> = {};
  for (const [rule, name] of CAP_NAMES) {
    const cap = capOf(prompt, name);
    if (cap !== undefined) {
      bounds[rule] = cap;
      names[rule] = name;
    }
  }
  // "A non-JavaScript language … named in the job title … about 15": Skills at most that.
  const titleLine = /named in the job title[^\n]*?about (\d+)/i.exec(prompt);
  if (titleLine?.[1]) {
    bounds["title-language"] =
      Number(titleLine[1]) +
      partMax(prompt, "Experience", 30) +
      partMax(prompt, "Location", 20);
    names["title-language"] = "non-JavaScript language in the title";
  }
  const floor = /below INR\s*(\d+)\s*LPA/i.exec(prompt);
  const usd = /about\s*(\d+)\s*INR per USD/i.exec(prompt);
  return {
    bounds,
    names,
    ...(floor?.[1] ? { salaryFloorInr: Number(floor[1]) * 100_000 } : {}),
    ...(usd?.[1] ? { inrPerUsd: Number(usd[1]) } : {}),
  };
}

const NOT_REGULAR =
  /\b(intern|internship|trainee|apprentice|apprenticeship|co-?founder)\b|\bgraduate program(me)?\b|\btalent (pool|community)\b|\b(general|open) application\b|\bfuture opportunit/i;
const INFRA_TITLE =
  /\b(sre|devops|dev ops|platform|infrastructure|infra|cloud|reliability)\b/i;
const NON_JS_WORD =
  /\b(java|python|golang|kotlin|ruby|rails|php|scala|rust|elixir|swift|ios|android|flutter|dart|angular|django|spring|laravel|perl|dotnet)\b/i;
const NON_JS_SYMBOL = /(^|[^a-z0-9])(c\+\+|c#|\.net|asp\.net)(?![a-z0-9])/i;
// "Go" counts only next to Developer/Engineer ("Go Developer"), never "Go-to-market".
const GO_LANGUAGE = /\bgo\s+(developer|engineer|programmer)\b|\(go\)/i;
const NOT_SOFTWARE_TITLE =
  /\b(sales|account executive|account manager|recruiter|recruiting|talent acquisition|marketing|product manager|project manager|program manager|designer|customer support)\b/i;
const SOFTWARE_TITLE = /\b(developer|software|sde|programmer|engineering)\b/i;
/** Years of pay per salary interval, for converting to an annual figure. */
const PER_YEAR: Record<string, number> = {
  year: 1,
  yearly: 1,
  annual: 1,
  annually: 1,
  month: 12,
  monthly: 12,
  week: 52,
  weekly: 52,
  day: 260,
  daily: 260,
  hour: 2080,
  hourly: 2080,
};

function annualInr(job: Job, rules: PrescoreRules): number | null {
  const top = job.salaryMaxAmount;
  if (typeof top !== "number" || !(top > 0)) return null;
  const currency = (job.salaryCurrency ?? "").trim().toUpperCase();
  const rate =
    currency === "INR" ? 1 : currency === "USD" ? rules.inrPerUsd : undefined;
  const perYear = PER_YEAR[(job.salaryInterval ?? "").trim().toLowerCase()];
  return rate && perYear ? top * perYear * rate : null;
}

function firedRules(job: Job, rules: PrescoreRules): PrescoreRule[] {
  const title = job.title ?? "";
  const fired: PrescoreRule[] = [];
  if (NOT_REGULAR.test(title)) fired.push("not-regular");
  if ((job.jobDescription ?? "").trim().length < 50) fired.push("no-listing");
  if (
    !INFRA_TITLE.test(title) &&
    (NON_JS_WORD.test(title) ||
      NON_JS_SYMBOL.test(title) ||
      GO_LANGUAGE.test(title))
  )
    fired.push("title-language");
  if (NOT_SOFTWARE_TITLE.test(title) && !SOFTWARE_TITLE.test(title))
    fired.push("not-software");
  const pay = annualInr(job, rules);
  if (pay !== null && rules.salaryFloorInr && pay < rules.salaryFloorInr)
    fired.push("low-pay");
  return fired.filter((rule) => rules.bounds[rule] !== undefined);
}

/** Every enabled rule this job triggers, lowest bound first. */
export function prescoreJob(job: Job, rules: PrescoreRules): Prescore[] {
  return firedRules(job, rules)
    .map((rule) => ({
      rule,
      bound: rules.bounds[rule] as number,
      name: rules.names[rule] ?? rule,
      live: LIVE_RULES.has(rule),
    }))
    .sort((a, b) => a.bound - b.bound);
}

/** The stored reason, in settleScore's "capped at N: …" form. */
export const prescoreReason = (hit: Prescore) =>
  `capped at ${hit.bound}: ${hit.name} — pre-scored without AI (upper bound); Rescore for an exact score`;

/** Jobs most likely to score well first, so a usage limit leaves the likely-low ones unscored. */
export function orderForScoring<T extends Job>(
  jobs: readonly T[],
  rules: PrescoreRules,
): T[] {
  const ceiling = (job: T) => prescoreJob(job, rules)[0]?.bound ?? 100;
  return jobs
    .map((job, index) => ({ job, index, ceiling: ceiling(job) }))
    .sort((a, b) => b.ceiling - a.ceiling || a.index - b.index)
    .map(({ job }) => job);
}
