import { logger } from "@infra/logger";
import {
  listDescriptions,
  listRolesSince,
  refreshPosting,
} from "@server/repositories/job-roles";
import * as jobsRepo from "@server/repositories/jobs";
import { deduplicateJobsByPostingKey } from "@shared/job-matching.js";
import { postingKeysOf } from "@shared/posting-key.js";
import type { CreateJobInput } from "@shared/types";
import {
  dropReposts,
  linkRefreshes,
  REPOST_WINDOW_DAYS,
  repostCandidates,
  sqliteTime,
} from "./repost-match";

/**
 * Fork: every check that drops or merges discovered jobs before import lives here, so
 * upstream `import-jobs.ts` keeps one hook however many checks the fork adds.
 */

/** Stored jobs' links; none when they can't be read (the URL match still applies). */
async function storedLinks() {
  try {
    return await jobsRepo.listJobLinks();
  } catch (error) {
    logger.warn("Couldn't read stored job links for posting matching", {
      error,
    });
    return [];
  }
}

/**
 * The same posting under another link (an ATS id or requisition in the URL), including
 * postings already stored. Upstream's fuzzy title+employer match runs after this.
 */
export async function dedupeBeforeImport(
  jobs: CreateJobInput[],
): Promise<CreateJobInput[]> {
  const stored = await storedLinks();
  const known = new Set(stored.flatMap((job) => postingKeysOf(job)));
  const byPosting = deduplicateJobsByPostingKey(jobs, known);
  if (byPosting.merged + byPosting.alreadyStored > 0) {
    logger.info("Matched discovered jobs by posting id before import", {
      merged: byPosting.merged,
      alreadyStored: byPosting.alreadyStored,
    });
  }
  const {
    jobs: fresh,
    reposts,
    matches,
  } = await withoutReposts(byPosting.jobs);
  if (reposts > 0) {
    const refreshed = await refreshLinks(
      matches,
      new Set(stored.map((job) => job.jobUrl)),
    );
    logger.info("Dropped reposts of roles already stored", {
      reposts,
      refreshed,
    });
  }
  return fresh;
}

/** The jobs without reposts of stored roles; all of them when those can't be read. */
async function withoutReposts(jobs: CreateJobInput[]) {
  try {
    const candidates = repostCandidates(
      jobs,
      await listRolesSince(
        sqliteTime(Date.now() - REPOST_WINDOW_DAYS * 24 * 60 * 60 * 1000),
      ),
    );
    const ids = [...candidates.values()].flat().map((role) => role.id);
    return dropReposts(
      jobs,
      candidates,
      await listDescriptions([...new Set(ids)]),
    );
  } catch (error) {
    logger.warn("Couldn't read stored roles for the repost check", { error });
    return { jobs, reposts: 0, matches: [] };
  }
}

/** Open jobs take their newer repost's link. How many did; a failure leaves the old link. */
async function refreshLinks(
  matches: Parameters<typeof linkRefreshes>[0],
  storedUrls: ReadonlySet<string>,
): Promise<number> {
  let refreshed = 0;
  for (const { id, links } of linkRefreshes(matches, storedUrls)) {
    try {
      if (await refreshPosting(id, links)) refreshed += 1;
    } catch (error) {
      logger.warn("Couldn't point a job at its repost", { jobId: id, error });
    }
  }
  return refreshed;
}
