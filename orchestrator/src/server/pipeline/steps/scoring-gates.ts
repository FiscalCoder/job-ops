import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import * as settingsRepo from "@server/repositories/settings";
import type { Job } from "@shared/types";
import {
  findMatchingKeyword,
  parseKeywordListSetting,
} from "./keyword-filters";

/**
 * Fork: every check that settles a job's score without an LLM call lives here, so
 * upstream `score-jobs.ts` keeps one hook however many checks the fork adds.
 */
export interface ScoringGates {
  blockedTitleKeywords: string[];
  rejectionPhrases: string[];
}

export interface GateVerdict {
  score: number;
  reason: string;
}

/** Reads the gate settings once per scoring run. */
export async function loadScoringGates(): Promise<ScoringGates> {
  const blockedTitleKeywords = parseKeywordListSetting(
    (await settingsRepo.getSetting("blockedTitleKeywords")) ?? undefined,
  );
  const rejectionPhrases = parseKeywordListSetting(
    (await settingsRepo.getSetting("rejectionPhrases")) ?? undefined,
  );
  return { blockedTitleKeywords, rejectionPhrases };
}

/** Settles (and stores) the job's score when no LLM call is needed; otherwise null. */
export async function gateBeforeScoring(
  job: Job,
  gates: ScoringGates,
): Promise<GateVerdict | null> {
  const matchedTitleKeyword = findMatchingKeyword(
    job.title,
    gates.blockedTitleKeywords,
  );
  const matchedRejectionPhrase = matchedTitleKeyword
    ? null
    : findMatchingKeyword(job.jobDescription, gates.rejectionPhrases);
  if (!matchedTitleKeyword && !matchedRejectionPhrase) return null;

  const reason = matchedTitleKeyword
    ? `Auto-rejected: title matched blocked keyword "${matchedTitleKeyword}"`
    : `Auto-rejected: description matched rejection phrase "${matchedRejectionPhrase}"`;

  await jobsRepo.updateJob(job.id, {
    suitabilityScore: 0,
    suitabilityReason: reason,
    ...(job.status !== "applied" ? { status: "skipped" as const } : {}),
  });

  logger.info("Auto-rejected job via keyword/phrase pre-filter", {
    jobId: job.id,
    title: job.title,
    matchedTitleKeyword,
    matchedRejectionPhrase,
  });

  return { score: 0, reason };
}
