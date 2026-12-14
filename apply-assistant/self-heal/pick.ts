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
}
export interface Room {
  readonly go: boolean;
  readonly urgentGo: boolean;
  readonly spare: boolean;
  readonly reason: string;
}

export const MAX_TRIES = 2;
const ORDINARY_EVERY_MS = 20 * 3_600_000;

export type Pick =
  | { readonly problem: Problem; readonly urgent: boolean; readonly why: string }
  | { readonly problem: null; readonly why: string };

export function pickProblem(report: HealReport, state: HealState, room: Room, now: Date, applyingNow: boolean): Pick {
  const open = report.problems.filter((p) => {
    const tried = state.problems[p.key];
    if (!p.fixable) return false;
    if (!tried) return true;
    return tried.tries < MAX_TRIES && (!tried.fixedAt || Date.parse(p.last) > Date.parse(tried.fixedAt));
  });
  const problem = open[0];
  if (!problem) return { problem: null, why: report.problems.length ? "Nothing left that code can fix (or it was tried twice)" : "No problems found" };
  const urgent = report.blocked && problem.kind === "failure";
  if (urgent)
    return room.urgentGo
      ? { problem, urgent, why: "Nothing is getting through" }
      : { problem: null, why: `Nothing is getting through, but the Claude limit is full: ${room.reason}` };
  if (applyingNow) return { problem: null, why: "Ordinary fixes wait for the night: a restart could interrupt an application" };
  const since = state.lastFix ? now.getTime() - Date.parse(state.lastFix) : Number.POSITIVE_INFINITY;
  if (since < ORDINARY_EVERY_MS && !room.spare) return { problem: null, why: "Today's ordinary fix was made already" };
  if (!room.go) return { problem: null, why: `Kept the Claude limit free: ${room.reason}` };
  return { problem, urgent, why: "The most frequent problem that code can fix" };
}
