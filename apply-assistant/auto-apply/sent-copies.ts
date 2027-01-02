import { type Applied, companyOf, LIMITS, type QueuedJob, type Tried, utc } from "./pick.ts";

/**
 * The same job is often in the queue twice (a job board's link and the company's own posting).
 * pick.ts leaves a second copy alone only while its twin is still in the queue; once the twin is
 * sent it leaves the queue, and its copy would be applied to again (the site says "already
 * applied", or takes a second application). These copies are left out before the picker sees them.
 */

const DAY_MS = 86_400_000;

/** The key pick.ts gives a job listed twice: its company and its title's words. */
export const sameJob = (j: { readonly employer: string; readonly title: string }): string =>
  `${companyOf(j.employer)} | ${j.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;

/** Job Ops' list gives each applied job's title too; Applied names only what the picker reads. */
type Sent = Applied & { readonly title?: string | null };

export interface LeftOut {
  readonly jobId: string;
  /** The job it is a copy of, when auto-apply sent it; else "Job Ops". */
  readonly of: string;
}

/** The queue without copies of a job sent, or maybe sent, in the last 30 days: by auto-apply or in Job Ops (also by hand). */
export function withoutSentCopies(
  queue: readonly QueuedJob[],
  applied: readonly Sent[],
  tried: readonly Tried[],
  now: Date,
): { readonly queue: QueuedJob[]; readonly left: LeftOut[] } {
  const since = now.getTime() - LIMITS.companyDays * DAY_MS;
  const sent = new Map<string, string>();
  for (const a of applied)
    if (a.title && a.appliedAt && utc(a.appliedAt).getTime() > since) sent.set(sameJob({ employer: a.employer, title: a.title }), "Job Ops");
  for (const t of tried)
    if ((t.outcome === "submitted" || t.outcome === "unconfirmed") && Date.parse(t.at) > since) sent.set(sameJob(t), t.jobId);
  const left: LeftOut[] = [];
  const kept = queue.filter((j) => {
    const of = sent.get(sameJob(j));
    if (of === undefined || of === j.jobId) return true;
    left.push({ jobId: j.jobId, of });
    return false;
  });
  return { queue: kept, left };
}
