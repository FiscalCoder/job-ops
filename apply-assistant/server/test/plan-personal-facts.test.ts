import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyField } from "../src/plan/classify.js";
import type { FormField } from "../src/plan/gh-schema.js";
import { buildPlan } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/** Citizenship, offices held, people you know there, and a start date that has passed. */

const YES_NO = [
  { label: "Yes", value: "1" },
  { label: "No", value: "0" },
];
const field = (label: string, yesNo = true): FormField =>
  ({
    ref: "q1",
    label,
    type: yesNo ? "select" : "text",
    required: true,
    section: "main",
    options: yesNo ? YES_NO : [],
  }) as unknown as FormField;

const bank = new Map([
  ["location.current_country", "India"],
  ["work.authorized_countries", "India"],
  ["work.earliest_start_date", "2026-11-20"],
  ["identity.citizenship", "India"],
  ["history.public_office", "No"],
  ["history.relatives_at_company", "No"],
]);

const answerTo = (label: string, yesNo = true, jobLocation = "Berlin, Germany") =>
  buildPlan({
    schema: { hash: "h", location: jobLocation, fields: [field(label, yesNo)] } as never,
    resume: resumeFacts(fakeDesignResume),
    bank,
    jobLocation,
  }).entries[0];

describe("personal facts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T08:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["Are you legally eligible to work in the country where you’re planning to work from?", "Yes"],
    ["Non-US Applicants: Are you legally authorized to work in your country of residence?", "Yes"],
    ["Will you now or in the future require sponsorship for a visa to remain in your current location?", "No"],
    // Asking about the job's own country stays true to it.
    ["Are you legally authorized to work in Germany?", "No"],
    ["Will you require visa sponsorship?", "Yes"],
  ])("%s → %s", (label, value) => {
    expect(answerTo(label)?.value).toBe(value);
  });

  it.each([
    ["Are you a politically exposed person?", "history.public_office"],
    ["Have you ever held a political office or been a government official?", "history.public_office"],
    ["Do you know anyone who works at Acme?", "history.relatives_at_company"],
    ["Do you have any family members / relatives or personal relationships at Okta?", "history.relatives_at_company"],
    ["Do you hold any other offers?", "work.other_offers"],
    ["Do you currently have any competing job offers?", "work.other_offers"],
  ])("%s is answered from %s", (label, key) => {
    expect(classifyField(field(label)).rule).toEqual({ kind: "bank", key });
  });

  it("an offer you might get isn't one you hold", () => {
    const rule = classifyField(
      field("I understand that if I receive an offer of employment, a background check will be performed."),
    ).rule;
    expect(rule).not.toEqual({ kind: "bank", key: "work.other_offers" });
  });

  it("gives citizenship when asked for it, but never a yes to another country's", () => {
    expect(answerTo("Country of citizenship", false)?.value).toBe("India");
    expect(answerTo("Nationality", false)?.value).toBe("India");
    expect(classifyField(field("Are you a U.S. citizen?")).rule.kind).toBe("question");
  });

  it("moves a start date that has passed to today", () => {
    expect(answerTo("Earliest start date", false)?.value).toBe("2026-12-13");
  });
});
