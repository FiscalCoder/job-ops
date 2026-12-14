import type { HealReport, Problem } from "../server/src/tools/heal-report.js";

/** Which problem to work on now, if any. */

export interface Tried {
  readonly tries: number;
  /** When a fix for it was made, or none was needed; only seen again after that is it open. */
  readonly fixedAt?: string;
  /** What Claude found the last time. */
  readonly note?: string;
}
export interface HealState {
  readonly problems: Readonly<Record<string, Tried>>;
  readonly lastFix?: string;
  /** When Claude worked on something, the last day's. */
  readonly rounds?: readonly string[];
}
export interface Room {
  /** Behind the week's pace: there's Claude to spare. */
  readonly go: boolean;
  readonly urgentGo: boolean;
  /** Enough left in this window and week for applying as well, whatever the pace. */
  readonly fair?: boolean;
  readonly reason: string;
}

export const MAX_TRIES = 2;
/** Rounds in 24 hours that work on something: the first three need only a fair share left, the others Claude to spare. */
export const ROUNDS_A_DAY = 6;
const SURE_ROUNDS = 3;
export const DAY_MS = 24 * 3_600_000;
/** A slow field loses no application by itself: worth a round only when it's common. */
const SLOW_JOBS = 3;

export const STANDINGS = {
  open: "open",
  slow: "only slow, too few applications",
  tried: `tried ${MAX_TRIES} times, no safe fix found`,
  fixed: "fixed, not seen since",
  notCode: "nothing code may change (captcha, sign-in, or yours to answer)",
} as const;
export type Standing = keyof typeof STANDINGS;

export function standingOf(problem: Problem, state: HealState): Standing {
  const tried = state.problems[problem.key];
  if (tried?.fixedAt && Date.parse(problem.last) <= Date.parse(tried.fixedAt)) return "fixed";
  if (!problem.fixable) return "notCode";
  if (tried && tried.tries >= MAX_TRIES) return "tried";
  return problem.kind === "slow" && problem.jobs.length < SLOW_JOBS ? "slow" : "open";
}

export type Pick =
  | { readonly problem: Problem; readonly urgent: boolean; readonly why: string }
  | { readonly problem: null; readonly why: string };

export const roundsToday = (state: HealState, now: Date): string[] =>
  (state.rounds ?? []).filter((at) => Date.parse(at) > now.getTime() - DAY_MS);

/** `report.problems` come with the one that cost most applications first. */
export function pickProblem(report: HealReport, state: HealState, room: Room, now: Date): Pick {
  const problem = report.problems.find((p) => standingOf(p, state) === "open");
  if (!problem) return { problem: null, why: report.problems.length ? "No open issue that code can fix" : "No problems found" };
  const urgent = report.blocked && problem.kind === "failure";
  if (urgent)
    return room.urgentGo
      ? { problem, urgent, why: "Nothing is getting through" }
      : { problem: null, why: `Nothing is getting through, but the Claude limit is full: ${room.reason}` };
  const done = roundsToday(state, now).length;
  if (done >= ROUNDS_A_DAY) return { problem: null, why: `${done} rounds in the last 24 hours already (at most ${ROUNDS_A_DAY}); the open issues wait` };
  if (!room.go && !(room.fair && done < SURE_ROUNDS)) return { problem: null, why: `Kept the Claude limit free for applying: ${room.reason}` };
  const lost = problem.jobs.length;
  return { problem, urgent, why: lost ? `Open, and it cost the most applications (${lost})` : "Noticed in an earlier round; nothing open costs applications" };
}
