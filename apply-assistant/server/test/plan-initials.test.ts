import { describe, expect, it } from "vitest";
import type { FormField } from "../src/plan/gh-schema.js";
import { buildPlan } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/** "Applicant Initial:" under a statement of agreement: initials from your saved name, never Claude's guess. */

const text = (label: string): FormField =>
  ({ ref: "#q_init", label, type: "text", required: true, section: "main", options: [] }) as unknown as FormField;

const named = new Map([
  ["identity.first_name", "Alex"],
  ["identity.last_name", "Sample"],
]);

const plan = (label: string, bank = named) =>
  buildPlan({
    schema: { hash: "h", location: "Springfield", fields: [text(label)] } as never,
    resume: resumeFacts(fakeDesignResume),
    bank,
  }).entries[0];

describe("initials", () => {
  it.each(["Applicant Initial:", "Applicant's Initials", "Initials *", "Your initials", "Please type your initials"])(
    "%s → your initials from your saved name",
    (label) => {
      expect(plan(label)).toMatchObject({ status: "fill", value: "AS", source: "rule:signature" });
    },
  );

  it("a saved legal name of several words gives its initials when first and last aren't saved", () => {
    expect(plan("Applicant Initial:", new Map([["identity.legal_name", "Alex Jordan Sample"]]))?.value).toBe("AJS");
  });

  it("with no saved name it still waits for you", () => {
    expect(plan("Applicant Initial:", new Map())).toMatchObject({ status: "needs-you", value: null });
  });

  it.each([
    "Middle initial",
    "Describe your involvement from initial discovery to production deployment.",
    "What was your initial salary?",
  ])("not initials: %s", (label) => {
    expect(plan(label)?.source).not.toBe("rule:signature");
  });
});
