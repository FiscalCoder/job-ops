import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { MessagesApi } from "../src/claude/answerer.js";
import { createPageMapper, mergePageMap, type PageMap } from "../src/claude/page-map.js";
import { isAnswerable } from "../src/claude/questions.js";
import { parseGenericPage } from "../src/plan/generic-schema.js";
import { buildPlan } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import type { WorkdayPage } from "../src/plan/workday-schema.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

// A Yes/No group only Claude's closer read found was added optional with no choices: skipped,
// never asked, and Submit was refused ("Choose Yes or No."). Claude now says required and choices.

const page: WorkdayPage = {
  system: "generic",
  step: "/apply · Engineer",
  fields: [{ ref: "#name", key: "fullName", label: "Full name", kind: "text", required: true, options: [] }],
};
const REF = "[role=radiogroup][aria-labelledby=q-tool]";
const found = (more: object): PageMap => ({
  fields: [],
  add: [],
  missed: [{ selector: REF, label: "Have you shipped a product built with Example Toolkit?", kind: "radio", meaning: "question", input: "plain", ...more }],
});
const told = found({ required: true, options: ["Yes", " No ", ""] });
const resume = resumeFacts(fakeDesignResume);
const fieldOf = (map: PageMap) =>
  parseGenericPage(mergePageMap(page, map), "Engineer", resume).fields.find((f) => f.ref === REF);
const planOf = (map: PageMap, claude?: "Yes") =>
  buildPlan({
    schema: parseGenericPage(mergePageMap(page, map), "Engineer", resume),
    resume,
    bank: new Map(),
    ...(claude
      ? { claude: new Map([[REF, { kind: "answer" as const, value: claude, confidence: 0.9, why: "resume", model: "claude-sonnet-5-5" }]]) }
      : {}),
  }).entries.find((e) => e.ref === REF);

describe("a field Claude found that the form requires", () => {
  it("is added required with its choices, goes to Claude and is filled with one of them", () => {
    expect(mergePageMap(page, told).fields.find((f) => f.ref === REF)).toMatchObject({ kind: "radio", required: true, options: ["Yes", "No"] });
    const field = fieldOf(told);
    expect(field && isAnswerable(field)).toBe(true);
    expect(planOf(told, "Yes")).toMatchObject({ status: "fill", value: "Yes", optionValues: ["Yes"] });
    // Unanswered, it holds for you instead of going out blank.
    expect(planOf(told)?.status).toBe("needs-you");
  });

  it("one it says is optional, or from a map kept from before (no word on it), stays optional and skipped as before", () => {
    for (const map of [found({ required: false, options: ["Yes", "No"] }), found({})]) {
      const field = fieldOf(map);
      expect(field && isAnswerable(field)).toBe(false);
      expect(planOf(map)?.status).toBe("skip");
    }
  });

  it("a closer read kept from before it said so is asked again; one that says is reused", async () => {
    const reply = (map: PageMap) =>
      ({ model: "s", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ ...map, reveal: [] }) }], usage: { input_tokens: 9, output_tokens: 4 } }) as unknown as Anthropic.Message;
    const create = vi.fn<MessagesApi["create"]>(async () => reply(told));
    create.mockResolvedValueOnce(reply(found({})));
    const kept = new Map<string, unknown>();
    const store = { get: (k: string) => kept.get(k), set: (k: string, m: PageMap) => void kept.set(k, m) };
    const read = (reuse: boolean) =>
      createPageMapper({ messages: { create }, model: "h", deepModel: "s", store }).map("u1", "", page, undefined, { snapshot: "<form></form>", reuse });
    await read(false);
    expect((await read(true))?.missed?.[0]?.required).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    await read(true);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
