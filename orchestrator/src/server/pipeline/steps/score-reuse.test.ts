import type { ScoredRole } from "@server/repositories/job-roles";
import type { Job } from "@shared/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = new Map<string, string>();
vi.mock("@infra/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@server/services/automation/automation-settings", () => ({
  readPrivateSetting: vi.fn(async (key: string) => saved.get(key) ?? null),
  writePrivateSetting: vi.fn(async (key: string, value: string) => {
    saved.set(key, value);
  }),
}));
vi.mock("@server/repositories/job-roles", () => ({
  listScoredSince: vi.fn(async () => []),
}));

import { listScoredSince } from "@server/repositories/job-roles";
import {
  buildReuseIndex,
  findReusable,
  loadReuseIndex,
  promptHash,
  reusedReason,
} from "./score-reuse";

const DESCRIPTION = "We build payments infrastructure in TypeScript. ".repeat(
  6,
);
const row = (over: Partial<ScoredRole>): ScoredRole => ({
  id: "old",
  employer: "Acme",
  title: "Backend Engineer",
  location: "Pune",
  jobDescription: DESCRIPTION,
  suitabilityScore: 82,
  suitabilityReason: "Strong Node match.",
  ...over,
});
const job = (over: Partial<Job>) =>
  ({
    id: "new",
    employer: "Acme Inc",
    title: "Backend Engineer - Pune",
    location: "Pune",
    jobDescription: `  ${DESCRIPTION}`,
    ...over,
  }) as Job;

describe("score reuse", () => {
  beforeEach(() => saved.clear());

  it("reuses an AI score for the same company, role and description", () => {
    const hit = findReusable(job({}), buildReuseIndex([row({})]));
    expect(hit).toMatchObject({ id: "old", score: 82 });
    expect(hit && reusedReason(hit)).toBe(
      "Strong Node match. (reused from old)",
    );
  });

  it("never reuses across another description, a short description, or itself", () => {
    const index = buildReuseIndex([row({})]);
    expect(
      findReusable(job({ jobDescription: "Other text" }), index),
    ).toBeNull();
    expect(
      findReusable(
        job({ jobDescription: "x" }),
        buildReuseIndex([row({ jobDescription: "x" })]),
      ),
    ).toBeNull();
    expect(findReusable(job({ id: "old" }), index)).toBeNull();
  });

  it("never reuses a score that didn't come from the AI", () => {
    for (const suitabilityReason of [
      'Auto-rejected: title matched blocked keyword "java"',
      "capped at 25: not a regular job — pre-scored without AI (upper bound); Rescore for an exact score",
      "Good fit. (reused from abc)",
    ])
      expect(
        findReusable(job({}), buildReuseIndex([row({ suitabilityReason })])),
      ).toBeNull();
  });

  it("only reads scores from the current prompt's epoch, starting a new one on change", async () => {
    const day = 24 * 60 * 60 * 1000;
    await loadReuseIndex(promptHash(["v8", ""]), Date.UTC(2026, 11, 1));
    await loadReuseIndex(promptHash(["v8", ""]), Date.UTC(2026, 11, 5));
    await loadReuseIndex(promptHash(["v9", ""]), Date.UTC(2026, 11, 5) + day);
    expect(vi.mocked(listScoredSince).mock.calls.map((c) => c[0])).toEqual([
      "2026-12-01 00:00:00",
      "2026-12-01 00:00:00",
      "2026-12-06 00:00:00",
    ]);
  });

  it("reuses nothing when stored scores can't be read", async () => {
    vi.mocked(listScoredSince).mockRejectedValueOnce(new Error("db down"));
    expect((await loadReuseIndex("h")).size).toBe(0);
  });
});
