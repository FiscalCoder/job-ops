export {};
// Runs inside the Job Ops container (heal.sh pipes it in), read only: the last two weeks' emails of
// the kind "finish your application", and later emails of the same senders (a thank-you settles
// one). heal-report.ts groups them (finishProblems).
import { createRequire } from "node:module";

const DAYS = 14;
const Database = createRequire("/app/orchestrator/package.json")("better-sqlite3");
const db = new Database(`${process.env.DATA_DIR ?? "/app/data"}/jobs.db`, { readonly: true });
const since = Date.now() - DAYS * 86_400_000;
const rows = db
  .prepare(
    `select id, from_domain domain, sender_name sender, subject, snippet, received_at at, matched_job_id jobId
     from post_application_messages where user_id = ? and received_at >= ? order by received_at`,
  )
  .all(process.env.HEAL_USER ?? "", since);
db.close();
// No process.exit(): it cuts the output off at the pipe's 64 KB; Node ends once it is written.
process.stdout.write(`HEAL${JSON.stringify(rows)}\n`);
