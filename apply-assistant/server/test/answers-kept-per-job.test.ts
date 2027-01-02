import type Anthropic from "@anthropic-ai/sdk";
import { expect, it, vi } from "vitest";
import { createClaudeAnswerer, type MessagesApi } from "../src/claude/answerer.js";
import type { Question, QuestionContext } from "../src/claude/questions.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { createClaudeAnswersRepo } from "../src/store/claude-answers-repo.js";
import { openStore } from "../src/store/db.js";
import { runAsUser } from "../src/store/owner.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * 151 jobs were opened a second time, and the second visit used more Claude than the first: one new
 * saved answer, about anything, threw away every answer already given.
 */

const resume = resumeFacts(fakeDesignResume);
const first: QuestionContext = {
  job: { title: "Engineer", employer: "Example Co", description: "Builds things" },
  resume,
  bank: new Map([["work.relocation", "Yes"]]),
};
const question: Question = { ref: "#q-17", label: "Have you built services in Python before?", type: "select", options: ["Yes", "No"] };
const essay: Question = { ref: "#q-18", label: "Why do you want to work at Example Co?", type: "textarea", options: [] };

function setup() {
  const db = openStore(":memory:");
  const create = vi.fn<MessagesApi["create"]>(async (body) => {
    const isMap = JSON.stringify(body.messages).includes("<questions>");
    const refs = [...JSON.stringify(body.messages).matchAll(/#q-\d+/g)].map(([ref]) => ref);
    const text = isMap
      ? JSON.stringify({ answers: refs.map((ref) => ({ ref, kind: "answer", bank_key: "", answer: ["Yes"], confidence: 0.9, why: "Resume" })) })
      : "Because the work fits.";
    return { model: "fake", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
  });
  const answerer = (mapModel = "claude-haiku-5-5") =>
    createClaudeAnswerer({ messages: { create }, cache: createClaudeAnswersRepo(db), mapModel, draftModel: "claude-sonnet-5-5" });
  /** Claude calls made for these questions, after a first visit. */
  const callsOnReturn = (questions: Question[], context: QuestionContext, model?: string) =>
    runAsUser("u1", async () => {
      await answerer().answer([question, essay], first);
      create.mockClear();
      const got = await answerer(model).answer(questions, context);
      expect(got.size).toBe(questions.length);
      return create.mock.calls.length;
    });
  return { answerer, callsOnReturn };
}

const withBank = (...more: [string, string][]): QuestionContext => ({ ...first, bank: new Map([...first.bank, ...more]) });

it("a saved answer about something else, another model, or the form's own numbering: nothing is asked again", async () => {
  const both = [question, essay];
  expect(await setup().callsOnReturn(both, withBank(["work.other_offers", "No"]))).toBe(0);
  expect(await setup().callsOnReturn(both, first, "claude-other")).toBe(0);
  expect(await setup().callsOnReturn([{ ...question, ref: "#q-42" }], first)).toBe(0);
});

it("asks again when something the answer rests on changed", async () => {
  // A saved answer it was given with.
  expect(await setup().callsOnReturn([question], { ...first, bank: new Map([["work.relocation", "No"]]) })).toBe(1);
  // A new one about this very question.
  const shifts: Question = { ...question, label: "Would you be willing to work in night shifts?" };
  const s = setup();
  await runAsUser("u1", () => s.answerer().answer([shifts], first));
  expect(await s.callsOnReturn([shifts], withBank(["work.shifts", "No"]))).toBe(1);
  // Your jobs: one has ended since.
  const ended = { ...first, resume: { ...resume, experience: resume.experience.map((e) => ({ ...e, current: !e.current })) } };
  expect(await setup().callsOnReturn([question, essay], ended)).toBe(2);
  // Another job's form, and other choices.
  expect(await setup().callsOnReturn([question], { ...first, job: { ...first.job, employer: "Other Co" } })).toBe(1);
  expect(await setup().callsOnReturn([{ ...question, options: ["Yes", "No", "A little"] }], first)).toBe(1);
});

it("a short label is another question in another place", async () => {
  const degree: Question = { ref: "#q-1", label: "Level", type: "select", options: ["Yes", "No"] };
  const s = setup();
  await runAsUser("u1", () => s.answerer().answer([degree], first));
  expect(await s.callsOnReturn([degree], withBank(["work.other_offers", "No"]))).toBe(0);
  expect(await s.callsOnReturn([{ ...degree, ref: "#q-2" }], first)).toBe(1);
});

it("gives what it knows without a call, for when Claude is off", () =>
  runAsUser("u1", async () => {
    const { answerer } = setup();
    await answerer().answer([question, essay], first);
    const asked: Question = { ...question, ref: "#q-30", label: "Something nobody has asked you so far?" };
    const saved = answerer().saved?.([question, essay, asked], first);
    expect([...(saved?.keys() ?? [])]).toEqual(["#q-17", "#q-18"]);
  }));
