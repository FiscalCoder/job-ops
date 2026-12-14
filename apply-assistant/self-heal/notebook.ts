import type { HealReport, Problem } from "../server/src/tools/heal-report.js";
import { DAY_MS, type HealState, type Pick, STANDINGS, type Standing, standingOf } from "./pick.ts";

/**
 * What self-heal writes down for you, on the server only (the repository is public):
 *   ISSUES.md     every issue it ever saw, as it stands now    (from issues.json, kept between rounds)
 *   DECISIONS.md  each round: what it chose, why, what it passed over and how it ended, newest last
 */

export interface Issue extends Problem {
  readonly first: string;
  /** Every application it happened to, also those older than the report. */
  readonly jobs: readonly string[];
  /** Seen by Claude while it worked on something else; nothing failed over it yet. */
  readonly noticed?: boolean;
}

const JOBS_KEPT = 50;
const NOTICED_KEPT = 30;
const NOTICED_CHARS = 300;

/** The report looks back a few days; an issue stays until it's settled, and after that as a record. */
export function mergeIssues(known: readonly Issue[], report: HealReport): Issue[] {
  const now = new Map(report.problems.map((p) => [p.key, p]));
  const kept = known.map((issue): Issue => {
    const p = now.get(issue.key);
    if (!p) return issue;
    const jobs = [...new Set([...issue.jobs, ...p.jobs])].slice(-JOBS_KEPT);
    return { ...issue, ...p, jobs, count: Math.max(issue.count, p.count, jobs.length), systems: [...new Set([...issue.systems, ...p.systems])] };
  });
  const had = new Set(known.map((i) => i.key));
  return [...kept, ...report.problems.filter((p) => !had.has(p.key)).map((p) => ({ ...p, first: p.last }))];
}

/** `ISSUE:` lines of Claude's answer: other faults it came across, for a later round. */
export function noticedIn(reply: string, known: readonly Issue[], at: string): Issue[] {
  const had = new Set(known.map((i) => i.key));
  const open = known.filter((i) => i.noticed).length;
  return [...new Set([...reply.matchAll(/^\W*ISSUE:\W*\s*(.+)$/gm)].map((m) => `noticed: ${(m[1] ?? "").trim().slice(0, NOTICED_CHARS)}`))]
    .filter((key) => !had.has(key))
    .slice(0, Math.max(0, NOTICED_KEPT - open))
    .map((key) => ({ key, kind: "failure", count: 0, systems: [], jobs: [], first: at, last: at, fixable: true, noticed: true }));
}

const when = (iso: string, timeZone: string): string =>
  Number.isNaN(Date.parse(iso))
    ? "?"
    : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso));
const oneLine = (text: string, chars = 400): string => text.replace(/\s+/g, " ").trim().slice(0, chars);

const GROUPS: readonly [Standing, string][] = [
  ["open", "Open: worked on next, the first one first"],
  ["tried", "Needs a person: tried twice, no safe fix found"],
  ["notCode", "Not for code: captchas, sign-ins, and answers only you can give"],
  ["slow", "Slow fields: worked on once three applications have one"],
  ["fixed", "Fixed, or nothing to fix"],
];

/** Open issues in the order they're worked on: the most applications lost first. */
export const byCost = (a: Issue, b: Issue): number =>
  Number(b.kind === "failure") - Number(a.kind === "failure") || b.jobs.length - a.jobs.length || b.last.localeCompare(a.last);

export function issuesPage(issues: readonly Issue[], state: HealState, now: Date, timeZone: string): string {
  const groups = GROUPS.map(([standing, title]) => ({ title, list: issues.filter((i) => standingOf(i, state) === standing).sort(byCost) }));
  return [
    "# Issues self-heal found",
    "",
    `Written ${when(now.toISOString(), timeZone)}. Why each was worked on, or not yet: DECISIONS.md.`,
    ...groups.flatMap(({ title, list }) => [
      "",
      `## ${title} (${list.length})`,
      "",
      ...list.map((i) => {
        const tried = state.problems[i.key];
        const found = /CAUSE:\W*\s*(.+)/.exec(tried?.note ?? "")?.[1];
        return [
          `- **${oneLine(i.key)}**`,
          `  - ${i.noticed ? "Noticed by Claude" : `${i.jobs.length} application(s), on ${i.systems.join(", ") || "?"}`}; first ${when(i.first, timeZone)}, last ${when(i.last, timeZone)}${tried?.tries ? `; worked on ${tried.tries}×` : ""}`,
          ...(found ? [`  - Found: ${oneLine(found)}`] : []),
        ].join("\n");
      }),
    ]),
    "",
  ].join("\n");
}

const PASSED_OVER = 6;

/** The start of a round's entry; how it ended is added when it's over. */
export function decisionStart(choice: Pick, report: HealReport, state: HealState, now: Date, timeZone: string): string {
  const at = when(now.toISOString(), timeZone);
  if (!choice.problem) return `\n## ${at}: nothing worked on\n- Why: ${oneLine(choice.why)}\n`;
  const others = report.problems.filter((p) => p.key !== choice.problem?.key && standingOf(p, state) !== "fixed");
  const count = (s: Standing) => others.filter((p) => standingOf(p, state) === s).length;
  return [
    `\n## ${at}: ${oneLine(choice.problem.key, 160)}`,
    `- Applications looked at: ${Object.entries(report.counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}`,
    `- Chosen because: ${oneLine(choice.why)}`,
    ...others
      .filter((p) => standingOf(p, state) === "open")
      .slice(0, PASSED_OVER)
      .map((p) => `- Left for a later round: ${oneLine(p.key, 160)} (${p.jobs.length} application(s))`),
    `- Not worked on: ${count("notCode")} not for code, ${count("tried")} tried twice, ${count("slow")} only slow`,
    "",
  ].join("\n");
}

const said = (reply: string, name: string): string[] => [...reply.matchAll(new RegExp(`^\\W*${name}:\\W*\\s*(.+)$`, "gm"))].map((m) => oneLine(m[1] ?? "", 600));

/** How it ended: what Claude found and decided, and what became of it. */
export const decisionEnd = (reply: string, outcome: string, refused: string): string =>
  [
    ...said(reply, "CAUSE").map((t) => `- Cause: ${t}`),
    ...said(reply, "DECISION").map((t) => `- Decided: ${t}`),
    ...said(reply, "FIX").map((t) => `- Fix: ${t}`),
    ...said(reply, "PROOF").map((t) => `- Proof: ${t}`),
    ...said(reply, "ISSUE").map((t) => `- Also noticed, for later: ${t}`),
    ...(refused ? [`- Refused by the checks: ${oneLine(refused, 500)}`] : []),
    `- Ended: ${oneLine(outcome)}`,
    "",
  ].join("\n");

/** The file never grows without end; whole entries are dropped, the oldest first. */
export const DECISION_CHARS = 400_000;
export const withoutOldest = (text: string): string => {
  if (text.length <= DECISION_CHARS) return text;
  const cut = text.indexOf("\n## ", text.length - DECISION_CHARS);
  return cut < 0 ? text.slice(-DECISION_CHARS) : text.slice(cut);
};

export const recentRounds = (state: HealState, now: Date): string[] =>
  [...(state.rounds ?? []).filter((at) => Date.parse(at) > now.getTime() - DAY_MS), now.toISOString()];
