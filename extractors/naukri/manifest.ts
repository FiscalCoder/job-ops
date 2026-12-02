import { withRemoteSearch } from "@shared/remote-search.js";
import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import {
  MIN_NEW_JOBS_PER_SEARCH,
  naukriFreshnessFor,
  runNaukri,
} from "./src/run";

function toProgress(event: {
  type: string;
  termIndex: number;
  termTotal: number;
  searchTerm: string;
  location?: string;
  pageNo?: number;
  totalCollected?: number;
  jobsFoundTerm?: number;
}): ExtractorProgressEvent {
  const locationSuffix = event.location ? ` in ${event.location}` : "";

  if (event.type === "term_start") {
    return {
      phase: "list",
      termsProcessed: Math.max(event.termIndex - 1, 0),
      termsTotal: event.termTotal,
      currentUrl: event.searchTerm,
      detail: `Naukri: term ${event.termIndex}/${event.termTotal} (${event.searchTerm}${locationSuffix})`,
    };
  }

  if (event.type === "page_fetched") {
    return {
      phase: "list",
      termsProcessed: Math.max(event.termIndex - 1, 0),
      termsTotal: event.termTotal,
      listPagesProcessed: event.pageNo ?? 0,
      jobPagesEnqueued: event.totalCollected ?? 0,
      jobPagesProcessed: event.totalCollected ?? 0,
      currentUrl: `page ${event.pageNo ?? 0}`,
      detail: `Naukri: term ${event.termIndex}/${event.termTotal}, page ${event.pageNo ?? 0} (${event.totalCollected ?? 0} collected)`,
    };
  }

  return {
    phase: "list",
    termsProcessed: event.termIndex,
    termsTotal: event.termTotal,
    currentUrl: event.searchTerm,
    detail: `Naukri: completed term ${event.termIndex}/${event.termTotal} (${event.searchTerm}${locationSuffix}) — ${event.jobsFoundTerm ?? 0} jobs`,
  };
}

export const manifest: ExtractorManifest = {
  id: "naukri",
  displayName: "Naukri",
  providesSources: ["naukri"],
  locationCapabilities: {
    naukri: { supportedCountryKeys: ["india"] },
  },
  async run(context) {
    if (context.shouldCancel?.()) {
      return { success: true, jobs: [] };
    }

    const configuredMaxJobsPerTerm = context.settings.naukriMaxJobsPerTerm
      ? parseInt(context.settings.naukriMaxJobsPerTerm, 10)
      : 50;
    const locationCount = Math.max(
      1,
      context.sourceLocationPlan?.requestedCities.length ?? 0,
    );
    // Fork: a search reads 20 results whatever the limit, so keep at least a few of them.
    const maxJobsPerTerm = Math.max(
      MIN_NEW_JOBS_PER_SEARCH,
      Math.ceil(configuredMaxJobsPerTerm / locationCount),
    );
    const existingJobUrls = await context.getExistingJobUrls?.();

    const result = await runNaukri({
      cookieStorageDir: context.cookieStorageDir,
      searchTerms: context.searchTerms,
      // Fork (remote-search.ts): Naukri takes "Remote" as a place.
      locations: withRemoteSearch(
        resolveSearchCities({
          list: context.sourceLocationPlan?.requestedCities,
          single:
            context.settings.searchCities ?? context.settings.jobspyLocation,
        }),
        context.locationIntent,
      ),
      existingJobUrls,
      maxJobsPerTerm,
      freshness: naukriFreshnessFor(process.env.JOB_DISCOVERY_MAX_AGE_HOURS),
      shouldCancel: context.shouldCancel,
      onProgress: (event) => {
        if (context.shouldCancel?.()) return;
        context.onProgress?.(toProgress(event));
      },
    });

    if (!result.success) {
      return {
        success: false,
        jobs: [],
        error: result.error,
        challengeRequired: result.challengeRequired,
      };
    }

    return { success: true, jobs: result.jobs };
  },
};

export default manifest;
