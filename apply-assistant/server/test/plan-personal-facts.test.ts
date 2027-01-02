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
    expect(answerTo("Are you a U.S. citizen?")?.value ?? "No").toBe("No");
  });

  it("moves a start date that has passed to today", () => {
    expect(answerTo("Earliest start date", false)?.value).toBe("2026-12-13");
  });
});

describe("where, how and on what terms you'll work", () => {
  const yours = new Map([
    ...bank,
    ["identity.first_name", "Priya"],
    ["identity.last_name", "S"],
    ["identity.legal_name", "Priya"],
    ["work.onsite", "Yes"],
    ["work.background_check", "Yes"],
  ]);
  const plan = (f: FormField, saved: ReadonlyMap<string, string> = yours) =>
    buildPlan({
      schema: { hash: "h", location: "Bengaluru, India", fields: [f] } as never,
      resume: resumeFacts(fakeDesignResume),
      bank: saved,
    }).entries[0];

  it.each([
    "The working model is 5 days in the office. Are you comfortable with that?",
    "Are you willing to work from the office 5 days a week?",
    "Open to hybrid mode of work? (2 days office, 3 days WFH)",
    "Are you willing and able to work from our central Hyderabad office location?",
  ])("office: %s", (label) => {
    expect(plan(field(label))).toMatchObject({ status: "fill", value: "Yes", bankKey: "work.onsite" });
  });

  it.each([
    "Are you comfortable attending an in-person interview at our Bangalore office on December 04?",
    "This is a hybrid role (2 days at office). Are you currently based in Bangalore and able to commute?",
    "Are you legally authorized and willing to work from our London office?",
    "Are you willing to work only remotely?",
  ])("not the office answer: %s", (label) => {
    expect(plan(field(label))?.bankKey).not.toBe("work.onsite");
  });

  it("agrees to a background check only when you said so", () => {
    const f = field("I understand that if I receive an offer, a background check will be performed on my behalf.");
    expect(plan(f)).toMatchObject({ status: "fill", value: "Yes" });
    expect(plan(f, bank)?.status).toBe("needs-you");
    for (const label of [
      "Do you understand a background check may reveal a criminal conviction, and do you have one?",
      "Please confirm whether anything would show up in a background check.",
    ])
      expect(plan(field(label))?.status).toBe("needs-you");
  });

  it("agrees to a background check described first and acknowledged last, only when you said so", () => {
    const acknowledged = [
      "If you are offered the role, we or our partners will carry out background checks before you join. We ask you to tell us early about any information that could lead to a negative result. Please acknowledge.",
      "Our screening partner runs a background verification for every successful candidate. Do you acknowledge?",
    ];
    for (const label of acknowledged) {
      expect(plan(field(label))).toMatchObject({ status: "fill", value: "Yes" });
      expect(plan({ ...field(label), options: [{ label: "I acknowledge", value: "1" }] } as FormField)).toMatchObject({ status: "fill", value: "I acknowledge" });
      expect(plan(field(label), bank)?.status).toBe("needs-you");
    }
    for (const label of [
      "A background check will be run before any offer. Please list any criminal convictions. Please acknowledge.",
      "Is there anything that would show up on a background check? Please acknowledge.",
      "We keep background check results for future openings. Please acknowledge.",
      "We run background checks on new hires. Have you ever been dismissed from a job?",
    ])
      expect(plan(field(label))?.status).toBe("needs-you");
  });

  it("citizenship of any country is settled by yours and where you may work; else it's asked", () => {
    const us = "1. Are you any of the following:US Citizen,Permanent resident of the United States (Green Card), or,Protected person under 8 USC 1324b(a)(3) (including but not limited to refugees and asylees with certain restrictions)?";
    const said = (label: string, more: [string, string][] = []) => plan(field(label), new Map([...bank, ...more]))?.value ?? null;
    expect([us, "Are you a U.S. citizen?", "Are you a Canadian citizen or permanent resident?", "Are you currently a citizen or permanent resident of Australia?"].map((l) => said(l))).toEqual(["No", "No", "No", "No"]);
    expect(["Are you an Indian citizen?", "Are you a citizen of India, Nepal or Bhutan?"].map((l) => said(l))).toEqual(["Yes", "Yes"]);
    expect(plan({ ...field(us), options: [] } as FormField, bank)).toMatchObject({ value: "No" });
    // A green card, no country named, or asked the other way round: not settled here.
    expect(said(us, [["work.authorized_countries", "India, United States"]])).toBeNull();
    expect(said(us, [["identity.citizenship", ""]])).toBeNull();
    for (const label of ["Are you a citizen of a country other than India?", "Are you a non-U.S. citizen?", "Are you an EU citizen?", "Are you a permanent resident?"]) expect(said(label), label).toBeNull();
  });

  it("a criminal record question takes your saved answer, and waits for you without one", () => {
    const told = new Map([...yours, ["history.criminal_record", "No"]]);
    for (const label of ["Have you ever been convicted of a crime?", "Do you have any pending charges or a criminal record?"]) {
      expect(plan(field(label), told), label).toMatchObject({ status: "fill", value: "No" });
      expect(plan(field(label), bank)?.status, label).toBe("needs-you");
    }
  });

  it("promises no AI in interviews only when you said so, and never that AI didn't help with the application", () => {
    const told = new Map([...yours, ["history.no_ai_in_interviews", "Yes"]]);
    const interview = "Do you agree not to utilize AI in any interview activities in the hiring process with Acme unless specifically requested by the Recruiter?";
    expect(plan(field(interview), told)).toMatchObject({ status: "fill", value: "Yes" });
    expect(plan(field(interview), bank)?.status).toBe("needs-you");
    for (const label of [
      "Do you confirm that you did not use AI to complete this application?",
      "Do you agree not to use AI in your application or interviews?",
      "Will you use AI during the interview?",
      "I confirm that the information is true and no AI tools were used to write my answers",
      "I certify my complete answers were written without the use of AI",
    ])
      expect(plan(field(label), told)?.value ?? null, label).toBeNull();
    expect(plan(field("We do not use AI to make hiring decisions. I acknowledge the privacy notice."), told)?.value).toBe("Yes");
  });

  it("signs a declaration with your name, the date, or both", () => {
    const sign = (label: string) => plan({ ...field(label, false), label })?.value;
    const today = new Date();
    expect(sign("I have read the certification above and agree to its terms. Please type your name and the date.")).toMatch(
      new RegExp(`^Priya, ${today.getDate()} \\w+ ${today.getFullYear()}$`),
    );
    expect(sign("Electronic signature")).toBe("Priya");
    expect(sign("Today's date")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("a country the question names comes before the job's own", () => {
    const at = (label: string) => answerTo(label, true, "Bengaluru, India")?.value;
    expect(at("Are you legally eligible to work in Mexico?")).toBe("No");
    expect(at("Are you legally eligible to work in India?")).toBe("Yes");
    expect(at("Are you legally authorized to work in the country in which you are applying?")).toBe("Yes");
  });

  it.each([
    "Describe a scenario where you needed to ensure data lineage and traceability in a Spark-based ETL pipeline.",
    "How did you design the payment system, and what would you do differently?",
    "Do you have hands-on experience with AI tools such as Cursor, GitHub Copilot or similar? Please list them.",
    "What is the address from which you plan on working? If you would need to relocate, please type \"relocating\".",
    "If you answered Yes, you may voluntarily disclose what type of work permit you hold.",
    "If you answered \"Yes\" to having a relative at the company, please share the name.",
  ])("no saved fact is pasted into: %s", (label) => {
    const told = new Map([...yours, ["eeo.race", "Asian"], ["comp.expected", "10"], ["work.relocation", "Yes"], ["profile.github", "https://github.example/x"]]);
    expect(plan(field(label, false), told)).toMatchObject({ source: "question", value: null });
  });

  it("'If yes, will you need us to petition for a visa?' is answered as the visa question it is", () => {
    const asked = answerTo("If yes, will you now or in the future require Acme to file a petition or application for employment-based visa status on your behalf? (Please note that if you are in F-1 OPT you must answer YES)", true, "Chennai, India");
    expect(asked).toMatchObject({ status: "fill", value: "No" });
  });

  it.each([
    ["Are you an Overseas Citizen of India (OCI) cardholder holding a foreign passport?", "No"],
    ["Are you an Overseas Citizen of India?", "No"],
    ["Are you a citizen of India or an Overseas Citizen of India (OCI)?", "Yes"],
    ["Are you a citizen of India?", "Yes"],
  ])("an Overseas Citizen of India holds another country's passport: %s → %s", (label, value) => {
    expect(answerTo(label, true, "Chennai, India")?.value).toBe(value);
  });

  it.each([
    ["my repositories are private", false, null],
    ["my repositories are private", true, "my repositories are private"],
    ["https://github.example/x", false, "https://github.example/x"],
  ])("GitHub link, saved as %s, required: %s", (saved, required, value) => {
    const resume = resumeFacts(fakeDesignResume);
    const asked = buildPlan({
      schema: { hash: "h", location: "India", fields: [{ ...field("GitHub URL", false), required }] } as never,
      resume: { ...resume, links: { ...resume.links, github: null } },
      bank: new Map([...bank, ["profile.github", saved]]),
    }).entries[0];
    expect(asked).toMatchObject({ value, status: value ? "fill" : "skip" });
  });

  it("a province field for another country stays empty", () => {
    const told = new Map([...yours, ["location.current_country", "India"], ["location.state", "Tamil Nadu"]]);
    const state = (label: string) => buildPlan({ schema: { hash: "h", location: "India", fields: [{ ref: "r", label, type: "text", required: false, options: [], section: "main", canonical: "state" }] } as never, resume: resumeFacts(fakeDesignResume), bank: told }).entries[0];
    expect(state("Canada Province/Territory")?.status).toBe("skip");
    expect(state("State")?.value).toBe("Tamil Nadu");
  });

  it("a short question with 'preferred' in it still gets its saved answer", () => {
    expect(plan(field("What is your preferred name?", false), new Map([...yours, ["identity.preferred_name", "Sam"]]))).toMatchObject({ value: "Sam" });
  });

  it("a legal name is your legal name, else the usual full name", () => {
    const f = field("What is your Legal first and last name?", false);
    expect(plan(f)?.value).toBe("Priya");
    expect(plan({ ...f, label: "Full legal name" })?.value).toBe("Priya");
    expect(plan({ ...f, label: "Full name", ref: "full_name" })?.value).toBe("Priya S");
    const unsaved = new Map([...yours].filter(([k]) => k !== "identity.legal_name"));
    expect(plan(f, unsaved)?.value).toBe("Priya S");
    expect(plan({ ...f, label: "Preferred Last Name" })?.value).toBe("S");
  });

  it("acknowledges a data notice whose only choice is to", () => {
    const only = (label: string, choice: string) =>
      ({ ...field(label), options: [{ label: choice, value: "1" }] }) as FormField;
    expect(plan(only("Processing of Personal Data", "Acknowledge/Confirm"))).toMatchObject({
      status: "fill",
      source: "rule:consent",
    });
    expect(plan(only("Use of personal data for future talent pools", "I agree"))?.status).toBe("needs-you");
  });
});
