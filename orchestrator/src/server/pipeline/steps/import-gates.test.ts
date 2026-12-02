import type { CreateJobInput } from "@shared/types";
import { describe, expect, it, vi } from "vitest";
import { dedupeBeforeImport } from "./import-gates";

vi.mock("@infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}));
vi.mock("@server/repositories/jobs", () => ({
  listJobLinks: vi.fn(async () => []),
}));
const { TEXT } = vi.hoisted(() => ({
  TEXT: Array.from({ length: 60 }, (_, i) => `word${i}`).join(" "),
}));
vi.mock("@server/repositories/job-roles", () => ({
  listDescriptions: vi.fn(async () => new Map([["s1", TEXT]])),
  listRolesSince: vi.fn(async () => [
    {
      id: "s1",
      employer: "Acme",
      title: "Backend Engineer",
      location: "Pune",
      status: "skipped",
      discoveredAt: "2026-11-30 10:00:00",
    },
  ]),
}));

const job = (title: string): CreateJobInput => ({
  source: "naukri",
  title,
  employer: "Acme",
  location: "Pune",
  jobUrl: `https://example.com/${title}`,
  jobDescription: TEXT,
});

describe("dedupeBeforeImport", () => {
  it("drops reposts of stored roles and keeps new ones", async () => {
    const kept = await dedupeBeforeImport([
      job("Backend Engineer - Pune"),
      job("Frontend Engineer"),
    ]);
    expect(kept.map((j) => j.title)).toEqual(["Frontend Engineer"]);
  });

  it("drops nothing when stored roles can't be read", async () => {
    const { listRolesSince } = await import("@server/repositories/job-roles");
    vi.mocked(listRolesSince).mockRejectedValueOnce(new Error("db down"));
    expect(await dedupeBeforeImport([job("Backend Engineer")])).toHaveLength(1);
  });
});
