import type { StoredRole } from "@server/repositories/job-roles";
import { mayBeSameJob } from "@shared/job-matching-guards.js";
import { companyRoleKey } from "@shared/role-key.js";
import type { CreateJobInput } from "@shared/types";

/**
 * Fork: a role you already have, posted again under a new link (a LinkedIn/Naukri repost, or
 * the same role on another board), is dropped before import so it isn't scored a second time.
 * A repost of an expired job is let through: the role is live again.
 */
export const REPOST_WINDOW_DAYS = 60;

/** A `discovered_at` cutoff in SQLite's own format ("YYYY-MM-DD HH:MM:SS"). */
export const sqliteTime = (ms: number) =>
  new Date(ms).toISOString().replace("T", " ").slice(0, 19);

export function dropReposts(
  incoming: CreateJobInput[],
  stored: readonly StoredRole[],
): { jobs: CreateJobInput[]; reposts: number } {
  const byRole = new Map<string, StoredRole[]>();
  for (const role of stored) {
    if (role.status === "expired") continue;
    const key = companyRoleKey(role);
    byRole.set(key, [...(byRole.get(key) ?? []), role]);
  }
  const jobs = incoming.filter((job) => {
    const known = byRole.get(companyRoleKey(job)) ?? [];
    return !known.some((role) =>
      mayBeSameJob(job, {
        ...job,
        title: role.title,
        location: role.location ?? undefined,
      }),
    );
  });
  return { jobs, reposts: incoming.length - jobs.length };
}
