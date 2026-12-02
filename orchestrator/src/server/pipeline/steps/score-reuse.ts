import { createHash } from "node:crypto";
import { logger } from "@infra/logger";
import {
  listScoredSince,
  type ScoredRole,
} from "@server/repositories/job-roles";
import {
  readPrivateSetting,
  writePrivateSetting,
} from "@server/services/automation/automation-settings";
import { companyRoleKey } from "@shared/role-key.js";
import type { Job } from "@shared/types";
import { sqliteTime } from "./repost-match";

/**
 * Fork: a job whose company, role and description match one the AI already scored under the
 * same scoring prompt, instructions and model reuses that score instead of a new AI call.
 * "Same prompt" is an epoch: the time the prompt last changed. Any job discovered since then
 * was scored under the current prompt, so no score is ever reused across a prompt change.
 */
const EPOCH_KEY = "scoringPromptEpoch";
/** Shorter descriptions are too generic to prove two postings are the same. */
const MIN_DESCRIPTION = 200;
const NOT_FROM_AI = /^Auto-rejected|pre-scored without AI|\(reused from /;

export interface ReusableScore {
  readonly id: string;
  readonly score: number;
  readonly reason: string;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export const promptHash = (parts: readonly string[]) =>
  sha(parts.join("\n\u0000"));

/** Company + role + exact description; null when the description is too short to trust. */
export function reuseKey(job: {
  employer: string;
  title: string;
  location?: string | null;
  jobDescription?: string | null;
}): string | null {
  const description = (job.jobDescription ?? "").trim();
  if (description.length < MIN_DESCRIPTION) return null;
  return `${companyRoleKey(job)}|${sha(description)}`;
}

export function buildReuseIndex(
  rows: readonly ScoredRole[],
): Map<string, ReusableScore> {
  const index = new Map<string, ReusableScore>();
  for (const row of rows) {
    if (NOT_FROM_AI.test(row.suitabilityReason ?? "")) continue;
    const key = reuseKey(row);
    if (key && !index.has(key))
      index.set(key, {
        id: row.id,
        score: row.suitabilityScore,
        reason: row.suitabilityReason ?? "",
      });
  }
  return index;
}

/** The stored score this job can reuse (never its own), or null. */
export function findReusable(
  job: Job,
  index: ReadonlyMap<string, ReusableScore>,
): ReusableScore | null {
  const key = reuseKey(job);
  const hit = key ? index.get(key) : undefined;
  return hit && hit.id !== job.id ? hit : null;
}

export const reusedReason = (hit: ReusableScore) =>
  `${hit.reason} (reused from ${hit.id})`;

/** When the scoring prompt last changed; resets to now when its hash differs. */
async function promptEpoch(hash: string, now: number): Promise<string> {
  const saved = await readPrivateSetting(EPOCH_KEY);
  try {
    const epoch = JSON.parse(saved ?? "") as { hash?: string; since?: string };
    if (epoch.hash === hash && epoch.since) return epoch.since;
  } catch {
    /* no epoch yet: start one */
  }
  const since = sqliteTime(now);
  await writePrivateSetting(EPOCH_KEY, JSON.stringify({ hash, since }));
  return since;
}

/** Scores reusable under this prompt; empty (nothing reused) when they can't be read. */
export async function loadReuseIndex(
  hash: string,
  now = Date.now(),
): Promise<Map<string, ReusableScore>> {
  try {
    return buildReuseIndex(await listScoredSince(await promptEpoch(hash, now)));
  } catch (error) {
    logger.warn("Couldn't load reusable scores", { error });
    return new Map();
  }
}
