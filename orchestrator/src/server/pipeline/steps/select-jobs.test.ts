import type { PipelineConfig } from "@shared/types";
import { describe, expect, it, vi } from "vitest";
import { selectJobsStep } from "./select-jobs";

vi.mock("@server/repositories/settings", () => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
}));

const baseConfig: PipelineConfig = {
  topN: 2,
  minSuitabilityScore: 50,
  sources: ["gradcracker"],
  outputDir: "./tmp",
  enableCrawling: true,
  enableScoring: true,
  enableImporting: true,
  enableAutoTailoring: true,
};

describe("selectJobsStep", () => {
  it("filters by min score, sorts descending, and limits topN", async () => {
    const jobs = [
      { id: "a", suitabilityScore: 90, suitabilityReason: "high" },
      { id: "b", suitabilityScore: 45, suitabilityReason: "low" },
      { id: "c", suitabilityScore: 80, suitabilityReason: "med" },
      { id: "d", suitabilityScore: 70, suitabilityReason: "ok" },
    ] as any;

    const selected = await selectJobsStep({
      scoredJobs: jobs,
      mergedConfig: baseConfig,
    });

    expect(selected.map((job) => job.id)).toEqual(["a", "c"]);
  });

  it("skips jobs whose every link is a job board's", async () => {
    const jobs = [
      { id: "board", suitabilityScore: 95, suitabilityReason: "", jobUrl: "https://www.linkedin.com/jobs/view/1" },
      { id: "both-boards", suitabilityScore: 94, suitabilityReason: "", jobUrl: "https://in.indeed.com/viewjob?jk=1", applicationLink: "https://www.naukri.com/job/1" },
      { id: "company", suitabilityScore: 80, suitabilityReason: "", jobUrl: "https://www.linkedin.com/jobs/view/2", applicationLink: "https://jobs.lever.co/acme/2" },
      { id: "workday", suitabilityScore: 75, suitabilityReason: "", jobUrl: "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/3" },
      // freehire's links say nothing themselves: what it said about the source does.
      { id: "via-board", suitabilityScore: 99, suitabilityReason: "", jobUrl: "https://freehire.me/api/v1/go/a", applicationLink: "https://freehire.me/api/v1/go/a", listingType: "aggregator:linkedin" },
    ] as any;

    const selected = await selectJobsStep({ scoredJobs: jobs, mergedConfig: baseConfig });

    expect(selected.map((job) => job.id)).toEqual(["company", "workday"]);
  });

  it("keeps freehire jobs from an employer's own system, of unknown source, or with the employer's link", async () => {
    const jobUrl = "https://freehire.me/api/v1/go/a";
    const jobs = [
      { id: "ats", suitabilityScore: 90, suitabilityReason: "", jobUrl, listingType: "ats:workday" },
      { id: "unknown", suitabilityScore: 89, suitabilityReason: "", jobUrl, listingType: null },
      { id: "found", suitabilityScore: 88, suitabilityReason: "", jobUrl, applicationLink: "https://jobs.lever.co/acme/2", listingType: "aggregator:himalayas" },
      { id: "social", suitabilityScore: 87, suitabilityReason: "", jobUrl, listingType: "social:telegram" },
    ] as any;

    const selected = await selectJobsStep({ scoredJobs: jobs, mergedConfig: { ...baseConfig, topN: 9 } });

    expect(selected.map((job) => job.id)).toEqual(["ats", "unknown", "found"]);
  });

  it("breaks score ties toward selected locations when requested", async () => {
    const settingsRepo = await import("@server/repositories/settings");
    vi.mocked(settingsRepo.getAllSettings).mockResolvedValue({
      locationSearchScope: "remote_worldwide_prioritize_selected",
      jobspyCountryIndeed: "croatia",
      searchCities: "Zagreb",
    } as any);

    const jobs = [
      {
        id: "remote-anywhere",
        suitabilityScore: 80,
        suitabilityReason: "tie",
        location: "Remote - Worldwide",
      },
      {
        id: "zagreb",
        suitabilityScore: 80,
        suitabilityReason: "tie",
        location: null,
        locationEvidence: {
          location: "Zagreb, Croatia",
          country: "croatia",
        },
      },
    ] as any;

    const selected = await selectJobsStep({
      scoredJobs: jobs,
      mergedConfig: { ...baseConfig, topN: 1 },
    });

    expect(selected.map((job) => job.id)).toEqual(["zagreb"]);
  });
});
