/**
 * Daily search: runs one of your saved searches (search presets) every day, the way the Run
 * button does, so new jobs are found and scored without you starting it. Closed postings are
 * removed by the job-liveness sweep, which also runs after each search.
 *
 * Read from environment variables rather than the settings registry so this fork-only feature
 * stays out of files that change upstream:
 *
 *   DAILY_SEARCH_PRESET   the saved search's name (unset: no daily search)
 *   DAILY_SEARCH_HOUR     0-23, UTC (default: 1, which is 06:30 in India)
 *   DAILY_SEARCH_HOURS    several runs a day, UTC hours separated by commas ("0,12");
 *                         when set, it replaces DAILY_SEARCH_HOUR
 *
 * How far back each run looks is JOB_DISCOVERY_MAX_AGE_HOURS (job-liveness config).
 * Each user can switch their own daily search off in Settings → Automatic runs.
 */

import { logger } from "@infra/logger";
import { runWithRequestContext } from "@infra/request-context";
import { sanitizeUnknown } from "@infra/sanitize";
import { isDemoMode } from "@server/config/demo";
import { db, schema } from "@server/db/index";
import { getPipelineStatus, runPipeline } from "@server/pipeline/index";
import { isAutomationEnabled } from "@server/services/automation/automation-settings";
import { reserveHostedUsage } from "@server/services/hosted-usage";
import { ensurePipelineSearchTerms } from "@server/services/pipeline-search-terms";
import { createScheduler } from "@server/utils/scheduler";
import { createLocationIntent } from "@shared/location-intelligence.js";
import type { PipelineSearchPresetConfig } from "@shared/types";
import { eq } from "drizzle-orm";

const { pipelineSearchPresets } = schema;

const DEFAULT_HOUR = 1;

export interface DailySearchConfig {
  /** The saved search to run; null turns the daily search off. */
  presetName: string | null;
  /** UTC hour it runs at (the first of `hours`). */
  hour: number;
  /** Every UTC hour it runs at, earliest first. */
  hours: number[];
}

const validHour = (hour: number) =>
  Number.isInteger(hour) && hour >= 0 && hour <= 23;

export function getDailySearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): DailySearchConfig {
  const name = env.DAILY_SEARCH_PRESET?.trim();
  const one = Number.parseInt(env.DAILY_SEARCH_HOUR ?? "", 10);
  const several = [
    ...new Set(
      (env.DAILY_SEARCH_HOURS ?? "")
        .split(",")
        .map((h) => (h.trim() === "" ? Number.NaN : Number(h.trim())))
        .filter(validHour),
    ),
  ].sort((a, b) => a - b);
  const hours = several.length
    ? several
    : [validHour(one) ? one : DEFAULT_HOUR];
  return {
    presetName: name ? name : null,
    hour: hours[0] ?? DEFAULT_HOUR,
    hours,
  };
}

/** What a saved search runs with: the same settings the Run button sends. */
export function runConfigFor(config: PipelineSearchPresetConfig) {
  return {
    topN: config.topN,
    minSuitabilityScore: config.minSuitabilityScore,
    sources: config.sources,
    scoringInstructions: config.scoringInstructions,
    runBudget: config.runBudget,
    locationIntent: createLocationIntent({
      selectedCountry: config.country,
      cityLocations: config.cityLocations,
      proximity: config.proximity ?? null,
      workplaceTypes: config.workplaceTypes,
      geoScope: config.searchScope,
      matchStrictness: config.matchStrictness,
    }),
    ...(config.watchlistSelectedSourceIds
      ? { watchlistSelectedSourceIds: config.watchlistSelectedSourceIds }
      : {}),
  };
}

export type DailySearchStart = "started" | "busy" | "off";

/**
 * Starts the saved search for its owner: "busy" when a search is already
 * running there, "off" when the owner switched their daily search off.
 */
async function startForOwner(
  preset: typeof pipelineSearchPresets.$inferSelect,
): Promise<DailySearchStart> {
  return runWithRequestContext(
    { tenantId: preset.tenantId, userId: preset.userId ?? undefined },
    async () => {
      if (!(await isAutomationEnabled("dailySearch"))) return "off";
      if (getPipelineStatus().isRunning) return "busy";
      const config = preset.config as PipelineSearchPresetConfig;
      await ensurePipelineSearchTerms({
        requestedSearchTerms: config.searchTerms,
      });
      const usage = await reserveHostedUsage({ action: "pipeline_run" });
      void runPipeline(runConfigFor(config), {
        hostedUsageReservationId: usage.reservation?.id ?? null,
      }).catch((error) => {
        logger.error("Daily search run failed", {
          error: sanitizeUnknown(error),
        });
      });
      return "started";
    },
  );
}

/**
 * Fork: run one owner's saved daily search now (used by the scoring catch-up
 * after a subscription usage reset). Same preset and settings as the daily run.
 */
export async function startDailySearchForOwner(owner: {
  tenantId: string;
  userId: string | null;
}): Promise<DailySearchStart | "no-preset"> {
  const { presetName } = getDailySearchConfig();
  if (!presetName) return "no-preset";
  const presets = await db
    .select()
    .from(pipelineSearchPresets)
    .where(eq(pipelineSearchPresets.name, presetName));
  const preset = presets.find(
    (candidate) =>
      candidate.tenantId === owner.tenantId &&
      (owner.userId === null || (candidate.userId ?? null) === owner.userId),
  );
  if (!preset) return "no-preset";
  return startForOwner(preset);
}

const DAILY_SEARCH_OUTCOME_MESSAGES: Record<DailySearchStart, string> = {
  started: "Daily search started",
  busy: "Daily search skipped: a search is already running",
  off: "Daily search skipped: switched off by its owner",
};

async function runDailySearch(): Promise<void> {
  const { presetName } = getDailySearchConfig();
  if (!presetName) return;
  const presets = await db
    .select()
    .from(pipelineSearchPresets)
    .where(eq(pipelineSearchPresets.name, presetName));
  if (presets.length === 0) {
    logger.warn("Daily search: no saved search with that name", { presetName });
    return;
  }
  for (const preset of presets) {
    try {
      const outcome = await startForOwner(preset);
      logger.info(DAILY_SEARCH_OUTCOME_MESSAGES[outcome], {
        presetName,
        tenantId: preset.tenantId,
      });
    } catch (error) {
      logger.warn("Daily search couldn't start", {
        presetName,
        error: sanitizeUnknown(error),
      });
    }
  }
}

/** One scheduler per run of the day (each keeps its own daily timer). */
const schedulers: ReturnType<typeof createScheduler>[] = [];

export function initializeDailySearch(): void {
  const config = getDailySearchConfig();
  if (!config.presetName || isDemoMode()) {
    logger.info("Daily search is off (DAILY_SEARCH_PRESET not set)");
    return;
  }
  for (const hour of config.hours) {
    const scheduler = createScheduler(`daily-search@${hour}`, runDailySearch);
    scheduler.start(hour);
    schedulers.push(scheduler);
  }
}

export function getDailySearchNextRun(): string | null {
  return (
    schedulers
      .map((s) => s.getNextRun())
      .filter((next): next is string => next !== null)
      .sort()[0] ?? null
  );
}
