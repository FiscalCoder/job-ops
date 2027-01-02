import { describe, expect, it } from "vitest";
import { classifyField, type FieldRule } from "../src/plan/classify.js";
import { parseGreenhouseSchema } from "../src/plan/gh-schema.js";
import celonis from "./fixtures/gh-celonis.json" with { type: "json" };
import datadog from "./fixtures/gh-datadog.json" with { type: "json" };
import newrelic from "./fixtures/gh-newrelic.json" with { type: "json" };

const rulesFor = (payload: unknown) =>
  Object.fromEntries(
    parseGreenhouseSchema(payload).fields.map((f) => [
      f.ref,
      classifyField(f).rule,
    ]),
  );

const bank = (key: string): FieldRule => ({ kind: "bank", key });

describe("classifyField on real Greenhouse forms", () => {
  it("New Relic: identity, location, history, work authorisation, consent, education, EEO", () => {
    const rules = rulesFor(newrelic);
    expect(rules).toMatchObject({
      first_name: bank("identity.first_name"),
      last_name: bank("identity.last_name"),
      preferred_name: {
        kind: "bank",
        key: "identity.preferred_name",
        fallbackKey: "identity.first_name",
      },
      email: { kind: "profile", fact: "email" },
      phone: { kind: "profile", fact: "phone" },
      resume: { kind: "resume-file" },
      cover_letter: { kind: "cover-letter" },
      question_18984069008: bank("location.current_country"),
      question_18984070008: bank("location.state"),
      question_18984071008: { kind: "profile", fact: "linkedin" },
      question_18984072008: bank("history.worked_at_company"),
      question_18984073008: bank("history.worked_at_company"),
      question_18984074008: { kind: "work-auth", ask: "authorized" },
      question_18984075008: { kind: "work-auth", ask: "sponsorship" },
      question_18984076008: { kind: "consent" },
      question_18992930008: { kind: "question" },
      question_18992931008: { kind: "question" },
      location: bank("location.current_city"),
      latitude: { kind: "hidden" },
      longitude: { kind: "hidden" },
      "school--0": { kind: "education", part: "school" },
      "degree--0": { kind: "education", part: "degree" },
      "discipline--0": { kind: "education", part: "discipline" },
      veteran_status: { kind: "eeo", key: "eeo.veteran" },
    });
  });

  it("Datadog: links, consent pair, multi-selects, how-did-you-hear, EEO", () => {
    expect(rulesFor(datadog)).toMatchObject({
      question_69650952: { kind: "profile", fact: "linkedin" },
      question_69650953: { kind: "profile", fact: "website" },
      question_69650954: { kind: "consent" },
      question_69650955: { kind: "consent" },
      question_69650956: { kind: "work-auth", ask: "authorized" },
      question_69650957: bank("work.preferred_cities"),
      question_69650958: bank("profile.languages"),
      question_69650959: bank("misc.heard_about"),
      race: { kind: "eeo", key: "eeo.race" },
      gender: { kind: "eeo", key: "eeo.gender" },
    });
  });

  it("Celonis: most recent employer/title, salary, start date, consents", () => {
    expect(rulesFor(celonis)).toMatchObject({
      question_31995632003: { kind: "profile", fact: "recent_employer" },
      question_31995633003: { kind: "profile", fact: "recent_title" },
      question_31995635003: { kind: "work-auth", ask: "authorized" },
      question_31995636003: { kind: "work-auth", ask: "sponsorship" },
      question_31995637003: bank("comp.expected"),
      question_31995638003: bank("work.earliest_start_date"),
      question_31995639003: bank("misc.heard_about"),
      question_31995640003: { kind: "consent" },
      question_31995641003: { kind: "consent" },
      demographic_4023664003: { kind: "question" },
    });
  });

  it.each([
    ["What is your notice period?", bank("work.notice_period")],
    // Guidehouse's Workday questions (2026-10-21).
    [
      "How much notice do you need to give your current employer?",
      bank("work.notice_period"),
    ],
    [
      "What are your total years of relevant experience?",
      bank("profile.years_experience"),
    ],
    ["Are you available to work in shifts?", { kind: "question" }],
    ["Current CTC (INR)", bank("comp.current")],
    ["Expected CTC", bank("comp.expected")],
    ["Are you willing to relocate?", bank("work.relocation")],
    ["Which city do you currently live in?", bank("location.current_city")],
    ["Where are you based?", bank("location.current_city")],
    [
      "How many years of professional experience do you have?",
      bank("profile.years_experience"),
    ],
    [
      "How many years of experience do you have with Kafka?",
      { kind: "question" },
    ],
    ["Date of birth", bank("identity.date_of_birth")],
    ["GitHub profile", { kind: "profile", fact: "github" }],
    ["Portfolio", { kind: "profile", fact: "website" }],
    ["What are your pronouns?", { kind: "eeo", key: "eeo.pronouns" }],
    ["Sexual orientation", { kind: "eeo", key: "eeo.other" }],
    [
      "Do you have the right to work in the UK?",
      { kind: "work-auth", ask: "authorized" },
    ],
    ["Why do you want to work here?", { kind: "question" }],
  ] as const)("label %s", (label, rule) => {
    const field = {
      ref: "question_1",
      label,
      type: "text" as const,
      required: true,
      options: [],
      section: "main" as const,
    };
    expect(classifyField(field).rule).toEqual(rule);
  });

  it("assigns the action class: protected for sensitive answers, confirm for consent/EEO/questions", () => {
    const field = (label: string) => ({
      ref: "question_1",
      label,
      type: "select" as const,
      required: true,
      options: [],
      section: "main" as const,
    });
    expect(classifyField(field("Expected CTC")).actionClass).toBe("protected");
    expect(
      classifyField(field("Do you require visa sponsorship?")).actionClass,
    ).toBe("protected");
    expect(
      classifyField(field("I agree to the privacy policy")).actionClass,
    ).toBe("confirm");
    expect(classifyField(field("Gender")).actionClass).toBe("confirm");
    expect(classifyField(field("Why us?")).actionClass).toBe("confirm");
    expect(classifyField(field("Where are you based?")).actionClass).toBe(
      "auto",
    );
  });
});

it("a list of your resumes beside the upload is the page's to fill", () => {
  const field = (label: string, type: "text" | "file") => ({ ref: "input-3", label, type, required: true, options: [] }) as unknown as Parameters<typeof classifyField>[0];
  expect(classifyField(field("Upload your resume (remove anything that identifies your age, date of birth, or graduation):", "text")).rule.kind).toBe("hidden");
  expect(classifyField(field("Date of birth", "text")).rule).toEqual({ kind: "bank", key: "identity.date_of_birth" });
});

describe("age questions", () => {
  it("'Are you at least 18?' is always Yes", () => {
    for (const label of [
      "Are you at least 18 years of age?",
      "Are you over the age of 18 ?",
      "Are you 18 years of age or older?",
    ])
      expect(
        classifyField({
          ref: "q",
          label,
          type: "select",
          required: true,
          options: [
            { label: "Yes", value: "1" },
            { label: "No", value: "0" },
          ],
          section: "main",
          description: null,
        } as never).rule,
        label,
      ).toEqual({ kind: "fixed", value: "Yes" });
  });
});

describe("address, postal code, covenants", () => {
  const ruleOf = (label: string, options: string[] = []) =>
    classifyField({
      ref: "q",
      label,
      type: options.length ? "select" : "text",
      required: true,
      options: options.map((o) => ({ label: o, value: o })),
      section: "main",
      description: null,
    } as never).rule;

  it("go to their answer bank questions", () => {
    expect(ruleOf("Address Line 1")).toEqual(bank("location.address_line1"));
    expect(ruleOf("Street Address")).toEqual(bank("location.address_line1"));
    expect(ruleOf("Address Line 2")).not.toEqual(
      bank("location.address_line1"),
    );
    expect(ruleOf("Email Address")).not.toEqual(bank("location.address_line1"));
    expect(ruleOf("Postal Code")).toEqual(bank("location.postal_code"));
    expect(ruleOf("PIN code")).toEqual(bank("location.postal_code"));
    expect(
      ruleOf(
        "Are you subject to any employment agreements and/or post-employment restrictions with your current employer or a past employer?",
        ["Yes", "No"],
      ),
    ).toEqual(bank("history.restrictive_covenants"));
    expect(
      ruleOf(
        "Are you bound by any restrictive covenants (non-compete, non-solicitation)?",
        ["Yes", "No"],
      ),
    ).toEqual(bank("history.restrictive_covenants"));
  });

  it("Lowe's: relatives, shifts, its auditor and AI screening, as you answered before", () => {
    const yn = ["Yes", "No"];
    expect(ruleOf("Do you have a spouse/ relative working with us?", yn)).toEqual(
      bank("history.relatives_at_company"),
    );
    const sponsorship = { kind: "work-auth", ask: "sponsorship" };
    expect(ruleOf("Will you now or in the future require Emerson to help you obtain an employment visa?", yn)).toEqual(sponsorship);
    expect(ruleOf("Can you work here without needing us to help you obtain a work permit?", yn)).not.toEqual(sponsorship);
    expect(ruleOf("Do you require any reasonable adjustments to perform your job functions, as associated with the role?", yn)).toEqual(bank("work.adjustments"));
    expect(ruleOf("Please indicate if you require an adjustment (accommodation) at any time during the recruitment process.", yn)).toEqual(bank("work.adjustments"));
    expect(ruleOf("Can you perform the work we require, with or without reasonable accommodation?", yn)).not.toEqual(bank("work.adjustments"));
    expect(ruleOf("Employees work in the office unless they have a reasonable accommodation. Are you willing to work hybrid?", yn)).not.toEqual(bank("work.adjustments"));
    expect(ruleOf("Are you willing to work in shifts?", yn)).toEqual(bank("work.shifts"));
    // Day / Night choices aren't a Yes/No.
    expect(ruleOf("Are you willing to work in shifts?", ["Day Shift", "Night Shift"])).not.toEqual(
      bank("work.shifts"),
    );
    expect(
      ruleOf(
        "Are you currently, or have you been in the most recently completed fiscal year for which a periodic annual report was filed with the SEC, been employed by Deloitte, and worked on the Lowe’s account? Or have been employed by Deloitte at any office within the past three years?",
        yn,
      ),
    ).toEqual(bank("history.worked_at_company"));
    expect(
      ruleOf(
        "Lowe's India Services Private Limited uses tools powered by machine learning (also referred to as Artificial Intelligence or “AI”) to analyze information you provide in your application and resume. Your participation is entirely optional. By selecting yes, you consent to the use of your data in this way.",
        yn,
      ),
    ).toEqual({ kind: "consent" });
    // Not these.
    for (const label of [
      "Will your spouse or family member need work authorization?",
      "Do you have a spouse who works in a government role?",
      "Have you worked rotating shifts before?",
      "Do you have any restrictions on the shifts you can work?",
      "I understand this role involves machine learning",
      "I confirm I will not use artificial intelligence tools in the assessment",
    ])
      expect(ruleOf(label, yn)).not.toMatchObject({ key: expect.stringMatching(/relatives|shifts/) });
    expect(ruleOf("I understand this role involves machine learning", yn)).not.toEqual({ kind: "consent" });
    expect(ruleOf("Have you been employed by a government entity?", yn)).not.toEqual(
      bank("history.worked_at_company"),
    );
  });

  it("Address Line 2/3 never take Line 1, even when Claude's map calls them street_address (Oracle)", () => {
    const mapped = (label: string) =>
      classifyField({
        ref: "#addressLine2-27",
        canonical: "street_address",
        label,
        type: "text",
        required: false,
        options: [],
        section: "main",
        description: null,
      } as never).rule;
    expect(mapped("Address Line 1")).toEqual(bank("location.address_line1"));
    expect(mapped("Address Line 2")).toEqual(bank("location.address_line2"));
    expect(mapped("Address Line 3")).toEqual(bank("location.address_line3"));
    expect(mapped("Address 2")).toEqual(bank("location.address_line2"));
    expect(ruleOf("Address Line 2")).toEqual(bank("location.address_line2"));
  });
});

describe("opt-ins and ID numbers", () => {
  const choice = (label: string, required = false) =>
    ({
      ref: "q",
      label,
      type: "select",
      required,
      options: [{ label: "I agree", value: "1" }],
      section: "main",
      description: null,
    }) as never;
  const text = (label: string) =>
    ({
      ref: "q",
      label,
      type: "text",
      required: true,
      options: [],
      section: "main",
      description: null,
    }) as never;

  it("never treats talent-pool, marketing or SMS opt-ins as consent", () => {
    for (const label of [
      "I agree to the processing of my personal data for future opportunities",
      "I consent to joining the talent community per the privacy notice",
      "I agree to receive marketing emails per the privacy policy",
      "I consent to SMS messages about my application per the terms",
    ])
      expect(classifyField(choice(label)).rule.kind, label).toBe("yours");
  });

  it("still treats plain privacy and accuracy consent as consent", () => {
    for (const label of [
      "I agree to the privacy policy",
      "I certify that the information provided is true and accurate",
    ])
      expect(classifyField(choice(label)).rule, label).toEqual({
        kind: "consent",
      });
  });

  it("ID numbers are yours to type, never a question for Claude", () => {
    for (const label of [
      "Social Security Number",
      "SSN (last 4 digits)",
      "Aadhaar number",
      "PAN card number",
      "Passport number",
      "National ID",
      "Tax ID",
    ])
      expect(classifyField(text(label)).rule.kind, label).toBe("yours");
    expect(
      classifyField(text("Are you willing to work pan India?")).rule.kind,
    ).not.toBe("yours");
  });
});
