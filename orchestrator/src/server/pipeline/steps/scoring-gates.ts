import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import * as settingsRepo from "@server/repositories/settings";
import { getDefaultPromptTemplate } from "@shared/prompt-template-definitions.js";
import type { Job } from "@shared/types";
import {
  findMatchingKeyword,
  parseKeywordListSetting,
} from "./keyword-filters";
import {
  orderForScoring as orderByCeiling,
  type PrescoreRules,
  prescoreJob,
  prescoreReason,
  rulesFromPrompt,
  SKIP_BELOW,
} from "./prescore";
import {
  findReusable,
  loadReuseIndex,
  promptHash,
  type ReusableScore,
  reusedReason,
} from "./score-reuse";

/**
 * Fork: every check that settles a job's score without an LLM call lives here, so
 * upstream `score-jobs.ts` keeps one hook however many checks the fork adds.
 */
export interface ScoringGates {
  blockedTitleKeywords: string[];
  rejectionPhrases: string[];
  /** Upper-bound rules read from the live scoring prompt (prescore.ts). */
  prescore: PrescoreRules;
  /** AI scores reusable under the current prompt (score-reuse.ts). */
  reusable: ReadonlyMap<string, ReusableScore>;
}

export interface GateVerdict {
  score: number;
  reason: string;
}

/** Reads the gate settings once per scoring run. */
export async function loadScoringGates(
  scoringInstructions?: string,
): Promise<ScoringGates> {
  const blockedTitleKeywords = parseKeywordListSetting(
    (await settingsRepo.getSetting("blockedTitleKeywords")) ?? undefined,
  );
  const rejectionPhrases = parseKeywordListSetting(
    (await settingsRepo.getSetting("rejectionPhrases")) ?? undefined,
  );
  const template =
    (await settingsRepo.getSetting("scoringPromptTemplate")) ??
    getDefaultPromptTemplate("scoringPromptTemplate");
  // As the scorer does: the run's instructions, else the saved ones.
  const instructions =
    scoringInstructions?.trim() ||
    ((await settingsRepo.getSetting("scoringInstructions")) ?? "");
  const model = (await settingsRepo.getSetting("modelScorer")) ?? "";
  return {
    blockedTitleKeywords,
    rejectionPhrases,
    prescore: rulesFromPrompt(template),
    reusable: await loadReuseIndex(promptHash([template, instructions, model])),
  };
}

/** The jobs in scoring order: those that could score highest first. */
export const orderForScoring = <T extends Job>(
  jobs: readonly T[],
  gates: ScoringGates,
): T[] => orderByCeiling(jobs, gates.prescore);

/** Settles (and stores) the job's score when no LLM call is needed; otherwise null. */
export async function gateBeforeScoring(
  job: Job,
  gates: ScoringGates,
): Promise<GateVerdict | null> {
  return (
    (await keywordGate(job, gates)) ??
    (await reuseGate(job, gates)) ??
    (await prescoreGate(job, gates))
  );
}

/** Same company, role and description already scored by the AI under this prompt. */
async function reuseGate(
  job: Job,
  gates: ScoringGates,
): Promise<GateVerdict | null> {
  const hit = findReusable(job, gates.reusable);
  if (!hit) return null;
  const reason = reusedReason(hit);
  await jobsRepo.updateJob(job.id, {
    suitabilityScore: hit.score,
    suitabilityReason: reason,
  });
  logger.info("Reused an AI score for an identical posting", {
    jobId: job.id,
    reusedFrom: hit.id,
    score: hit.score,
  });
  return { score: hit.score, reason };
}

/** A live rule caps the job below any cutoff: store that bound. Watch-only rules just log. */
async function prescoreGate(
  job: Job,
  gates: ScoringGates,
): Promise<GateVerdict | null> {
  const hits = prescoreJob(job, gates.prescore).filter(
    (hit) => hit.bound < SKIP_BELOW,
  );
  const live = hits.find((hit) => hit.live);
  if (!live) {
    const watch = hits[0];
    if (watch)
      logger.info("Pre-score (watch only): would cap without AI", {
        jobId: job.id,
        title: job.title,
        rule: watch.rule,
        bound: watch.bound,
      });
    return null;
  }
  const reason = prescoreReason(live);
  await jobsRepo.updateJob(job.id, {
    suitabilityScore: live.bound,
    suitabilityReason: reason,
  });
  logger.info("Pre-scored job without AI", {
    jobId: job.id,
    title: job.title,
    rule: live.rule,
    bound: live.bound,
  });
  return { score: live.bound, reason };
}

async function keywordGate(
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
