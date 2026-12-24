import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createClaudeAnswerer,
  type MessagesApi,
} from "../src/claude/answerer.js";
import type { QuestionContext } from "../src/claude/questions.js";
import { cantTake } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { createClaudeAnswersRepo } from "../src/store/claude-answers-repo.js";
import { openStore } from "../src/store/db.js";
import { runAsUser } from "../src/store/owner.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * A Yes/No field whose title isn't worded as a question (an Ashby "Boolean" titled like a
 * text field) was given a saved amount: it matched neither choice and the run was held,
 * without the second ask that works the Yes or No out from the saved answers.
 */

const reply = (answers: object[]): Anthropic.Message =>
  ({
    model: "fake",
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ answers }) }],
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as Anthropic.Message;

const item = (patch: object) => ({
  ref: "q1",
  kind: "answer",
  bank_key: "",
  answer: ["Yes"],
  confidence: 0.9,
  why: "From the saved answers",
  ...patch,
});

describe("a Yes/No field that a saved answer can't fill, whatever its wording", () => {
  it("counts an amount for a Yes/No field as one it can't take, not a yes or a listed choice", () => {
    expect(cantTake("Expected Salary", ["Yes", "No"], "comp.expected", "1500000")).toBe(true);
    expect(cantTake("Notice period", ["Yes", "No"], "comp.expected", "90")).toBe(true);
    // As before: a yes or a no fits, and a list that isn't only Yes and No keeps its own rules.
    expect(cantTake("Relocation", ["Yes", "No"], "work.relocation", "Yes")).toBe(false);
    expect(cantTake("Expected Salary", ["Under 10 LPA", "10-20 LPA", "Over 20 LPA"], "comp.expected", "1500000")).toBe(false);
    expect(cantTake("Expected Salary", [], "comp.expected", "1500000")).toBe(false);
  });

  it("asks again for the Yes or No from the saved answers, and keeps the saved answer when that settles nothing", () =>
    runAsUser("u1", async () => {
      const context: QuestionContext = {
        job: { title: "Engineer", employer: "Example Co", description: null },
        resume: resumeFacts(fakeDesignResume),
        bank: new Map([["comp.expected", "1500000"]]),
      };
      const question = { ref: "q1", label: "Expected Salary", type: "select" as const, options: ["Yes", "No"] };
      const asBank = item({ kind: "bank", bank_key: "comp.expected", answer: [] });
      const ask = async (...replies: object[]) => {
        const create = vi.fn<MessagesApi["create"]>();
        for (const r of replies) create.mockResolvedValueOnce(reply([r]));
        const answerer = createClaudeAnswerer({
          messages: { create },
          cache: createClaudeAnswersRepo(openStore(":memory:")),
          mapModel: "claude-haiku-5-5",
          draftModel: "claude-sonnet-5-5",
        });
        const got = await answerer.answer([question], context);
        return [create.mock.calls.length, got.get("q1")];
      };
      expect(await ask(asBank, item({}))).toEqual([2, expect.objectContaining({ kind: "answer", value: "Yes" })]);
      expect(await ask(asBank, item({ kind: "unknown", answer: [] }))).toEqual([2, expect.objectContaining({ kind: "bank" })]);
    }));
});
