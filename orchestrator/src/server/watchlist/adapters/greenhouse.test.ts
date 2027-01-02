import type { WatchlistSelectedSource } from "@shared/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { greenhouseWatchlistAdapter } from "./greenhouse";

const source: WatchlistSelectedSource = {
  id: "source-acme",
  catalogSourceId: "greenhouse:acme",
  label: "Acme",
  careersUrl: "https://job-boards.greenhouse.io/acme",
  cxsJobsUrl: null,
  sourceType: "greenhouse",
  isCustom: false,
  sortOrder: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const posting = (id: number, url: string) => ({
  id,
  title: "Software Engineer",
  absolute_url: url,
  location: { name: "Pune, India" },
  content: "&lt;p&gt;Build things.&lt;/p&gt;",
  first_published: "2026-06-01T00:00:00-04:00",
});

const answering = (body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body)),
  );

describe("greenhouse watchlist adapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns every posting of a large board", async () => {
    answering({
      jobs: Array.from({ length: 120 }, (_, i) =>
        posting(i + 1, `https://job-boards.greenhouse.io/acme/jobs/${i + 1}`),
      ),
      meta: { total: 120 },
    });

    const result = await greenhouseWatchlistAdapter.fetchJobs({ source });

    expect(result.jobs).toHaveLength(120);
  });

  it("links a posting on the company's own site to Greenhouse, in the list and the import", async () => {
    const own = "https://acme.example/careers/?gh_jid=77";
    answering({ jobs: [posting(77, own)], meta: { total: 1 } });
    const { jobs } = await greenhouseWatchlistAdapter.fetchJobs({ source });
    answering(posting(77, own));
    const { draft } = await greenhouseWatchlistAdapter.prepareImportDraft({
      source,
      jobRef: "https://boards-api.greenhouse.io/v1/boards/acme/jobs/77",
    });

    const link = "https://job-boards.greenhouse.io/acme/jobs/77";
    expect(jobs[0]).toMatchObject({ jobUrl: own, applicationLink: link });
    expect(draft).toMatchObject({ jobUrl: own, applicationLink: link });
  });

  it("keeps a Greenhouse address as it is", async () => {
    const eu = "https://job-boards.eu.greenhouse.io/acme/jobs/78";
    answering({ jobs: [posting(78, eu)], meta: { total: 1 } });

    const { jobs } = await greenhouseWatchlistAdapter.fetchJobs({ source });

    expect(jobs[0]?.applicationLink).toBe(eu);
  });
});
