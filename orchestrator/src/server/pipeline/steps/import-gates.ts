import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import { deduplicateJobsByPostingKey } from "@shared/job-matching.js";
import { postingKeysOf } from "@shared/posting-key.js";
import type { CreateJobInput } from "@shared/types";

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
  return byPosting.jobs;
}
