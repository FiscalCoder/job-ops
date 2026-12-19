import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { WORK_NOTES_KEY } from "../claude/work-notes.js";
import { finishProblems, type MailRow, withFinish } from "./finish-mails.js";

/**
 * What went wrong and where the time went, for self-heal (self-heal/README.md) and for you:
 *   node --import tsx server/src/tools/heal-report.ts --user <id> [--days 3] [--mails <file>|- --done <ids,>]
 * Read only. Your answers and the employers' names are replaced everywhere: the report goes to
 * Claude, and a fix made from it ends in a public repository.
 */

const MINUTE = 60_000;
/** Nothing heard for this long: the run is over, whether or not it said so. */
const SILENT_MS = 30 * MINUTE;
/** As the form filler itself calls it stuck. */
const SLOW_STEP_S = 20;
const SLOW_START_S = 60;
const BLOCKING_RUN = 3;
const TAIL_EVENTS = 25;
const STEP_EVENTS = 15;
const MAX_PAGES = 12;
const MAX_PAGE_CHARS = 120_000;

/** Held on purpose, or waiting for something only you have: no code change fixes these (or, for sign-ins, self-heal may not make it). */
export const NOT_CODE =
  /captcha|has no saved answer|no saved answer|may already have been sent|already reads as applied|no longer (available|accepting)|stopped responding to your connection|\bsms\b|text message|wrong email|account already exists|security clearance|today's applications|past the sign-in|didn't accept the (sign-in|new account)|requires? signing in|must (sign|log) ?in|sign-in modal|Login Required|Daily Claude limit|is still blank: |needs you: Claude: |Look run: |or a job board: not opened automatically/i;

export type Outcome = "submitted" | "unconfirmed" | "held" | "died" | "never started";

interface EventRow {
  readonly job_id: string;
  readonly run_id: string | null;
  readonly ts: string;
  readonly kind: string;
  readonly step_seq: number | null;
  readonly message: string;
  readonly data_json: string | null;
}

export interface Application {
  readonly id: string;
  readonly system: string;
  readonly outcome: Outcome;
  readonly reason: string;
  readonly at: string;
  readonly seconds: {
    /** Asked for → its page opened; opened → filling; filling → the first field done. */
    readonly waited: number | null;
    readonly findingForm: number | null;
    readonly firstField: number | null;
    readonly total: number | null;
    readonly claude: number;
  };
  /** `claude`: the seconds of it spent waiting for Claude; `how`: everything recorded while it was filled. */
  readonly slowest: readonly {
    readonly field: string;
    readonly seconds: number;
    readonly step: number;
    readonly claude: number;
    readonly how: readonly string[];
  }[];
  /** The longest time with nothing happening, and what came before it. */
  readonly silence: { readonly seconds: number; readonly after: string } | null;
  readonly failed: readonly string[];
  readonly lastEvents: readonly string[];
}

export interface Problem {
  readonly key: string;
  /** finish: emails ask to finish applications nothing finished (finish-mails.ts). */
  readonly kind: "failure" | "slow" | "finish";
  readonly count: number;
  readonly systems: readonly string[];
  readonly jobs: readonly string[];
  readonly last: string;
  readonly fixable: boolean;
}

export interface HealReport {
  readonly from: string;
  readonly counts: Readonly<Record<string, number>>;
  /** The latest applications all failed in a way code can cause: nothing is getting through. */
  readonly blocked: boolean;
  /** When blocked: the jobs of those latest applications. */
  readonly blocking?: readonly string[];
  readonly problems: readonly Problem[];
  readonly applications: readonly Application[];
}

const SYSTEMS: readonly [RegExp, string][] = [
  [/myworkday(jobs|site)\.com/, "workday"],
  [/greenhouse\.io/, "greenhouse"],
  [/lever\.co/, "lever"],
  [/ashbyhq\.com/, "ashby"],
  [/smartrecruiters\.com/, "smartrecruiters"],
  [/zohorecruit/, "zoho"],
  [/keka\.com/, "keka"],
  [/icims\.com/, "icims"],
];
const systemOf = (text: string) => SYSTEMS.find(([at]) => at.test(text))?.[1] ?? "other site";

const at = (e: EventRow | undefined) => (e ? Date.parse(e.ts) : Number.NaN);
const seconds = (from: number, to: number): number | null =>
  Number.isFinite(from) && Number.isFinite(to) && to >= from ? Math.round((to - from) / 100) / 10 : null;

function grouped<T>(items: readonly T[], by: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(by(item), [...(groups.get(by(item)) ?? []), item]);
  return groups;
}

/** The same trouble on another field or job reads the same. */
export const problemKey = (reason: string): string =>
  reason
    .replace(/"[^"]*"/g, '"…"')
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces each private text with a stand-in, longest first (a full name before its parts). */
export function masker(secrets: readonly { text: string; as: string }[]): (text: string) => string {
  const ordered = [...secrets]
    .filter((s) => s.text.trim().length >= 3 && !/^(yes|no|n\/a|none|true|false)$/i.test(s.text.trim()))
    .sort((a, b) => b.text.length - a.text.length)
    .map(({ text, as }) => ({ find: new RegExp(`(?<![\\p{L}\\p{N}])${escape(text.trim())}(?![\\p{L}\\p{N}])`, "giu"), as }));
  return (text) =>
    ordered
      .reduce((masked, { find, as }) => masked.replace(find, `<${as}>`), text)
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
      .replace(/\+?\d[\d\s()-]{8,}\d/g, "<number>");
}

/** The words of a posting's address that name the employer ("acme" in jobs.lever.co/acme/…). */
export function employerWords(url: string): string[] {
  try {
    const { hostname, pathname } = new URL(url);
    const shared = /greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com/.test(hostname);
    const word = shared ? pathname.split("/")[1] : hostname.replace(/^(www|careers|jobs|apply)\./, "").split(".")[0];
    return word && word.length >= 3 ? [decodeURIComponent(word)] : [];
  } catch {
    return [];
  }
}

const URLS = /https?:\/\/[^\s"'<>)]+/g;

interface ClaudeCall {
  readonly job_id: string;
  readonly at: string;
  readonly ms: number;
}

const line = (e: EventRow) => `${e.ts.slice(11, 19)} ${e.kind}: ${e.message.slice(0, 240)}`;
const secondsOf = (calls: readonly ClaudeCall[]) => Math.round(calls.reduce((sum, c) => sum + c.ms, 0) / 1000);

function application(
  id: string,
  all: readonly EventRow[],
  saved: { status: string; reason: string; updated_at: string } | undefined,
  calls: readonly ClaudeCall[],
  now: number,
  lastActivity: number,
): Application | null {
  // Its latest try only.
  const tries = all.flatMap((e, i) => (e.kind === "queued" || (e.kind === "autopilot" && all[i - 1]?.kind !== "queued") ? [i] : []));
  const events = all.slice(tries.at(-1) ?? 0);
  // Finished by you: that says nothing about how autopilot did.
  const attempt = saved && !/\bby hand\b/i.test(saved.reason) ? saved : undefined;
  const last = at(events.at(-1));
  const find = (kind: string) => events.find((e) => e.kind === kind);
  const opened = find("autopilot");
  const running = find("run-started");
  let outcome = attempt?.status as Outcome | "sending" | undefined;
  let reason = attempt?.reason ?? "";
  if (!outcome || outcome === "sending") {
    const held = events.filter((e) => e.kind === "held").at(-1);
    const over = now - Math.max(last, opened ? 0 : lastActivity) > SILENT_MS;
    if (!over) return null;
    if (!opened && !running) {
      outcome = "never started";
      reason = "The run ended before this job was opened";
    } else if (held) {
      outcome = "held";
      reason = held.message.replace(/^Held, nothing sent: /, "");
    } else if (events.at(-1)?.kind === "decision" && events.at(-1)?.message.startsWith("closed: ")) {
      // The posting is gone: nothing went wrong.
      return null;
    } else if (find("run-ended")) {
      // You stopped it yourself.
      return null;
    } else {
      outcome = "died";
      reason = `The run went silent after: ${events.at(-1)?.kind}`;
    }
  }
  // What came after a hold is you, finishing it by hand.
  const heldAt = outcome === "held" ? events.map((e) => e.kind).lastIndexOf("held") : -1;
  const run = heldAt >= 0 ? events.slice(0, heldAt + 1) : events;
  const steps = new Map<number, { label: string; from: number; index: number }>();
  const took: Application["slowest"][number][] = [];
  let silence: Application["silence"] = null;
  run.forEach((e, i) => {
    const gap = i ? (at(e) - at(run[i - 1])) / 1000 : 0;
    if (gap > (silence?.seconds ?? 10) && gap < SILENT_MS / 1000)
      silence = { seconds: Math.round(gap), after: `${run[i - 1]?.kind}: ${run[i - 1]?.message.slice(0, 120)}` };
    if (e.step_seq === null) return;
    if (e.kind === "step-start") steps.set(e.step_seq, { label: e.message.replace(/^Filling /, ""), from: at(e), index: i });
    const start = steps.get(e.step_seq);
    if (start && /^step-(filled|failed)$/.test(e.kind)) {
      took.push({
        field: start.label.slice(0, 120),
        seconds: seconds(start.from, at(e)) ?? 0,
        step: e.step_seq,
        claude: secondsOf(calls.filter((c) => Date.parse(c.at) > start.from && Date.parse(c.at) <= at(e))),
        how: run.slice(start.index, i + 1).slice(-STEP_EVENTS).map(line),
      });
      steps.delete(e.step_seq);
    }
  });
  return {
    id,
    system: systemOf(events.map((e) => e.message).join(" ")),
    outcome,
    reason,
    at: attempt?.updated_at ?? events.at(-1)?.ts ?? "",
    seconds: {
      waited: seconds(at(find("queued")), at(opened)),
      findingForm: seconds(at(opened), at(running)),
      firstField: seconds(at(running), at(find("step-filled"))),
      total: seconds(at(opened ?? running), at(run.at(-1))),
      claude: secondsOf(calls),
    },
    slowest: took.sort((a, b) => b.seconds - a.seconds).slice(0, 5),
    silence,
    failed: run
      .filter((e) => /^(step-failed|error|trace-problem)$/.test(e.kind))
      .map((e) => e.message.slice(0, 400))
      .slice(-10),
    lastEvents: run.slice(-TAIL_EVENTS).map(line),
  };
}

const slowText = (system: string, field: string) => `slow field on ${system}: ${field}`;
const failedOnes = (a: Application) => a.outcome !== "submitted";

export function problemsOf(applications: readonly Application[]): Problem[] {
  const found = applications.flatMap((a) => [
    ...(failedOnes(a) ? [{ a, kind: "failure" as const, text: `${a.outcome}: ${a.reason}` }] : []),
    ...a.slowest
      .filter((s) => s.seconds >= SLOW_STEP_S)
      .map((s) => ({ a, kind: "slow" as const, text: slowText(a.system, s.field) })),
    ...((a.seconds.firstField ?? 0) >= SLOW_START_S
      ? [{ a, kind: "slow" as const, text: `slow first field on ${a.system}` }]
      : []),
  ]);
  const groups = grouped(found, (f) => problemKey(f.text));
  // Where applications do get through, a fix brings more of them than on a site met once.
  const proven = new Set(applications.filter((a) => a.outcome === "submitted" && a.system !== "other site").map((a) => a.system));
  const onProven = (p: Problem) => Number(p.systems.some((s) => proven.has(s)));
  return [...groups]
    .map(([key, all]) => ({
      key,
      kind: all[0]?.kind ?? "failure",
      count: all.length,
      systems: [...new Set(all.map((f) => f.a.system))],
      jobs: [...new Set(all.map((f) => f.a.id))],
      last: all.map((f) => f.a.at).sort().at(-1) ?? "",
      fixable: !all.every((f) => NOT_CODE.test(f.text) || f.a.outcome === "never started"),
    }))
    .sort(
      (x, y) =>
        Number(y.fixable) - Number(x.fixable) ||
        Number(y.kind === "failure") - Number(x.kind === "failure") ||
        y.jobs.length - x.jobs.length ||
        onProven(y) - onProven(x) ||
        y.last.localeCompare(x.last),
    );
}

/** The last few applications all failed, none of them only because of you. */
/** The latest applications: whether they all failed says if anything gets through. */
const latestRun = (applications: readonly Application[]): Application[] =>
  applications
    .filter((a) => a.outcome !== "never started")
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, BLOCKING_RUN);

export const isBlocked = (applications: readonly Application[]): boolean => {
  const latest = latestRun(applications);
  return latest.length === BLOCKING_RUN && latest.every((a) => failedOnes(a) && !NOT_CODE.test(a.reason));
};

/** Pages of notes are hidden line by line: whole they're no valid pattern, and their single words are everyday ones. */
const NOTE_LINE_CHARS = 40;
const privateTexts = (key: string, value: string): string[] =>
  key === WORK_NOTES_KEY
    ? value.split("\n").filter((line) => line.trim().length >= NOTE_LINE_CHARS)
    : value.split(/[\n;|]|, /).concat(value);

export function buildHealReport(
  db: DatabaseSync,
  options: { readonly userId: string; readonly days: number; readonly now?: Date },
): { report: HealReport; secrets: string[]; mask: (text: string) => string } {
  const now = (options.now ?? new Date()).getTime();
  const from = new Date(now - options.days * 24 * 60 * MINUTE).toISOString();
  const rows = db
    .prepare(
      `select job_id, run_id, ts, kind, step_seq, message, data_json from trace_events
       where user_id = ? and ts >= ? and source <> 'server' order by ts, id`,
    )
    .all(options.userId, from) as unknown as EventRow[];
  const attempts = new Map(
    (
      db
        .prepare("select job_id, status, reason, updated_at from apply_attempts where user_id = ? and updated_at >= ?")
        .all(options.userId, from.replace("T", " ").slice(0, 19)) as unknown as {
        job_id: string;
        status: string;
        reason: string;
        updated_at: string;
      }[]
    ).map((a) => [a.job_id, { ...a, updated_at: `${a.updated_at.replace(" ", "T")}Z` }]),
  );
  const claude = grouped(
    db
      .prepare(
        "select job_id, created_at at, duration_ms ms from ai_calls where user_id = ? and created_at >= ? and job_id is not null",
      )
      .all(options.userId, from) as unknown as ClaudeCall[],
    (c) => c.job_id,
  );
  // Only what autopilot did: forms you filled yourself end how you chose.
  const byJob = grouped(rows, (r) => r.job_id);
  const mine = [...byJob].filter(
    ([id, events]) => attempts.has(id) || events.some((e) => e.kind === "queued" || e.kind === "autopilot"),
  );
  const lastActivity = Math.max(0, ...mine.map(([, events]) => at(events.filter((e) => e.kind !== "queued").at(-1)) || 0));

  const bank = db.prepare("select key, value from answer_bank where user_id = ?").all(options.userId) as unknown as {
    key: string;
    value: string;
  }[];
  const employers = new Set<string>();
  for (const [, events] of mine)
    for (const e of events) {
      for (const url of `${e.message} ${e.data_json ?? ""}`.match(URLS) ?? []) for (const w of employerWords(url)) employers.add(w);
      if (e.kind === "queued" && e.data_json) {
        const name = (JSON.parse(e.data_json) as { employer?: unknown }).employer;
        if (typeof name === "string") employers.add(name);
      }
    }
  const secrets = [
    ...bank.flatMap(({ key, value }) => privateTexts(key, value).map((text) => ({ text, as: key }))),
    ...[...employers].map((text) => ({ text, as: "employer" })),
  ];
  const mask = masker(secrets);
  const masked = <T,>(value: T): T =>
    JSON.parse(JSON.stringify(value), (_key, v: unknown) => (typeof v === "string" ? mask(v) : v)) as T;

  const applications = mine
    .flatMap(([id, events]) => application(id, events, attempts.get(id), claude.get(id) ?? [], now, lastActivity) ?? [])
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ id, at: when, ...rest }) => ({ id, at: when, ...masked(rest) }));
  const counts: Record<string, number> = {};
  for (const a of applications) counts[a.outcome] = (counts[a.outcome] ?? 0) + 1;
  return {
    report: { from, counts, blocked: isBlocked(applications), blocking: isBlocked(applications) ? latestRun(applications).map((a) => a.id) : [], problems: problemsOf(applications), applications },
    mask,
    // Company names may go into public fixes (the user's call, 2026-12-18); their own answers never.
    secrets: [...new Set(secrets.filter((s) => s.as !== "employer").map((s) => s.text.trim()).filter((s) => s.length >= 5))],
  };
}

const A_MOMENT_MS = 5_000;

/** The page as it was when the job failed or the step stalled, masked: what Claude needs to see to fix a field. */
export function lastPage(
  db: DatabaseSync,
  dir: string,
  options: {
    readonly userId: string;
    readonly jobId: string;
    readonly secrets: readonly string[];
    /** Not a page from after it ended: you may have gone on by hand. */
    readonly until?: string;
    readonly step?: number;
  },
): string | null {
  const until = options.until ? new Date(Date.parse(options.until) + A_MOMENT_MS).toISOString() : "9999";
  const row = db
    .prepare(
      `select file from trace_snapshots where user_id = ? and job_id = ? and kind = 'dom' and created_at <= ?
       order by reason = ? desc, created_at desc limit 1`,
    )
    .get(options.userId, options.jobId, until, `stall at step ${options.step ?? "none"}`) as { file: string } | undefined;
  if (!row) return null;
  try {
    const html = gunzipSync(readFileSync(path.join(dir, row.file))).toString("utf8");
    const body = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "").replace(/\s+/g, " ");
    return masker(options.secrets.map((text) => ({ text, as: "private" })))(body).slice(0, MAX_PAGE_CHARS);
  } catch {
    return null;
  }
}

/** One page per problem that code can fix, from its latest application that has one. */
export function problemPages(
  db: DatabaseSync,
  dir: string,
  { report, secrets, userId }: { readonly report: HealReport; readonly secrets: readonly string[]; readonly userId: string },
): Record<string, string | null> {
  const pageOf = (p: Problem) => {
    for (const jobId of p.jobs) {
      const a = report.applications.find((one) => one.id === jobId);
      const step = a?.slowest.find((s) => problemKey(slowText(a.system, s.field)) === p.key)?.step;
      const page = lastPage(db, dir, { userId, jobId, secrets, ...(a ? { until: a.at } : {}), ...(step === undefined ? {} : { step }) });
      if (page) return page;
    }
    return null;
  };
  return Object.fromEntries(report.problems.filter((p) => p.fixable).slice(0, MAX_PAGES).map((p) => [p.key, pageOf(p)]));
}

function main(argv: readonly string[]): void {
  const option = (name: string) => argv[argv.indexOf(`--${name}`) + 1];
  const userId = argv.includes("--user") ? option("user") : undefined;
  if (!userId) throw new Error("--user is needed");
  const days = argv.includes("--days") ? Number(option("days")) : 3;
  const dir = process.env.APPLY_DATA_DIR ?? "/data";
  const db = new DatabaseSync(path.join(dir, "apply.db"), { readOnly: true } as object);
  const built = buildHealReport(db, { userId, days });
  const { secrets } = built;
  // Job Ops' inbox (self-heal/finish-mails.ts); "-" is stdin.
  const mails = argv.includes("--mails") ? (JSON.parse(readFileSync(option("mails") === "-" ? 0 : (option("mails") ?? 0), "utf8") || "[]") as MailRow[]) : [];
  const done = new Set(((argv.includes("--done") ? option("done") : "") ?? "").split(",").filter(Boolean));
  const report = { ...built.report, problems: withFinish(built.report.problems, finishProblems(mails, done, new Date(), built.mask)) };
  const pages = problemPages(db, path.join(dir, "traces"), { report, secrets, userId });
  process.stdout.write(JSON.stringify({ report, pages, secrets }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
