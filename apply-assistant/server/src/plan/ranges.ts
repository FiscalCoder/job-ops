/**
 * Your number among a list's ranges: "6" is in "5–7 years", 3000000 in "30 - 40 LPA". Tried
 * only after the answer itself matched no choice; null whenever it isn't clear-cut.
 */

type Unit = "years" | "months" | "weeks" | "days" | "lakh" | "";

const UNITS: readonly [RegExp, Unit][] = [
  [/\b(years?|yrs?)\b/, "years"],
  [/\b(months?|monthly)\b/, "months"],
  [/\bweeks?\b/, "weeks"],
  [/\bdays?\b/, "days"],
  [/\b(lpa|lakhs?|lacs?)\b/, "lakh"],
];
/** Another currency's or scale's numbers are never compared with yours. */
const OTHER_SCALE = /[$€£]|\b(usd|eur|gbp|crores?|cr|hour|hourly|hr)\b|\d\s*k\b/;
/** What may stand around the numbers of a range. */
const FILLER =
  /\b(years?|yrs?|months?|weeks?|days?|lpa|lakhs?|lacs?|of|experience|inr|rs|per annum|p\.?a\.?)\b|[₹.]/g;
const LAKH = 100_000;

const toNumber = (s: string): number => Number(s.replace(/,/g, ""));

/** The one unit a text names: a job's "6 years" isn't "6 months"; two units are unclear. */
function unitOf(text: string): Unit | null {
  const found = UNITS.filter(([re]) => re.test(text)).map(([, unit]) => unit);
  return found.length > 1 ? null : (found[0] ?? "");
}

interface Range {
  readonly low: number;
  readonly holds: (n: number) => boolean;
}

const NUMBER = String.raw`([\d,]+(?:\.\d+)?)`;
const RANGE = new RegExp(`^${NUMBER}(?:-|to)${NUMBER}$`);
const BELOW = new RegExp(`^(?:under|lessthan|below|<)${NUMBER}$`);
const UP_TO = new RegExp(`^(?:upto|<=)${NUMBER}$`);
const FROM = new RegExp(`^${NUMBER}(?:\\+|andabove|ormore|andmore|orabove)$`);
const OVER = new RegExp(`^(?:morethan|over|above|>)${NUMBER}$`);

function rangeOf(text: string): Range | null {
  const t = text.replace(FILLER, (m) => (m === "." ? m : "")).replace(/\s+/g, "");
  const between = RANGE.exec(t);
  if (between) {
    const low = toNumber(between[1] ?? "");
    const high = toNumber(between[2] ?? "");
    return { low, holds: (n) => n >= low && n <= high };
  }
  const edge = (re: RegExp) => {
    const match = re.exec(t);
    return match ? toNumber(match[1] ?? "") : null;
  };
  const below = edge(BELOW);
  if (below !== null) return { low: 0, holds: (n) => n < below };
  const upTo = edge(UP_TO);
  if (upTo !== null) return { low: 0, holds: (n) => n <= upTo };
  const from = edge(FROM);
  if (from !== null) return { low: from, holds: (n) => n >= from };
  const over = edge(OVER);
  return over === null ? null : { low: over, holds: (n) => n > over };
}

const normal = (s: string): string => s.toLowerCase().replace(/[–—−]/g, "-").trim();

/** The choice whose range holds your number; null when none, or more than one could be meant. */
export function bestRange(labels: readonly string[], wanted: string): number | null {
  const answer = normal(wanted);
  const number = new RegExp(`^(?:inr|rs\\.?|₹)?\\s*${NUMBER}(?![\\d-])`).exec(answer)?.[1];
  if (!number || OTHER_SCALE.test(answer) || /\d\s*(-|to)\s*\d|\d{1,2}\/\d/.test(answer))
    return null;
  const ranges = labels.map((label) => rangeOf(normal(label)));
  if (ranges.filter(Boolean).length < 2 || labels.some((l) => OTHER_SCALE.test(normal(l))))
    return null;
  const units = new Set(labels.flatMap((l, i) => (ranges[i] ? [unitOf(normal(l))] : [])));
  const named = [...units].filter((u) => u !== "");
  const unit = named[0] ?? "";
  const mine = unitOf(answer);
  if (named.length > 1 || unit === null || mine === null) return null;
  // A bare number may be years or a yearly pay, never a guess between days and months.
  if (mine === "" ? /^(months|weeks|days)$/.test(unit) : mine !== unit) return null;
  const value = toNumber(number);
  const n = unit === "lakh" && mine === "" && value >= LAKH ? value / LAKH : value;
  const holding = ranges.flatMap((r, index) => (r?.holds(n) ? [{ index, low: r.low }] : []));
  if (holding.length === 1) return holding[0]?.index ?? null;
  // "20 - 30" and "30 - 40" both end at 30: the one starting there (not for a notice period).
  const starting = holding.filter((h) => h.low === n);
  return starting.length === 1 && !/^(months|weeks|days)$/.test(unit)
    ? (starting[0]?.index ?? null)
    : null;
}
