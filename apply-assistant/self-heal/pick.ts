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

/** After a fix went live: the jobs it was about, retried first, and what held them then. */
export interface Follow {
  readonly jobs: readonly string[];
  readonly key: string;
  readonly since: string;
  /** Rounds that worked on these jobs, one after the other. */
  readonly rounds: number;
}
/** Fix rounds on one job, one problem after the other, before it waits for the ordinary rounds. */
export const FOLLOW_ROUNDS = 3;

export const MAX_TRIES = 2;
/** Rounds in 24 hours that work on something: the first three need only a fair share left, the others Claude to spare. */
export const ROUNDS_A_DAY = 6;
/** Behind the week's pace, what's left would go unused at the reset: rounds go on, about one an hour, until it's caught up. */
export const ROUNDS_BEHIND = 20;
const roundsCap = (room: Room): number => (room.go ? ROUNDS_BEHIND : ROUNDS_A_DAY);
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
  | { readonly problem: Problem; readonly urgent: boolean; readonly why: string; readonly follow?: boolean }
  | { readonly problem: null; readonly why: string };

export const roundsToday = (state: HealState, now: Date): string[] =>
  (state.rounds ?? []).filter((at) => Date.parse(at) > now.getTime() - DAY_MS);

/** Something else holding a job retried after its fix, seen since then. */
export const nextOnJob = (report: HealReport, state: HealState, follow: Follow | null): Problem | undefined =>
  follow && follow.rounds < FOLLOW_ROUNDS
    ? report.problems.find((p) => p.key !== follow.key && standingOf(p, state) === "open" && Date.parse(p.last) > Date.parse(follow.since) && p.jobs.some((j) => follow.jobs.includes(j)))
    : undefined;

/** `report.problems` come with the one that cost most applications first; a job retried after its fix and held again comes before them. */
export function pickProblem(report: HealReport, state: HealState, room: Room, now: Date, follow: Follow | null = null): Pick {
  const onJob = nextOnJob(report, state, follow);
  if (onJob) {
    const done = roundsToday(state, now).length;
    if (done >= roundsCap(room)) return { problem: null, why: `The job retried after the last fix is held again, but ${done} rounds ran in the last 24 hours already` };
    if (!room.go && !room.fair) return { problem: null, why: `The job retried after the last fix is held again; kept the Claude limit free for applying: ${room.reason}` };
    return { problem: onJob, urgent: false, follow: true, why: "Retried after the last fix, the job was held again, for this" };
  }
  // Urgent only for the issue that holds the latest applications, not whichever is first.
  const blocking = new Set(report.blocked ? (report.blocking ?? []) : []);
  const blocker = report.problems.find((p) => p.kind === "failure" && standingOf(p, state) === "open" && p.jobs.some((j) => blocking.has(j)));
  if (blocker)
    return room.urgentGo
      ? { problem: blocker, urgent: true, why: "Nothing is getting through" }
      : { problem: null, why: `Nothing is getting through, but the Claude limit is full: ${room.reason}` };
  const problem = report.problems.find((p) => standingOf(p, state) === "open");
  if (!problem) return { problem: null, why: report.problems.length ? "No open issue that code can fix" : "No problems found" };
  const done = roundsToday(state, now).length;
  if (done >= roundsCap(room)) return { problem: null, why: `${done} rounds in the last 24 hours already (at most ${roundsCap(room)}); the open issues wait` };
  if (!room.go && !(room.fair && done < SURE_ROUNDS)) return { problem: null, why: `Kept the Claude limit free for applying: ${room.reason}` };
  const lost = problem.jobs.length;
  return { problem, urgent: false, why: lost ? `Open, and it cost the most applications (${lost})` : "Noticed in an earlier round; nothing open costs applications" };
}
