import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { buildHealReport } from "./heal-report.js";

/**
 * Everything recorded about the last days' applications, for self-heal to search through as a
 * person would (the report only points at a problem):
 *   docker logs … | node --import tsx server/src/tools/heal-evidence.ts --user <id> --out <dir> [--days 3]
 * Answers and employers are masked in every text. Screenshots can't be: only Claude sees them, as
 * it does when a form is filled.
 */

const MAX_PAGES = 60;
const MAX_IMAGES = 40;
const MAX_LOG_CHARS = 400_000;

interface Row {
  readonly job_id: string;
  readonly ts: string;
  readonly source: string;
  readonly kind: string;
  readonly step_seq: number | null;
  readonly message: string;
  readonly data_json: string | null;
}
interface Call {
  readonly created_at: string;
  readonly job_id: string;
  readonly step_seq: number | null;
  readonly field_label: string | null;
  readonly purpose: string;
  readonly model: string;
  readonly duration_ms: number;
  readonly error: string | null;
}
interface Snapshot {
  readonly job_id: string;
  readonly kind: string;
  readonly reason: string;
  readonly file: string;
  readonly created_at: string;
}

const GUIDE = `# Recordings of the last applications

Answers and employers' names are replaced by <what they are>. A job has the same id everywhere.

- steps.tsv: every field filled: job, system, start, seconds, seconds of it waiting for Claude, outcome, field, result. Start here: compare fields, jobs and times of day.
- events.jsonl: every event in order, with its data (one JSON object per line).
- claude-calls.tsv: each question to Claude: when it was answered, job, step, purpose, model, seconds, error.
- report.json: the summary the problem was picked from, with every application.
- pages/<job>/<time>-<why>.html: the page as it was then, without scripts and styles. .png or .jpg: a screenshot.
- server.log: the server's own log.
- git-log.txt: the last changes to the code, with their diffs.
`;

const cell = (text: string) => text.replace(/\s+/g, " ").slice(0, 300);
const slug = (text: string) => text.replace(/[^\w]+/g, "-").slice(0, 60);

export function writeEvidence(
  db: DatabaseSync,
  options: {
    readonly userId: string;
    readonly days: number;
    readonly traces: string;
    readonly out: string;
    readonly log?: string;
    readonly now?: Date;
  },
): void {
  const { userId, traces, out, log = "" } = options;
  const { report, mask } = buildHealReport(db, options);
  const systems = new Map(report.applications.map((a) => [a.id, a.system]));
  const save = (name: string, text: string) => writeFileSync(path.join(out, name), text);
  mkdirSync(out, { recursive: true });
  save("README.md", GUIDE);
  save("report.json", JSON.stringify(report, null, 1));

  const events = (
    db
      .prepare(
        `select job_id, ts, source, kind, step_seq, message, data_json from trace_events
         where user_id = ? and ts >= ? order by ts, id`,
      )
      .all(userId, report.from) as unknown as Row[]
  ).filter((e) => systems.has(e.job_id));
  save(
    "events.jsonl",
    events
      .map(({ data_json, message, ...e }) =>
        JSON.stringify({ ...e, message: mask(message), ...(data_json ? { data: mask(data_json) } : {}) }),
      )
      .join("\n"),
  );

  const calls = db
    .prepare(
      `select created_at, job_id, step_seq, field_label, purpose, model, duration_ms, error from ai_calls
       where user_id = ? and created_at >= ? and job_id is not null order by created_at`,
    )
    .all(userId, report.from) as unknown as Call[];
  save(
    "claude-calls.tsv",
    ["answered\tjob\tstep\tpurpose\tmodel\tseconds\tfield\terror"]
      .concat(
        calls.map((c) =>
          [c.created_at, c.job_id, c.step_seq ?? "", c.purpose, c.model, c.duration_ms / 1000, cell(mask(c.field_label ?? "")), cell(mask(c.error ?? ""))].join("\t"),
        ),
      )
      .join("\n"),
  );

  const started = new Map<string, Row>();
  const steps = events.flatMap((e) => {
    const key = `${e.job_id} ${e.step_seq}`;
    if (e.kind === "step-start") started.set(key, e);
    const start = started.get(key);
    if (!start || !/^step-(filled|failed)$/.test(e.kind)) return [];
    started.delete(key);
    const [from, to] = [Date.parse(start.ts), Date.parse(e.ts)];
    const claude = calls
      .filter((c) => c.job_id === e.job_id && Date.parse(c.created_at) > from && Date.parse(c.created_at) <= to)
      .reduce((ms, c) => ms + c.duration_ms, 0);
    return [
      [e.job_id, systems.get(e.job_id), start.ts, ((to - from) / 1000).toFixed(1), (claude / 1000).toFixed(1), e.kind.slice(5), cell(mask(start.message.replace(/^Filling /, ""))), cell(mask(e.message))].join("\t"),
    ];
  });
  save("steps.tsv", ["job\tsystem\tstart\tseconds\tclaude\toutcome\tfield\tresult", ...steps].join("\n"));

  const snapshots = (
    db
      .prepare(
        `select job_id, kind, reason, file, created_at from trace_snapshots
         where user_id = ? and created_at >= ? order by created_at desc`,
      )
      .all(userId, report.from) as unknown as Snapshot[]
  ).filter((s) => systems.has(s.job_id));
  const pages = snapshots.filter((s) => s.kind === "dom").slice(0, MAX_PAGES);
  const images = snapshots.filter((s) => s.kind !== "dom").slice(0, MAX_IMAGES);
  for (const s of [...pages, ...images]) {
    const folder = path.join(out, "pages", s.job_id);
    const name = `${s.created_at.slice(11, 19).replace(/:/g, "")}-${slug(mask(s.reason))}`;
    mkdirSync(folder, { recursive: true });
    try {
      if (s.kind !== "dom") {
        copyFileSync(path.join(traces, s.file), path.join(folder, `${name}${path.extname(s.file)}`));
        continue;
      }
      const html = gunzipSync(readFileSync(path.join(traces, s.file))).toString("utf8");
      writeFileSync(path.join(folder, `${name}.html`), mask(html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "")));
    } catch (error) {
      writeFileSync(path.join(folder, `${name}.missing.txt`), String(error));
    }
  }
  save("server.log", mask(log.slice(-MAX_LOG_CHARS)));
}

function main(argv: readonly string[]): void {
  const option = (name: string) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
  const userId = option("user");
  const out = option("out");
  if (!userId || !out) throw new Error("--user and --out are needed");
  const dir = process.env.APPLY_DATA_DIR ?? "/data";
  const db = new DatabaseSync(path.join(dir, "apply.db"), { readOnly: true } as object);
  rmSync(out, { recursive: true, force: true });
  writeEvidence(db, {
    userId,
    out,
    days: Number(option("days") ?? 3),
    traces: path.join(dir, "traces"),
    log: process.stdin.isTTY ? "" : readFileSync(0, "utf8"),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
