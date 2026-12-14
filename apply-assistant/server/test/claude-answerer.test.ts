import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createClaudeAnswerer,
  type MessagesApi,
} from "../src/claude/answerer.js";
import type { Question, QuestionContext } from "../src/claude/questions.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { createClaudeAnswersRepo } from "../src/store/claude-answers-repo.js";
import { openStore } from "../src/store/db.js";
import { runAsUser } from "../src/store/owner.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

const context: QuestionContext = {
  job: { title: "Engineer", employer: "Acme", description: null },
  resume: resumeFacts(fakeDesignResume),
  bank: new Map(),
};
const yesNo: Question = {
  ref: "q1",
  label: "Python?",
  type: "select",
  options: ["Yes", "No"],
};
const why: Question = {
  ref: "q2",
  label: "Why Acme?",
  type: "textarea",
  options: [],
};

const reply = (
  text: string,
  stop: Anthropic.Message["stop_reason"] = "end_turn",
): Anthropic.Message =>
  ({
    model: "fake",
    stop_reason: stop,
    content: [{ type: "text", text }],
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as Anthropic.Message;

const mapReply = (answers: object[]) => reply(JSON.stringify({ answers }));
const answer = (patch: object) => ({
  ref: "q1",
  kind: "answer",
  bank_key: "",
  answer: ["Yes"],
  confidence: 0.9,
  why: "Resume shows Python",
  ...patch,
});

function setup(...replies: Anthropic.Message[]) {
  const create = vi.fn<MessagesApi["create"]>();
  for (const r of replies) create.mockResolvedValueOnce(r);
  const answerer = createClaudeAnswerer({
    messages: { create },
    cache: createClaudeAnswersRepo(openStore(":memory:")),
    mapModel: "claude-haiku-5-5",
    draftModel: "claude-sonnet-5-5",
  });
  return { create, answerer };
}

describe("Claude answerer", () => {
  it("maps all questions in one call, drafts written ones, and caches both", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(
        mapReply([
          answer({}),
          answer({ ref: "q2", kind: "write", answer: [] }),
        ]),
        reply("I like building APIs."),
      );
      const first = await answerer.answer([yesNo, why], context);
      expect(first.get("q1")).toMatchObject({ kind: "answer", value: "Yes" });
      expect(first.get("q2")).toEqual({
        kind: "draft",
        value: "I like building APIs.",
        model: "claude-sonnet-5-5",
      });
      expect(create).toHaveBeenCalledTimes(2);
      const mapCall = create.mock.calls[0]?.[0];
      expect(mapCall).toMatchObject({
        model: "claude-haiku-5-5",
        output_config: { effort: "low", format: { type: "json_schema" } },
      });
      expect(create.mock.calls[1]?.[0]).toMatchObject({
        model: "claude-sonnet-5-5",
      });

      const again = await answerer.answer([yesNo, why], context);
      expect(again).toEqual(first);
      expect(create).toHaveBeenCalledTimes(2);
    }));

  it("asks again when a saved answer can't go into the field: from it, never as it is", () =>
    runAsUser("u1", async () => {
      const bank = new Map([["identity.citizenship", "India"]]);
      const asBank = answer({ kind: "bank", bank_key: "identity.citizenship", answer: [] });
      const ask = async (label: string, options: string[], ...replies: ReturnType<typeof answer>[]) => {
        const { create, answerer } = setup(...replies.map((r) => mapReply([r])));
        const got = await answerer.answer([{ ...yesNo, label, options }], { ...context, bank });
        return [create.mock.calls.length, got.get("q1")];
      };
      const no = answer({ answer: ["No"] });
      expect(await ask("Do you hold a Canadian passport?", ["Yes", "No"], asBank, no)).toEqual([2, expect.objectContaining({ kind: "answer", value: "No" })]);
      expect(await ask("Which region is your passport from?", ["Asia Pacific", "Europe"], asBank, answer({ answer: ["Asia Pacific"] }))).toEqual([2, expect.objectContaining({ value: "Asia Pacific" })]);
      // It fits, or asking again settles nothing: as before.
      expect(await ask("Citizenship", ["India", "Nepal"], asBank)).toEqual([1, expect.objectContaining({ kind: "bank" })]);
      expect(await ask("Are you a citizen of Nepal?", ["Yes", "No"], asBank, answer({ kind: "unknown", answer: [] }))).toEqual([2, expect.objectContaining({ kind: "bank" })]);
    }));

  it("lists what a draft claims that the resume and posting don't back, cached or not", () =>
    runAsUser("u1", async () => {
      const { answerer } = setup(
        mapReply([answer({ ref: "q2", kind: "write", answer: [] })]),
        reply("At Initech I led a team of 40 engineers."),
        reply("At Initech I led a team of 40 engineers."),
      );
      const first = await answerer.answer([why], context);
      expect(first.get("q2")).toMatchObject({
        kind: "draft",
        unverified: ["Initech", "40"],
      });
      const again = await answerer.answer([why], context);
      expect(again.get("q2")).toEqual(first.get("q2"));
    }));

  it("writes a draft again without the claims nothing backs", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(
        mapReply([answer({ ref: "q2", kind: "write", answer: [] })]),
        reply("At Initech I led a team of 40 engineers."),
        reply("I like building APIs."),
      );
      const answers = await answerer.answer([why], context);
      expect(answers.get("q2")).toEqual({ kind: "draft", value: "I like building APIs.", model: "claude-sonnet-5-5" });
      expect(JSON.stringify(create.mock.calls[2]?.[0].messages)).toContain("backs these in it: Initech, 40");
    }));

  it("drafts from your work notes, which also back its claims; the quick questions never see them", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(
        mapReply([answer({ ref: "q2", kind: "write", answer: [] })]),
        reply("At Initech I moved 40 services to Kubernetes."),
      );
      const bank = new Map([["profile.work_notes", "# Initech\n## Moving to Kubernetes\nI moved 40 services."]]);
      const answers = await answerer.answer([why], { ...context, bank });
      expect(answers.get("q2")).not.toHaveProperty("unverified");
      expect(JSON.stringify(create.mock.calls[0]?.[0])).not.toContain("40 services");
      expect(JSON.stringify(create.mock.calls[1]?.[0].messages)).toContain("I moved 40 services.");
    }));

  it("reuses a written answer for the same question on another page, and needs no call to see it's one", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(reply("I like building APIs."));
      const asked = { ...why, ref: "question_7", label: "Describe a complex system you designed." };
      await answerer.answer([asked], context);
      const onPage = { ...asked, ref: "#question_7", label: "Describe a complex  system you designed. *", maxChars: 900 };
      expect(answerer.hasAnswers?.([onPage], context)).toBe(true);
      expect((await answerer.answer([onPage], context)).get("#question_7")).toMatchObject({ value: "I like building APIs." });
      expect(create).toHaveBeenCalledTimes(1);
    }));

  it("never lets the posting vouch for a draft's claims", () =>
    runAsUser("u1", async () => {
      const { answerer } = setup(
        mapReply([answer({ ref: "q2", kind: "write", answer: [] })]),
        reply("I have run Kubernetes in production at Acme."),
      );
      const answers = await answerer.answer([why], {
        ...context,
        job: {
          ...context.job,
          description: "You will run Kubernetes in production.",
        },
      });
      expect(answers.get("q2")).toMatchObject({ unverified: ["Kubernetes"] });
    }));

  it("only asks about questions that aren't cached", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(
        mapReply([answer({})]),
        mapReply([answer({ ref: "q3", answer: ["No"] })]),
      );
      await answerer.answer([yesNo], context);
      const q3 = { ...yesNo, ref: "q3", label: "Go?" };
      const both = await answerer.answer([yesNo, q3], context);
      expect(both.get("q3")).toMatchObject({ value: "No" });
      expect(create.mock.calls[1]?.[0].messages[0]?.content).not.toContain(
        'ref="q1"',
      );
    }));

  it("turns a refusal into 'unknown' without caching it", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup(
        reply("", "refusal"),
        mapReply([answer({})]),
      );
      expect((await answerer.answer([yesNo], context)).get("q1")).toMatchObject(
        {
          kind: "unknown",
          why: "Claude declined to answer",
        },
      );
      expect((await answerer.answer([yesNo], context)).get("q1")).toMatchObject(
        {
          kind: "answer",
        },
      );
      expect(create).toHaveBeenCalledTimes(2);
    }));

  it("fails loudly on a cut-off or malformed reply (the plan then asks you)", () =>
    runAsUser("u1", async () => {
      await expect(
        setup(reply("{", "max_tokens")).answerer.answer([yesNo], context),
      ).rejects.toThrow("cut off");
      await expect(
        setup(reply("nope")).answerer.answer([yesNo], context),
      ).rejects.toThrow();
    }));

  it("makes no call when there are no questions", () =>
    runAsUser("u1", async () => {
      const { create, answerer } = setup();
      expect((await answerer.answer([], context)).size).toBe(0);
      expect(create).not.toHaveBeenCalled();
    }));
});
