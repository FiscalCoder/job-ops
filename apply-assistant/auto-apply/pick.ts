import { type Linked, openLink } from "../server/src/links.ts";

/** Which job the server applies to next, if any (README.md has the rules). No network, no clock. */

export interface QueuedJob extends Linked {
  readonly jobId: string;
  readonly title: string;
  readonly employer: string;
  readonly score: number | null;
  readonly companyLimit?: { readonly full: boolean } | null;
}
export interface Attempt {
  readonly jobId: string;
  readonly status: "sending" | "submitted" | "unconfirmed" | "held";
  readonly reason: string;
  /** SQLite's UTC "2026-12-20 04:31:00". */
  readonly updatedAt: string;
}
export interface Applied {
  readonly employer: string;
  readonly appliedAt: string | null;
}
/** offline: the connection went; nothing: it ended without a word. Both are tried again. */
export type Outcome = "submitted" | "unconfirmed" | "held" | "closed" | "offline" | "nothing";
export interface Tried {
  readonly at: string;
  readonly jobId: string;
  readonly employer: string;
  readonly title: string;
  readonly system: string;
  readonly outcome: Outcome;
  readonly reason: string;
}

export const LIMITS = {
  sentPerDay: 15,
  /** Held ones don't count as sent: it goes on until 15 are. Only stops a day where nothing gets through. */
  startedPerDay: 100,
  minScore: 70,
  companyDays: 30,
  /** Starts that ended without an outcome, per job. */
  restarts: 3,
  /** In a row, in one day: that system (or all of it) rests until tomorrow. */
  inARow: 3,
} as const;
/** Until the trip: the day's first tries go to companies' own sites not met before, while there's time to fix what they show. */
const TRIAL = { until: "2026-12-19", perDay: 5 } as const;
const FROM_HOUR = 9;
const UNTIL_HOUR = 22;
const DAY_MS = 86_400_000;

export const localDay = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);
export const localHour = (at: Date, timeZone: string): number =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(at));
export const utc = (sqlite: string): Date => new Date(/[TZ]/.test(sqlite) ? sqlite : `${sqlite.replace(" ", "T")}Z`);

/** "Acme Technologies Pvt. Ltd." and "ACME" are one company. */
export const companyOf = (name: string): string => {
  const words = name.toLowerCase().replace(/[.']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const main = words.filter((w) => !/^(inc|ltd|limited|llc|llp|pvt|private|plc|corp|corporation|co|company|gmbh|technologies|technology|india|group)$/.test(w));
  return (main.length ? main : words).join(" ");
};

/** Big employers whose recruiters see all your applications (and some cap them): one there a month. Everywhere else, any number. */
const BIG: Record<string, string> = { google: "google", alphabet: "google", deepmind: "google", meta: "meta", facebook: "meta", amazon: "amazon", aws: "amazon", apple: "apple", netflix: "netflix", microsoft: "microsoft", linkedin: "microsoft", nvidia: "nvidia" };
export const bigCompany = (name: string): string | null => BIG[companyOf(name).split(" ")[0] ?? ""] ?? null;

/**
 * The application system: Greenhouse, Lever…, or the site's own domain (all of Workday is one).
 * `ats` alone only says where a board was looked for. Behind a freehire link can be any system.
 */
export function systemOf(job: QueuedJob): string {
  if (job.target.ats && job.target.postingUrl) return job.target.ats;
  const link = openLink(job);
  if (!link) return "none";
  return viaFreehire(link) ? `freehire.me ${job.jobId}` : new URL(link).hostname.split(".").slice(-2).join(".");
}

/** Held over a question, not because the site or the filler got stuck: says nothing about the system. */
const ABOUT_YOU = /no saved answer|^Unsure about|needs you|is still blank|^No answer for|application's budget|daily (limit|share|cap|token)/i;
const stuck = (t: Tried): boolean => t.outcome === "nothing" || (t.outcome === "held" && !ABOUT_YOU.test(t.reason));

const lastInARow = (tried: readonly Tried[], is: (t: Tried) => boolean): boolean =>
  tried.length >= LIMITS.inARow && tried.slice(-LIMITS.inARow).every(is);

export interface PickInput {
  readonly now: Date;
  readonly timeZone: string;
  readonly queue: readonly QueuedJob[];
  readonly attempts: readonly Attempt[];
  /** Applications of any kind, also yours by hand. */
  readonly applied: readonly Applied[];
  /** What this scheduler did before, oldest first. */
  readonly tried: readonly Tried[];
  /** A run started by hand: so many more than the day's 15 (and its tries), at any hour. */
  readonly extra?: number;
  /** More today because Claude's week is behind its pace (moreToday). */
  readonly more?: number;
  /** Jobs self-heal just fixed what held: tried before the others, by every other rule. */
  readonly first?: readonly string[];
}
export type Pick = { readonly job: QueuedJob; readonly why: string } | { readonly job: null; readonly why: string };

/** You finished it in the browser left open for you (extension hand-over.ts): it isn't one of auto-apply's for the day. */
const FINISHED_BY_YOU = "Finished by you";

export const applyingNow = (now: Date, timeZone: string): boolean => {
  const hour = localHour(now, timeZone);
  return hour >= FROM_HOUR && hour < UNTIL_HOUR;
};

const startedToday = ({ now, timeZone, tried }: PickInput): Tried[] => {
  const day = localDay(now, timeZone);
  return tried.filter((t) => t.outcome !== "offline" && localDay(new Date(t.at), timeZone) === day);
};

/** Systems that got stuck too often today. */
const restingToday = (input: PickInput): Set<string> => {
  const started = startedToday(input);
  return new Set([...new Set(started.map((t) => t.system))].filter((s) => lastInARow(started.filter((t) => t.system === s), stuck)));
};

const viaFreehire = (link: string | null): boolean => Boolean(link && /(^|\.)freehire\.me$/.test(new URL(link).hostname));

/** Systems applications were sent on and confirmed. */
const PROVEN = /^(greenhouse|ashby|lever|myworkdayjobs\.com)$/;
const WALL = /captcha|security check|leads to LinkedIn or a job board/i;
/** Submit was clicked, but a captcha is in the way (Lever): not sent, not a fault, and still never tried again. */
const captchaAtSubmit = (t: { readonly status?: string; readonly outcome?: string; readonly reason: string }): boolean =>
  (t.status ?? t.outcome) === "unconfirmed" && WALL.test(t.reason);
/** Submit was clicked and the site showed what's wrong instead of taking it: not sent, so not one of the day's. */
const refusedAtSubmit = (t: { readonly status?: string; readonly reason: string }): boolean =>
  t.status === "unconfirmed" && t.reason.startsWith("The site refused the page");
const WALL_DAYS = 7;
/** The site a job's link is on; all of freehire's are one here. */
const siteOf = (system: string): string => system.split(" ")[0] ?? system;

/**
 * Sites whose last three tries all ended at a captcha or on LinkedIn and the like. Learned, never
 * listed: one that gets through, or a week, and it counts as any other again.
 */
const walled = ({ now, tried }: PickInput): Set<string> => {
  const recent = tried.filter((t) => t.outcome !== "offline" && Date.parse(t.at) > now.getTime() - WALL_DAYS * DAY_MS);
  return new Set([...new Set(recent.map((t) => siteOf(t.system)))].filter((s) => lastInARow(recent.filter((t) => siteOf(t.system) === s), (t) => captchaAtSubmit(t) || (t.outcome === "held" && WALL.test(t.reason)))));
};

/** Every job that may be applied to, the best first. */
export function openJobs(input: PickInput): QueuedJob[] {
  const { now, queue, attempts, applied, tried } = input;
  const since = now.getTime() - LIMITS.companyDays * DAY_MS;
  const bigOnes = new Set([
    ...applied.filter((a) => a.appliedAt && utc(a.appliedAt).getTime() > since).map((a) => bigCompany(a.employer)),
    ...tried.filter((t) => (t.outcome === "submitted" || t.outcome === "unconfirmed") && Date.parse(t.at) > since).map((t) => bigCompany(t.employer)),
  ]);
  bigOnes.delete(null);
  const handled = new Set(attempts.map((a) => a.jobId));
  // The same job is often there twice, from two places: one that was tried (and maybe finished by you) counts for both.
  const sameJob = (j: QueuedJob): string => `${companyOf(j.employer)} | ${j.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;
  const triedJobs = new Set(queue.filter((j) => handled.has(j.jobId)).map(sameJob));
  const resting = restingToday(input);
  const behindWall = walled(input);
  // Ten points for where it gets through, ten less behind a wall: later, not never.
  const rank = (j: QueuedJob): number => (j.score ?? 0) + (PROVEN.test(systemOf(j)) ? 10 : 0) - (behindWall.has(siteOf(systemOf(j))) ? 10 : 0);
  return queue
    .filter(
      (j) =>
        (j.score ?? 0) >= LIMITS.minScore &&
        !j.companyLimit?.full &&
        // Known to be closed, or only maybe the right posting.
        j.target.status !== "closed" &&
        j.target.status !== "possible" &&
        !handled.has(j.jobId) &&
        !triedJobs.has(sameJob(j)) &&
        !bigOnes.has(bigCompany(j.employer)) &&
        !resting.has(systemOf(j)) &&
        tried.filter((t) => t.jobId === j.jobId && (t.outcome === "offline" || t.outcome === "nothing")).length < LIMITS.restarts &&
        // Nothing to open: only on LinkedIn or a job board.
        openLink(j) !== null,
    )
    .sort((a, b) => rank(b) - rank(a));
}

/** A company's own site never tried before, for the trial's days. */
function trialJob(input: PickInput, open: readonly QueuedJob[]): QueuedJob | undefined {
  const own = (system: string): boolean => !PROVEN.test(system) && siteOf(system) !== "freehire.me";
  if (localDay(input.now, input.timeZone) > TRIAL.until || startedToday(input).filter((t) => own(t.system)).length >= TRIAL.perDay) return undefined;
  const met = new Set(input.tried.map((t) => siteOf(t.system)));
  return open.find((j) => own(systemOf(j)) && !met.has(siteOf(systemOf(j))));
}

/** Claude's week behind its pace: what's left would go unused at the reset. Per 2 points behind, one more application today, up to twice the day's number. */
export function moreToday(
  pace: { readonly go: boolean; readonly weeklyTarget: number } | null | undefined,
  weeklyUsed: number,
  /** From Job Ops when the owner has several Claude accounts: how far all of them are behind
   * their pace (points of one plan's week) and how many plans they add up to. */
  across?: { readonly behind?: number; readonly weight?: number },
): number {
  if (!pace?.go) return 0;
  const behind = across?.behind ?? pace.weeklyTarget - weeklyUsed;
  const most = Math.round(LIMITS.sentPerDay * Math.max(1, across?.weight ?? 1));
  return Math.min(most, Math.max(0, Math.floor(behind / 2)));
}

/** Ready ran out before the day's applications were sent: auto-apply asks Job Ops for more. */
export const NO_JOB_LEFT = "No job left to apply to";

export function pickJob(input: PickInput): Pick {
  const { now, timeZone, attempts } = input;
  const none = (why: string): Pick => ({ job: null, why });
  if (!input.extra && !applyingNow(now, timeZone)) return none(`Applications go out from ${FROM_HOUR}:00 to ${UNTIL_HOUR}:00`);
  const day = localDay(now, timeZone);
  const sent = attempts.filter((a) => a.status !== "held" && a.reason !== FINISHED_BY_YOU && !captchaAtSubmit(a) && !refusedAtSubmit(a) && localDay(utc(a.updatedAt), timeZone) === day).length;
  if (sent >= LIMITS.sentPerDay + (input.extra ?? 0) + (input.more ?? 0)) return none(`Today's ${sent} applications are sent`);
  const started = startedToday(input);
  const mostTries = LIMITS.startedPerDay + (input.extra ?? 0);
  if (started.length >= mostTries) return none(`${mostTries} jobs were tried today`);
  if (lastInARow(started.filter((t) => t.outcome === "submitted" || (t.outcome === "unconfirmed" && !captchaAtSubmit(t))), (t) => t.outcome === "unconfirmed"))
    return none(`The last ${LIMITS.inARow} got no confirmation: nothing more today`);

  const open = openJobs(input);
  const job = open.find((j) => input.first?.includes(j.jobId)) ?? trialJob(input, open) ?? open[0];
  const resting = [...restingToday(input)];
  if (!job) return none(`${NO_JOB_LEFT} (${input.queue.length} in the queue${resting.length ? `; resting today: ${resting.join(", ")}` : ""})`);
  return { job, why: `${sent} sent today, ${open.length} to go` };
}

/** Held only because the server's daily Claude limit was used up: not the job's fault, it's tried again. */
export const DAILY_CLAUDE = /^(Claude: )?Daily Claude limit reached/;

/** The limit starts again at midnight UTC; until then a job would only be held over it. */
export const claudeSpentToday = (tried: readonly Tried[], now: Date): boolean =>
  tried.some((t) => DAILY_CLAUDE.test(t.reason) && localDay(new Date(t.at), "UTC") === localDay(now, "UTC"));

/** The day in a few lines, for the phone. */
export function summary(tried: readonly Tried[], now: Date, timeZone: string, left: number): string {
  const day = localDay(now, timeZone);
  const today = tried.filter((t) => localDay(new Date(t.at), timeZone) === day);
  const of = (...outcomes: Outcome[]) => today.filter((t) => outcomes.includes(t.outcome));
  const names = (list: readonly Tried[]) => list.map((t) => t.employer).join(", ");
  const sent = of("submitted");
  const unsure = of("unconfirmed");
  const held = of("held");
  const offline = of("offline", "nothing");
  return [
    sent.length ? `Sent ${sent.length}: ${names(sent)}` : "Nothing sent today",
    unsure.length ? `Sent, no confirmation seen: ${names(unsure)}` : "",
    held.length ? `Held ${held.length}: ${held.map((t) => `${t.employer} (${t.reason.slice(0, 70)})`).join("; ")}` : "",
    of("closed").length ? `Closed: ${names(of("closed"))}` : "",
    offline.length ? `Cut off, tried again later: ${offline.length}` : "",
    `Still to go: ${left}`,
  ]
    .filter(Boolean)
    .join("\n");
}
