import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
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
import { openStore } from "../src/store/db.js";
import { createFillPlansRepo } from "../src/store/fill-plans-repo.js";
import { createFormSchemasRepo } from "../src/store/form-schemas-repo.js";
import { runAsUser } from "../src/store/owner.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";
import { promptText } from "./prompt-text.js";

/**
 * A required "preferred work location" list on a company's own page, where none of your saved
 * cities is listed (a remote role's list of the employer's hubs). Claude's question mapping said
 * "unknown", the field went to Claude's takeover with no value, which scrolled the list for a
 * city that isn't there until its turns ran out, and the application was held.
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

const HUBS = ["Exampleton, Northland", "Sampleburg, Southland", "Testville, Eastland"];
const page: WorkdayPage = {
  system: "generic",
  step: "/o/mobile-engineer/c/new · Mobile Engineer",
  fields: [
    {
      ref: 'input[name="candidate.locations.value"]',
      key: "candidate.locations.value",
      label: "What is your preferred work location? *",
      kind: "checkbox",
      required: true,
      options: HUBS,
    },
    {
      ref: "#rights",
      key: "rights",
      label: "In which of these countries are you legally permitted to work?",
      kind: "checkbox",
      required: true,
      options: ["Northland", "Southland", "Eastland"],
    },
  ],
};

/** Plans the page as the plan route does, with Claude's replies faked. */
function planWith(pick: () => string) {
  const create = vi.fn<MessagesApi["create"]>(async (body) => {
    const prompt = promptText(body.messages[0]?.content);
    const text = prompt.includes("the form doesn't list it")
      ? JSON.stringify({ answer: [pick()], why: "Nearest listed" })
      : JSON.stringify({
          answers: page.fields.map((f) => ({
            ref: f.ref,
            kind: "unknown",
            bank_key: "",
            answer: [],
            confidence: 0,
            why: "None of the saved cities is listed",
          })),
        });
    return {
      model: "claude-haiku-5-5",
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
      usage: { input_tokens: 500, output_tokens: 20 },
    } as unknown as Anthropic.Message;
  });
  const db = openStore(":memory:");
  const answers = createAnswerBankRepo(db);
  const plans = createPlans({
    jobOps,
    targets: createApplyTargetsRepo(db),
    schemas: createFormSchemasRepo(db),
    plans: createFillPlansRepo(db),
    answers,
    answerer: createClaudeAnswerer({
      messages: { create },
      mapModel: "claude-haiku-5-5",
      draftModel: "claude-sonnet-5-5",
      cache: createClaudeAnswersRepo(db),
    }),
    choicePicks: createChoicePicksRepo(db),
  });
  const planned = runAsUser("u1", () => {
    for (const [key, value] of [
      ["work.preferred_cities", "Example City, Other Example City"],
      ["location.current_city", "Example City"],
      ["location.current_country", "India"],
    ] as const)
      answers.upsert({ key, value, isProtected: false, updatedBy: "test" });
    return plans.planPage("good", "job-1", page);
  });
  return { planned, create };
}

const asks = (create: ReturnType<typeof vi.fn<MessagesApi["create"]>>) =>
  create.mock.calls
    .map((c) => promptText(c[0].messages[0]?.content))
    .filter((p) => p.includes("the form doesn't list it"));

describe("a preferred work location list without any of your cities", () => {
  it("Claude's unknown gets the closest listed place, to confirm; work rights still wait for you", async () => {
    const { planned, create } = planWith(() => "Sampleburg, Southland");
    const [location, rights] = (await planned).entries;
    expect(location).toMatchObject({
      status: "fill",
      value: ["Sampleburg, Southland"],
      optionValues: ["Sampleburg, Southland"],
      actionClass: "confirm",
    });
    expect(location?.check).toContain("Sampleburg, Southland");
    // Asked with your saved cities, once, and only for the preference.
    const asked = asks(create);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Example City, Other Example City");
    expect(asked[0]).toContain("preferred work location");
    expect(rights).toMatchObject({ status: "needs-you", value: null });
  });

  it("a pick that isn't one of the listed places changes nothing", async () => {
    const { planned } = planWith(() => "Example City");
    expect((await planned).entries[0]).toMatchObject({ status: "needs-you", value: null });
  });
});
