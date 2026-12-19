import { beforeEach, describe, expect, it, vi } from "vitest";

const best = vi.fn();
const processJob = vi.fn();
const isRunning = vi.fn(() => false);

vi.mock("@server/repositories/jobs", () => ({ getBestDiscoveredJobs: (...a: unknown[]) => best(...a) }));
vi.mock("@server/pipeline/index", () => ({
  getPipelineStatus: () => ({ isRunning: isRunning() }),
  processJob: (...a: unknown[]) => processJob(...a),
}));

const { topUpReady } = await import("./top-up");

const job = (id: string, links: { jobUrl?: string; applicationLink?: string }) => ({ id, ...links });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("topping up ready", () => {
  beforeEach(() => {
    best.mockReset();
    processJob.mockReset().mockResolvedValue({ success: true });
    isRunning.mockReturnValue(false);
  });

  it("tailors the best ones that can be applied to, never those only on a board, recent ones only", async () => {
    best.mockResolvedValue([
      job("linkedin", { jobUrl: "https://www.linkedin.com/jobs/view/1" }),
      job("lever", { jobUrl: "https://in.indeed.com/viewjob?jk=2", applicationLink: "https://jobs.lever.co/acme/2" }),
      job("workday", { jobUrl: "https://acme.wd3.myworkdayjobs.com/careers/job/3" }),
      job("ashby", { jobUrl: "https://jobs.ashbyhq.com/acme/4" }),
    ]);
    const now = new Date("2026-12-19T10:00:00Z");
    const got = await topUpReady({ count: 2, minScore: 70, now });
    expect(got.started).toEqual(["lever", "workday"]);
    expect(best).toHaveBeenCalledWith({ minScore: 70, since: "2026-12-05T10:00:00.000Z", limit: 20 });
    await settle();
    expect(processJob.mock.calls.map((c) => c[0])).toEqual(["lever", "workday"]);
  });

  it("one top-up at a time, and none while the daily search runs", async () => {
    let finish = () => {};
    processJob.mockReturnValue(new Promise((resolve) => (finish = () => resolve({ success: true }))));
    best.mockResolvedValue([job("a", { jobUrl: "https://jobs.lever.co/acme/1" })]);
    expect((await topUpReady({ count: 10, minScore: 70 })).started).toEqual(["a"]);
    expect((await topUpReady({ count: 10, minScore: 70 })).started).toEqual([]);
    finish();
    await settle();
    isRunning.mockReturnValue(true);
    expect(await topUpReady({ count: 10, minScore: 70 })).toMatchObject({ started: [], why: "The daily search is running" });
  });

  it("a job tried in the last day isn't tried again", async () => {
    best.mockResolvedValue([job("once", { jobUrl: "https://jobs.lever.co/acme/9" })]);
    const now = new Date("2026-12-19T10:00:00Z");
    expect((await topUpReady({ count: 10, minScore: 70, now })).started).toEqual(["once"]);
    await settle();
    expect((await topUpReady({ count: 10, minScore: 70, now: new Date("2026-12-19T12:00:00Z") })).started).toEqual([]);
    expect((await topUpReady({ count: 10, minScore: 70, now: new Date("2026-12-20T11:00:00Z") })).started).toEqual(["once"]);
  });

  it("says so when nothing waiting can be applied to", async () => {
    best.mockResolvedValue([job("n", { jobUrl: "https://www.naukri.com/job/1" })]);
    expect(await topUpReady({ count: 10, minScore: 70 })).toMatchObject({ started: [] });
    expect(processJob).not.toHaveBeenCalled();
  });
});
