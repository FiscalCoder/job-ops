import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { WORK_NOTES_KEY } from "../claude/work-notes.js";

/**
 * What went wrong and where the time went, for self-heal (self-heal/README.md) and for you:
 *   node --import tsx server/src/tools/heal-report.ts --user <id> [--days 3]
 * Read only. Your answers and the employers' names are replaced everywhere: the report goes to
 * Claude, and a fix made from it ends in a public repository.
 */

const MINUTE = 60_000;
/** Nothing heard for this long: the run is over, whether or not it said so. */
const SILENT_MS = 30 * MINUTE;
const SLOW_STEP_S = 60;
const SLOW_START_S = 60;
const BLOCKING_RUN = 3;
const TAIL_EVENTS = 25;
const MAX_PAGE_CHARS = 60_000;

/** Held on purpose, or waiting for something only you have: no code change fixes these (or, for sign-ins, self-heal may not make it). */
export const NOT_CODE =
  /captcha|has no saved answer|no saved answer|may already have been sent|already reads as applied|no longer (available|accepting)|stopped responding to your connection|\bsms\b|text message|wrong email|account already exists|security clearance|today's applications|past the sign-in|is still blank: |needs you: Claude: /i;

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
  readonly slowest: readonly { readonly field: string; readonly seconds: number }[];
  /** The longest time with nothing happening, and what came before it. */
  readonly silence: { readonly seconds: number; readonly after: string } | null;
  readonly failed: readonly string[];
  readonly lastEvents: readonly string[];
}

export interface Problem {
  readonly key: string;
  readonly kind: "failure" | "slow";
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

function application(
  id: string,
  all: readonly EventRow[],
  saved: { status: string; reason: string; updated_at: string } | undefined,
  claudeMs: number,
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
  const steps = new Map<number, { label: string; from: number }>();
  const took: { field: string; seconds: number }[] = [];
  let silence: Application["silence"] = null;
  events.forEach((e, i) => {
    const gap = i ? (at(e) - at(events[i - 1])) / 1000 : 0;
    if (gap > (silence?.seconds ?? 10) && gap < SILENT_MS / 1000)
      silence = { seconds: Math.round(gap), after: `${events[i - 1]?.kind}: ${events[i - 1]?.message.slice(0, 120)}` };
    if (e.step_seq === null) return;
    if (e.kind === "step-start") steps.set(e.step_seq, { label: e.message.replace(/^Filling /, ""), from: at(e) });
    const start = steps.get(e.step_seq);
    if (start && /^step-(filled|failed)$/.test(e.kind)) {
      took.push({ field: start.label.slice(0, 120), seconds: seconds(start.from, at(e)) ?? 0 });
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
      total: seconds(at(opened ?? running), last),
      claude: Math.round(claudeMs / 1000),
    },
    slowest: took.sort((a, b) => b.seconds - a.seconds).slice(0, 5),
    silence,
    failed: events
      .filter((e) => /^(step-failed|error|trace-problem)$/.test(e.kind))
      .map((e) => e.message.slice(0, 400))
      .slice(-10),
    lastEvents: events.slice(-TAIL_EVENTS).map((e) => `${e.ts.slice(11, 19)} ${e.kind}: ${e.message.slice(0, 240)}`),
  };
}

const failedOnes = (a: Application) => a.outcome !== "submitted";

export function problemsOf(applications: readonly Application[]): Problem[] {
  const found = applications.flatMap((a) => [
    ...(failedOnes(a) ? [{ a, kind: "failure" as const, text: `${a.outcome}: ${a.reason}` }] : []),
    ...a.slowest
      .filter((s) => s.seconds >= SLOW_STEP_S)
      .map((s) => ({ a, kind: "slow" as const, text: `slow field on ${a.system}: ${s.field}` })),
    ...((a.seconds.firstField ?? 0) >= SLOW_START_S
      ? [{ a, kind: "slow" as const, text: `slow first field on ${a.system}` }]
      : []),
  ]);
  const groups = grouped(found, (f) => problemKey(f.text));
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
        y.count - x.count,
    );
}

/** The last few applications all failed, none of them only because of you. */
export const isBlocked = (applications: readonly Application[]): boolean => {
  const latest = applications
    .filter((a) => a.outcome !== "never started")
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, BLOCKING_RUN);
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
): { report: HealReport; secrets: string[] } {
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
  const claude = new Map(
    (
      db
        .prepare(
          "select job_id, sum(duration_ms) ms from ai_calls where user_id = ? and created_at >= ? and job_id is not null group by job_id",
        )
        .all(options.userId, from.replace("T", " ").slice(0, 19)) as unknown as { job_id: string; ms: number }[]
    ).map((r) => [r.job_id, r.ms]),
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
    .flatMap(([id, events]) => application(id, events, attempts.get(id), claude.get(id) ?? 0, now, lastActivity) ?? [])
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ id, at: when, ...rest }) => ({ id, at: when, ...masked(rest) }));
  const counts: Record<string, number> = {};
  for (const a of applications) counts[a.outcome] = (counts[a.outcome] ?? 0) + 1;
  return {
    report: { from, counts, blocked: isBlocked(applications), problems: problemsOf(applications), applications },
    secrets: [...new Set(secrets.map((s) => s.text.trim()).filter((s) => s.length >= 5))],
  };
}

/** The page as it was when the job failed, masked: what Claude needs to see to fix a field. */
export function lastPage(
  db: DatabaseSync,
  dir: string,
  options: { readonly userId: string; readonly jobId: string; readonly secrets: readonly string[] },
): string | null {
  const row = db
    .prepare(
      "select file from trace_snapshots where user_id = ? and job_id = ? and kind = 'dom' order by created_at desc limit 1",
    )
    .get(options.userId, options.jobId) as { file: string } | undefined;
  if (!row) return null;
  try {
    const html = gunzipSync(readFileSync(path.join(dir, row.file))).toString("utf8");
    const body = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "").replace(/\s+/g, " ");
    return masker(options.secrets.map((text) => ({ text, as: "private" })))(body).slice(0, MAX_PAGE_CHARS);
  } catch {
    return null;
  }
}

function main(argv: readonly string[]): void {
  const option = (name: string) => argv[argv.indexOf(`--${name}`) + 1];
  const userId = argv.includes("--user") ? option("user") : undefined;
  if (!userId) throw new Error("--user is needed");
  const days = argv.includes("--days") ? Number(option("days")) : 3;
  const dir = process.env.APPLY_DATA_DIR ?? "/data";
  const db = new DatabaseSync(path.join(dir, "apply.db"), { readOnly: true } as object);
  const { report, secrets } = buildHealReport(db, { userId, days });
  const pages = Object.fromEntries(
    report.problems
      .filter((p) => p.fixable)
      .slice(0, 5)
      .flatMap((p) => p.jobs.slice(-1))
      .map((jobId) => [jobId, lastPage(db, path.join(dir, "traces"), { userId, jobId, secrets })]),
  );
  process.stdout.write(JSON.stringify({ report, pages, secrets }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
