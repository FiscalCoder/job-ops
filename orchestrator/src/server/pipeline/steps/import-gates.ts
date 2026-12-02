import { logger } from "@infra/logger";
import { listRolesSince } from "@server/repositories/job-roles";
import * as jobsRepo from "@server/repositories/jobs";
import { deduplicateJobsByPostingKey } from "@shared/job-matching.js";
import { postingKeysOf } from "@shared/posting-key.js";
import type { CreateJobInput } from "@shared/types";
import { dropReposts, REPOST_WINDOW_DAYS, sqliteTime } from "./repost-match";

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
  const known = new Set(
    (await storedLinks()).flatMap((job) => postingKeysOf(job)),
  );
  const byPosting = deduplicateJobsByPostingKey(jobs, known);
  if (byPosting.merged + byPosting.alreadyStored > 0) {
    logger.info("Matched discovered jobs by posting id before import", {
      merged: byPosting.merged,
      alreadyStored: byPosting.alreadyStored,
    });
  }
  const { jobs: fresh, reposts } = dropReposts(
    byPosting.jobs,
    await storedRoles(),
  );
  if (reposts > 0)
    logger.info("Dropped reposts of roles already stored", { reposts });
  return fresh;
}

/** Roles stored in the repost window; none when they can't be read (nothing is dropped). */
async function storedRoles() {
  try {
    return await listRolesSince(
      sqliteTime(Date.now() - REPOST_WINDOW_DAYS * 24 * 60 * 60 * 1000),
    );
  } catch (error) {
    logger.warn("Couldn't read stored roles for the repost check", { error });
    return [];
  }
}
