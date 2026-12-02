import type { Job } from "@shared/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@server/repositories/jobs", () => ({ updateJob: vi.fn() }));
vi.mock("@server/repositories/settings", () => ({ getSetting: vi.fn() }));
vi.mock("./score-reuse", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./score-reuse")>()),
  loadReuseIndex: vi.fn(async () => new Map()),
}));

import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import * as settingsRepo from "@server/repositories/settings";
import { buildReuseIndex, loadReuseIndex } from "./score-reuse";
import {
  gateBeforeScoring,
  loadScoringGates,
  orderForScoring,
} from "./scoring-gates";

const PROMPT = `1. Skills: 0-50.
   - A non-JavaScript language or framework named in the job title counts as required: about 15.
2. Experience: 0-30.
3. Location: 0-20.
- "not a regular job", cap 25: an internship.
- "no listing to judge", cap 50: no description.`;
const DESCRIPTION = "Build product features in React and Node.js. ".repeat(6);
const job = (over: Partial<Job>) =>
  ({
    id: "j1",
    title: "Full Stack Engineer",
    employer: "Acme",
    status: "discovered",
    jobDescription: DESCRIPTION,
    ...over,
  }) as Job;

describe("scoring gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(settingsRepo.getSetting).mockImplementation(async (key) =>
      key === "scoringPromptTemplate" ? PROMPT : null,
    );
  });

  it("settles a live rule's job at its cap without the AI", async () => {
    const gates = await loadScoringGates();
    const verdict = await gateBeforeScoring(
      job({ title: "Software Engineering Intern" }),
      gates,
    );
    expect(verdict).toEqual({
      score: 25,
      reason:
        "capped at 25: not a regular job — pre-scored without AI (upper bound); Rescore for an exact score",
    });
    expect(jobsRepo.updateJob).toHaveBeenCalledWith("j1", {
      suitabilityScore: 25,
      suitabilityReason: verdict?.reason,
    });
  });

  it("only logs a watch-only rule and still sends the job to the AI", async () => {
    const gates = await loadScoringGates();
    expect(
      await gateBeforeScoring(job({ title: "Java Developer" }), gates),
    ).toBeNull();
    expect(jobsRepo.updateJob).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      "Pre-score (watch only): would cap without AI",
      expect.objectContaining({ rule: "title-language", bound: 65 }),
    );
  });

  it("reuses an identical posting's AI score before any rule", async () => {
    vi.mocked(loadReuseIndex).mockResolvedValueOnce(
      buildReuseIndex([
        {
          id: "old",
          employer: "Acme",
          title: "Full Stack Engineer",
          location: null,
          jobDescription: DESCRIPTION,
          suitabilityScore: 81,
          suitabilityReason: "Good fit.",
        },
      ]),
    );
    const gates = await loadScoringGates();
    expect(await gateBeforeScoring(job({}), gates)).toEqual({
      score: 81,
      reason: "Good fit. (reused from old)",
    });
  });

  it("keeps blocked keywords first, and hashes the run's own instructions", async () => {
    vi.mocked(settingsRepo.getSetting).mockImplementation(async (key) =>
      key === "blockedTitleKeywords"
        ? JSON.stringify(["intern"])
        : key === "scoringPromptTemplate"
          ? PROMPT
          : "saved instructions",
    );
    const gates = await loadScoringGates("  run instructions ");
    expect(
      (await gateBeforeScoring(job({ title: "Intern" }), gates))?.score,
    ).toBe(0);
    const [hashWithRun] = vi.mocked(loadReuseIndex).mock.calls[0];
    await loadScoringGates();
    expect(vi.mocked(loadReuseIndex).mock.calls[1][0]).not.toBe(hashWithRun);
  });

  it("orders jobs by what they could score", async () => {
    const gates = await loadScoringGates();
    expect(
      orderForScoring(
        [job({ id: "intern", title: "Intern" }), job({ id: "ok" })],
        gates,
      ).map((j) => j.id),
    ).toEqual(["ok", "intern"]);
  });
});
