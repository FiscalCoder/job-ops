import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe.sequential("job-roles repository", () => {
  let tempDir: string;
  let jobsRepo: Awaited<typeof import("./jobs")>;
  let roles: Awaited<typeof import("./job-roles")>;

  beforeEach(async () => {
    vi.resetModules();
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-job-roles-repo-"));
    process.env.DATA_DIR = tempDir;
    process.env.NODE_ENV = "test";
    await import("../db/migrate");
    jobsRepo = await import("./jobs");
    roles = await import("./job-roles");
  });

  afterEach(async () => {
    const { closeDb } = await import("../db/index");
    closeDb();
    await rm(tempDir, { recursive: true, force: true });
  });

  const create = (n: number) =>
    jobsRepo.createJob({
      source: "linkedin",
      title: "Backend Engineer",
      employer: "Acme",
      jobUrl: `https://example.com/${n}`,
      jobDescription: `text ${n}`,
    });

  it("reads descriptions by id", async () => {
    const [a, b] = [await create(1), await create(2)];
    expect(await roles.listDescriptions([a.id, b.id, "none"])).toEqual(
      new Map([
        [a.id, "text 1"],
        [b.id, "text 2"],
      ]),
    );
    expect(await roles.listDescriptions([])).toEqual(new Map());
  });

  it("refreshes an open job's links, never one you have dealt with", async () => {
    const job = await create(1);
    const links = {
      jobUrl: "https://example.com/new",
      sourceJobId: "li-2",
      datePosted: "2026-12-01",
    };
    expect(await roles.refreshPosting(job.id, links)).toBe(true);
    expect(await jobsRepo.getJobById(job.id)).toMatchObject({
      ...links,
      status: "discovered",
      jobDescription: "text 1",
    });

    await jobsRepo.updateJob(job.id, { status: "applied" });
    expect(
      await roles.refreshPosting(job.id, { ...links, jobUrl: "https://x.com" }),
    ).toBe(false);
    expect((await jobsRepo.getJobById(job.id))?.jobUrl).toBe(links.jobUrl);
  });

  it("rejects a link another job already has", async () => {
    const [a] = [await create(1), await create(2)];
    await expect(
      roles.refreshPosting(a.id, {
        jobUrl: "https://example.com/2",
        sourceJobId: null,
        datePosted: "2026-12-01",
      }),
    ).rejects.toThrow();
  });
});
