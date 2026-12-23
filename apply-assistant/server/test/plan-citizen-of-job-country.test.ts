import { describe, expect, it } from "vitest";
import { classifyField } from "../src/plan/classify.js";
import type { FormField } from "../src/plan/gh-schema.js";
import { buildPlan, citizenOf } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * "Are you a citizen of the country you are applying to?" names no country: the job's own
 * country is the one asked about, as for "authorized to work in the country you're applying to".
 * Sent to Claude instead, it came back as your citizenship ("India"), not a yes or a no, and an
 * unattended run was held on it.
 */

const yesNo = (label: string): FormField =>
  ({
    ref: "primaryQuestionnaire--q1",
    label,
    type: "select",
    required: true,
    section: "Application Questions",
    options: [
      { label: "Yes", value: "1" },
      { label: "No", value: "0" },
    ],
  }) as unknown as FormField;

const bank = new Map([
  ["location.current_country", "India"],
  ["work.authorized_countries", "India"],
  ["identity.citizenship", "India"],
]);

const plan = (label: string, location: string, saved: ReadonlyMap<string, string> = bank) =>
  buildPlan({
    schema: { hash: "h", location, fields: [yesNo(label)] } as never,
    resume: resumeFacts(fakeDesignResume),
    bank: saved,
    jobLocation: location,
  }).entries[0];

const JOB_COUNTRY = [
  "Are you a Citizen of the country you are applying to?",
  "Are you a citizen of the country you're applying for?",
  "Are you a citizen of the country in which this job is based?",
];

describe("citizen of the job's country", () => {
  it.each(JOB_COUNTRY)("%s is settled by your citizenship and the job's country", (label) => {
    expect(classifyField(yesNo(label)).rule).toEqual({ kind: "citizen-of" });
    expect(plan(label, "Chennai, Tamil Nadu, India")).toMatchObject({
      status: "fill",
      value: "Yes",
      source: "bank:identity.citizenship",
    });
    expect(plan(label, "Berlin, Germany")).toMatchObject({ status: "fill", value: "No" });
    expect(citizenOf(label, bank, "India")).toBe("Yes");
  });

  it("stays open when the job's country isn't known, or you may work there anyway", () => {
    const label = JOB_COUNTRY[0] as string;
    expect(citizenOf(label, bank)).toBeNull();
    expect(citizenOf(label, bank, null)).toBeNull();
    expect(citizenOf(label, new Map([...bank, ["work.authorized_countries", "India, Germany"]]), "Germany")).toBeNull();
    expect(citizenOf(label, new Map([...bank, ["identity.citizenship", ""]]), "India")).toBeNull();
  });

  it("the job's country never stands in for a question that names none of the job", () => {
    for (const label of ["Are you a permanent resident?", "Are you an EU citizen?", "Are you a citizen of the country where you live?"])
      expect(citizenOf(label, bank, "India"), label).toBeNull();
    // A country the question names still comes first.
    expect(citizenOf("Are you a U.S. citizen?", bank, "India")).toBe("No");
  });
});
