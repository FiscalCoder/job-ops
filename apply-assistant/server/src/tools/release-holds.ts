import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

/**
 * Puts held jobs back, to be applied to again:
 *   node --import tsx server/src/tools/release-holds.ts --user <id> --jobs <id,id> --why "..."
 *   node --import tsx server/src/tools/release-holds.ts --user <id> --temporary
 * --jobs: what held them is fixed (self-heal does this after a fix is live). --temporary: what
 * held them has passed by itself. Only jobs on hold, nothing sent, that you haven't sent yourself.
 */

export const MAX_RELEASES = 2;
/** Claude's share for the application was spent or Claude was away: both are back a day later. */
const TEMPORARY = /application's budget|daily (limit|share|cap|token)|couldn't be reached|is still blank: /i;
const TEMPORARY_MS = 24 * 3_600_000;
/** Left open for you in auto-apply's browser (two hours, auto-apply/hand-over.ts): applied to again meanwhile, it could be sent twice. */
const YOURS_MS = 130 * 60_000;
const JOB_ID = /^[\w-]{1,64}$/;
const SENT_BY_YOU = /^You submitted|^Marked Applied|^You clicked "[^"]*(submit|apply now|send|finish)/i;

export interface Release {
  readonly userId: string;
  /** The jobs a fix was made for; left out: those whose reason has passed. */
  readonly jobs?: readonly string[];
  readonly why: string;
  readonly now?: Date;
}

export function releaseHolds(db: DatabaseSync, { userId, jobs, why, now = new Date() }: Release): string[] {
  const wanted = jobs && new Set(jobs.filter((id) => JOB_ID.test(id)));
  const held = db
    .prepare("select job_id as id, reason, updated_at as at from apply_attempts where user_id = ? and status = 'held'")
    .all(userId) as unknown as { id: string; reason: string; at: string }[];
  const eventsOf = db.prepare("select ts, kind, message from trace_events where user_id = ? and job_id = ?");
  const clear = db.prepare("delete from apply_attempts where user_id = ? and job_id = ? and status = 'held'");
  const note = db.prepare(
    "insert into trace_events (user_id, job_id, ts, source, kind, message) values (?, ?, ?, 'server', 'requeued', ?)",
  );
  return held.flatMap(({ id, reason, at }) => {
    const since = Date.parse(`${at.replace(" ", "T")}Z`);
    const due = wanted ? wanted.has(id) : TEMPORARY.test(reason) && now.getTime() - since >= TEMPORARY_MS;
    if (!due) return [];
    const events = eventsOf.all(userId, id) as unknown as { ts: string; kind: string; message: string }[];
    if (events.some((e) => Date.parse(e.ts) >= since && SENT_BY_YOU.test(e.message))) return [];
    if (events.some((e) => e.kind === "handed-over" && now.getTime() - Date.parse(e.ts) < YOURS_MS)) return [];
    if (events.filter((e) => e.kind === "requeued").length >= MAX_RELEASES) return [];
    if (!Number(clear.run(userId, id).changes)) return [];
    note.run(userId, id, now.toISOString(), `Back in the queue: ${why}`);
    return [id];
  });
}

function main(argv: readonly string[]): void {
  const option = (name: string) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
  const userId = option("user");
  const jobs = option("jobs")?.split(",").filter(Boolean);
  if (!userId) throw new Error("--user is needed");
  if (!jobs && !argv.includes("--temporary")) throw new Error("--jobs or --temporary is needed");
  const db = new DatabaseSync(path.join(process.env.APPLY_DATA_DIR ?? "/data", "apply.db"));
  db.exec("pragma busy_timeout = 5000");
  const why = option("why") ?? (jobs ? "what held it is fixed" : "what held it has passed");
  process.stdout.write(`${releaseHolds(db, { userId, ...(jobs ? { jobs } : {}), why }).length}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
