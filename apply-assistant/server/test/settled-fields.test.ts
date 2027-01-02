import type Anthropic from "@anthropic-ai/sdk";
import { expect, it, vi } from "vitest";
import { createClaudeAnswerer, type MessagesApi } from "../src/claude/answerer.js";
import {
  type JobOpsApi,
  JobOpsError,
  type JobOpsJob,
} from "../src/jobops/client.js";
import { createPlans } from "../src/plan/plans-service.js";
import type { WorkdayPage } from "../src/plan/workday-schema.js";
import { createAnswerBankRepo } from "../src/store/answer-bank-repo.js";
import { createApplyTargetsRepo } from "../src/store/apply-targets-repo.js";
import { createChoicePicksRepo } from "../src/store/choice-picks-repo.js";
import { createClaudeAnswersRepo } from "../src/store/claude-answers-repo.js";
import { createSettled } from "../src/plan/settled.js";
import { openStore } from "../src/store/db.js";
import { createFillPlansRepo } from "../src/store/fill-plans-repo.js";
import { createFormSchemasRepo } from "../src/store/form-schemas-repo.js";
import { runAsUser } from "../src/store/owner.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * "Are you legally able to work in India?" was planned as "India" (your saved country), Claude set it
 * to "Yes" on the page, and nothing was kept: every later visit failed the same way and paid again.
 */

const job: JobOpsJob = {
  id: "job-1",
  title: "Mobile Engineer",
  employer: "Example Co",
  status: "ready",
  jobUrl: "https://careers.example.com/jobs/1",
  applicationLink: null,
  suitabilityScore: 80,
};
const jobOps: JobOpsApi = {
  login: async () => ({ token: "good", expiresIn: 3600 }),
  me: async () => ({ id: "u1", username: "me", isSystemAdmin: true }),
  listJobs: async () => ({ jobs: [job], total: 1, revision: "r" }),
  getJob: async (_t, id) => {
    if (id !== "job-1") throw new JobOpsError(404, "NOT_FOUND", "no job");
    return { ...job, location: "Remote", jobDescription: "Fully remote." };
  },
  updateJob: async () => {},
  addNote: async () => {},
  markApplied: async () => {},
  skipJob: async () => {},
  getPdf: async () => new Uint8Array(),
  getDesignResume: async () => fakeDesignResume,
};

const RIGHTS = "Are you legally able to work in India?";
const SHIFT = "Which of our support rotas would suit you best?";
const page: WorkdayPage = {
  system: "generic",
  step: "/apply",
  fields: [
    { ref: "#r", key: "r", label: RIGHTS, kind: "dropdown", required: true, options: ["Yes", "No"] },
    { ref: "#s", key: "s", label: SHIFT, kind: "dropdown", required: true, options: ["Early", "Late"] },
  ],
};

it("plans what the field took last time, without Claude, until your own answer changes", () =>
  runAsUser("u1", async () => {
    const create = vi.fn<MessagesApi["create"]>(async () => ({
      model: "fake", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: "text", text: JSON.stringify({ answers: [] }) }],
    }) as unknown as Anthropic.Message);
    const db = openStore(":memory:");
    const answers = createAnswerBankRepo(db);
    const cache = createClaudeAnswersRepo(db);
    const plans = createPlans({
      jobOps, answers, targets: createApplyTargetsRepo(db), schemas: createFormSchemasRepo(db), plans: createFillPlansRepo(db),
      choicePicks: createChoicePicksRepo(db), settled: createSettled(cache),
      answerer: createClaudeAnswerer({ messages: { create }, cache, mapModel: "claude-haiku-5-5", draftModel: "claude-sonnet-5-5" }),
    });
    const entry = async (label: string, on = page) => {
      const found = (await plans.planPage("good", "job-1", on)).entries.find((e) => e.label === label);
      if (!found) throw new Error(`no entry for ${label}`);
      return found;
    };
    const before = { rights: await entry(RIGHTS), shift: await entry(SHIFT) };
    expect(before.shift).toMatchObject({ status: "needs-you", value: null });
    plans.settle("job-1", { ref: "#r", label: RIGHTS, planned: before.rights.value, value: "Yes" });
    plans.settle("job-1", { ref: "#s", label: SHIFT, planned: null, value: "Late" });

    create.mockClear();
    expect(await entry(RIGHTS)).toMatchObject({ status: "fill", value: "Yes", optionValues: ["Yes"] });
    expect(await entry(SHIFT)).toMatchObject({ status: "fill", value: "Late", optionValues: ["Late"], actionClass: "confirm" });
    expect(create).not.toHaveBeenCalled();

    // It took something else this time: that one is used, for the same plan.
    plans.settle("job-1", { ref: "#s", label: SHIFT, planned: "Late", value: "Early" });
    expect(await entry(SHIFT)).toMatchObject({ value: "Early" });
    // The form doesn't offer it any more: never filled with something that isn't there.
    const changed = { ...page, fields: page.fields.map((f) => (f.ref === "#s" ? { ...f, options: ["Night", "Late"] } : f)) };
    expect(await entry(SHIFT, changed)).toMatchObject({ status: "needs-you", value: null });
    expect(create).toHaveBeenCalledTimes(1);
    // The plan now says something else (an answer of yours): yours comes first.
    plans.settle("job-1", { ref: "#s", label: SHIFT, planned: "another answer", value: "Early" });
    expect(await entry(SHIFT)).toMatchObject({ status: "needs-you", value: null });
  }));
