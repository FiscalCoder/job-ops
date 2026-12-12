import type { DatabaseSync } from "node:sqlite";
import { currentUser } from "./owner.js";

/**
 * What unattended autopilot did with each job. "sending" is saved before Submit is clicked, so
 * a crash, a lost connection or a second browser can never send the same application twice.
 */

export const ATTEMPT_STATUSES = ["sending", "submitted", "unconfirmed", "held"] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export interface Attempt {
  readonly jobId: string;
  readonly runId: string;
  readonly status: AttemptStatus;
  readonly reason: string;
  readonly updatedAt: string;
}

export function createAttemptsRepo(db: DatabaseSync) {
  // Once another run may have sent it, only that run's own outcome changes the record.
  const saveStmt = db.prepare(
    `insert into apply_attempts (user_id, job_id, run_id, status, reason) values (?, ?, ?, ?, ?)
     on conflict(user_id, job_id) do update set run_id = excluded.run_id, status = excluded.status,
       reason = excluded.reason, updated_at = datetime('now')
     where apply_attempts.status = 'held' or
       (apply_attempts.run_id = excluded.run_id and apply_attempts.status <> 'submitted')`,
  );
  const listStmt = db.prepare(
    `select job_id as jobId, run_id as runId, status, reason, updated_at as updatedAt
     from apply_attempts where user_id = ? order by updated_at desc`,
  );
  const clearStmt = db.prepare(
    "delete from apply_attempts where user_id = ? and job_id = ? and status = 'held'",
  );
  return {
    /** False when another run may already have sent this application. */
    save(attempt: Omit<Attempt, "updatedAt">): boolean {
      const { jobId, runId, status, reason } = attempt;
      return Number(saveStmt.run(currentUser(), jobId, runId, status, reason).changes) > 0;
    },
    list(): Attempt[] {
      return listStmt.all(currentUser()) as unknown as Attempt[];
    },
    /** Lets a held job be tried again; one that may have been sent stays. */
    clearHeld(jobId: string): boolean {
      return Number(clearStmt.run(currentUser(), jobId).changes) > 0;
    },
  };
}

export type AttemptsRepo = ReturnType<typeof createAttemptsRepo>;
