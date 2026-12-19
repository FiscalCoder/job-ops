import { logger } from "@infra/logger";
import { getRequestContext } from "@infra/request-context";
import { getPipelineStatus, processJob } from "@server/pipeline/index";
import { onlyOnBoards } from "@server/pipeline/steps/board-only";
import { getBestDiscoveredJobs } from "@server/repositories/jobs";

/**
 * Fork: auto-apply ran out of ready jobs before the day's applications were sent. The best few
 * still waiting in "discovered" that can be applied to (not only on LinkedIn or a board) are
 * tailored now, the same way the daily search does it, instead of waiting for its next run.
 */

/** Older than this, a posting is often gone already. */
const RECENT_DAYS = 14;
const DAY_MS = 24 * 3_600_000;
/** Users with a top-up being tailored: one at a time each. */
const tailoring = new Set<string>();
/** When each job was last tried: one whose tailoring failed isn't tried again every round. */
const triedAt = new Map<string, number>();

export interface TopUp {
  readonly started: readonly string[];
  readonly why: string;
}

export async function topUpReady(input: {
  count: number;
  minScore: number;
  now?: Date;
}): Promise<TopUp> {
  const context = getRequestContext();
  const key = `${context?.tenantId ?? ""}:${context?.userId ?? ""}`;
  if (tailoring.has(key)) return { started: [], why: "The last top-up is still being tailored" };
  if (getPipelineStatus().isRunning) return { started: [], why: "The daily search is running" };

  const now = (input.now ?? new Date()).getTime();
  const since = new Date(now - RECENT_DAYS * DAY_MS).toISOString();
  const jobs = (await getBestDiscoveredJobs({ minScore: input.minScore, since, limit: input.count * 10 }))
    .filter((job) => !onlyOnBoards(job) && now - (triedAt.get(job.id) ?? 0) > DAY_MS)
    .slice(0, input.count);
  if (jobs.length === 0) return { started: [], why: "No job waiting in discovered can be applied to" };

  tailoring.add(key);
  for (const job of jobs) triedAt.set(job.id, now);
  // Tailoring takes a while a job: answered now, done after, still in the caller's context.
  void (async () => {
    try {
      for (const job of jobs) {
        const result = await processJob(job.id);
        if (!result.success) logger.warn("Top-up: a job wasn't tailored", { jobId: job.id, error: result.error });
      }
    } catch (error) {
      logger.warn("Top-up stopped", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      tailoring.delete(key);
    }
  })();
  return { started: jobs.map((job) => job.id), why: `Tailoring ${jobs.length} job(s) for ready` };
}
