/**
 * Fork, run each morning before applying (apply-assistant/auto-apply/retailor.timer): the best
 * Ready jobs auto-apply could open, that don't have per-job bullets yet, are tailored again
 * (headline, summary, skills, experience bullets) and get a fresh PDF.
 * `npx tsx src/server/services/tailored-experience.daily.ts <userId> <tenantId> [count]`
 */
import { logger } from "@infra/logger";
import { runWithRequestContext } from "@infra/request-context";
import { generateFinalPdf, summarizeJob } from "@server/pipeline/orchestrator";
import * as jobsRepo from "@server/repositories/jobs";
import type { Job } from "@shared/types";
import { hasTailoredExperience, openable } from "./tailored-experience";
import { workNotesTailoringOn } from "./work-notes";

const MIN_SCORE = 70;
/** Stop after this many failures in a row: most likely the Claude limit. */
const MAX_FAILURES_IN_A_ROW = 3;
async function readyJobs(): Promise<Job[]> {
  const all: Job[] = [];
  for (let offset = 0; ; ) {
    const page = await jobsRepo.getReadyJobsWithGeneratedPdfs(200, offset);
    all.push(...page);
    offset += page.length;
    if (page.length < 200) return all;
  }
}

async function main(userId: string, tenantId: string, count: number) {
  if (!workNotesTailoringOn()) return "off (WORK_NOTES_TAILORING is not 1)";
  const picks = (await readyJobs())
    .filter(
      (job) =>
        (job.suitabilityScore ?? 0) >= MIN_SCORE &&
        openable(job) &&
        !hasTailoredExperience(job.id),
    )
    .sort((a, b) => (b.suitabilityScore ?? 0) - (a.suitabilityScore ?? 0))
    .slice(0, count);
  let done = 0;
  let failuresInARow = 0;
  for (const job of picks) {
    const tailored = await summarizeJob(job.id, { force: true });
    const pdf = tailored.success ? await generateFinalPdf(job.id) : tailored;
    if (pdf.success) {
      done++;
      failuresInARow = 0;
      continue;
    }
    logger.warn("Daily re-tailoring failed for a job", {
      userId,
      tenantId,
      jobId: job.id,
      error: pdf.error,
    });
    if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) break;
  }
  return `${done} of ${picks.length} re-tailored`;
}

const [userId, tenantId, count] = process.argv.slice(2);
if (!userId || !tenantId) {
  process.stderr.write("usage: <userId> <tenantId> [count]\n");
  process.exit(2);
}
const result = await runWithRequestContext({ tenantId, userId }, () =>
  main(userId, tenantId, Number(count) || 20),
);
process.stdout.write(`${result}\n`);
process.exit(0);
