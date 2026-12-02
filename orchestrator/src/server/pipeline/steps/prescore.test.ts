import type { Job } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  orderForScoring,
  prescoreJob,
  prescoreReason,
  rulesFromPrompt,
} from "./prescore";

// The cap lines of the live v8 rubric (2026-12-02), trimmed.
const PROMPT = `PARTS (score each one; the total is their sum):
1. Skills: 0-50.
   - A non-JavaScript language or framework named in the job title (e.g. "Backend (Java)", "Java Developer") counts as required: about 15, whatever the description says.
2. Experience: 0-30.
3. Location: 0-20.
HARD CAPS (report each one that applies; the total drops to the cap):
- "not software development", cap 25: the job isn't mainly building software.
- "not a regular job", cap 25: an internship, apprenticeship, trainee or graduate programme.
- "no listing to judge", cap 50: the JOB DATA has no description.
- "below current salary", cap 25: the TOP of its range is clearly below INR 20 LPA (2,000,000 a year) total. Convert to annual INR first (monthly x 12; about 83 INR per USD).`;

const rules = rulesFromPrompt(PROMPT);
const DESCRIPTION = "Build product features in React and Node.js. ".repeat(5);
const job = (over: Partial<Job>): Job =>
  ({
    id: "j1",
    title: "Full Stack Engineer",
    employer: "Acme",
    jobDescription: DESCRIPTION,
    salaryMaxAmount: null,
    salaryCurrency: null,
    salaryInterval: null,
    ...over,
  }) as Job;
const rulesFor = (over: Partial<Job>) =>
  prescoreJob(job(over), rules).map((hit) => hit.rule);

describe("rulesFromPrompt", () => {
  it("reads each cap and the part maxima from the prompt", () => {
    expect(rules.bounds).toEqual({
      "not-regular": 25,
      "no-listing": 50,
      "not-software": 25,
      "low-pay": 25,
      "title-language": 65,
    });
    expect(rules.salaryFloorInr).toBe(2_000_000);
    expect(rules.inrPerUsd).toBe(83);
  });

  it("switches a rule off when the prompt drops its cap", () => {
    const without = rulesFromPrompt(
      PROMPT.replace(/- "not a regular job".*\n/, ""),
    );
    expect(without.bounds["not-regular"]).toBeUndefined();
    expect(
      prescoreJob(job({ title: "Software Engineering Intern" }), without),
    ).toEqual([]);
    expect(rulesFromPrompt("Score this job.").bounds).toEqual({});
  });
});

describe("prescoreJob", () => {
  it("not a regular job: whole words only", () => {
    for (const title of [
      "Software Engineering Intern",
      "Graduate Programme 2027",
      "Co-founder & CTO",
      "Trainee Developer",
      // Missed in the 2026-12-02 cross-check; the AI capped each of these.
      "Working Student AI Engineer – LLMs, RAG & AI Agents",
      "Werkstudent:in Softwareentwicklung Node.js (m/w/d)",
      "Pflichtpraktikum im Bereich Tech (m/w/d)",
      "Initiative Application",
      "Senior Software Engineer (For Pooling Only)",
      "Software Engineer _ Trainee_ Immediate Joiner",
    ])
      expect(rulesFor({ title }), title).toContain("not-regular");
    for (const title of [
      "Internal Tools Engineer",
      "International Payments Engineer",
    ])
      expect(rulesFor({ title }), title).not.toContain("not-regular");
  });

  it("no listing: only an empty or near-empty description", () => {
    expect(rulesFor({ jobDescription: "" })).toContain("no-listing");
    expect(rulesFor({ jobDescription: null })).toContain("no-listing");
    expect(rulesFor({})).not.toContain("no-listing");
  });

  it("title language: non-JS languages, never JavaScript, React Native or Go-to-market", () => {
    for (const title of [
      "Java Developer",
      "Backend Engineer (Python)",
      "Senior .NET Developer",
      "C++ Engineer",
      "C# Developer",
      "Golang Engineer",
      "Senior Go Engineer",
      "Software Engineer - JAVA",
    ])
      expect(rulesFor({ title }), title).toContain("title-language");
    for (const title of [
      "JavaScript Developer",
      "React Native Developer",
      "Go-to-market Engineer",
      "Node.js Engineer",
      "DevOps Engineer (Python)",
      // Real titles the AI scored 82–96 (2026-12-02 cross-check): the JS stack is accepted too.
      "Staff Software Engineer - (Golang/ Nodejs)",
      "Senior Software Engineer (Python/Node.JS , AWS)",
      "Backend Developer – C#/.NET / Node.js",
      "Senior Software Engineer – Full Stack, Ruby on Rails/Python/React.js",
      "Full Stack Developer (React/Java)",
    ])
      expect(rulesFor({ title }), title).not.toContain("title-language");
  });

  it("not software: plain non-software titles, never software ones", () => {
    expect(rulesFor({ title: "Account Executive" })).toContain("not-software");
    expect(rulesFor({ title: "Product Manager" })).toContain("not-software");
    for (const title of [
      "Product Engineer",
      "Engineering Manager, Marketing Platform",
      "Software Engineer",
    ])
      expect(rulesFor({ title }), title).not.toContain("not-software");
  });

  it("low pay: the top of a structured range below the floor, after conversion", () => {
    expect(
      rulesFor({
        salaryMaxAmount: 1_200_000,
        salaryCurrency: "INR",
        salaryInterval: "year",
      }),
    ).toContain("low-pay");
    expect(
      rulesFor({
        salaryMaxAmount: 1_000,
        salaryCurrency: "USD",
        salaryInterval: "month",
      }),
    ).toContain("low-pay"); // 1,000 × 12 × 83 ≈ 10 LPA
    expect(
      rulesFor({
        salaryMaxAmount: 4_000_000,
        salaryCurrency: "INR",
        salaryInterval: "year",
      }),
    ).not.toContain("low-pay");
    // A currency it can't convert never triggers it.
    expect(
      rulesFor({
        salaryMaxAmount: 1_000,
        salaryCurrency: "PLN",
        salaryInterval: "month",
      }),
    ).not.toContain("low-pay");
    // Real cases from the 2026-12-02 cross-check: "INR 20-30 yearly" means 30 LPA, and
    // 19 LPA isn't "clearly below" a 20 LPA floor.
    for (const salaryMaxAmount of [30, 1_900_000])
      expect(
        rulesFor({
          salaryMaxAmount,
          salaryCurrency: "INR",
          salaryInterval: "yearly",
        }),
        String(salaryMaxAmount),
      ).not.toContain("low-pay");
    expect(
      rulesFor({
        salaryMaxAmount: 10,
        salaryCurrency: "INR",
        salaryInterval: "yearly",
      }),
    ).toContain("low-pay"); // 10 LPA
  });

  it("returns the lowest bound first, marking which rules are live", () => {
    const hits = prescoreJob(
      job({ title: "Java Intern", jobDescription: "" }),
      rules,
    );
    expect(hits.map((h) => [h.rule, h.bound, h.live])).toEqual([
      ["not-regular", 25, true],
      ["no-listing", 50, true],
      ["title-language", 65, false],
    ]);
    // Live since 2026-12-02 too; the title-language rule stays watch-only.
    expect(
      prescoreJob(job({ title: "Account Executive" }), rules)[0]?.live,
    ).toBe(true);
    expect(
      prescoreJob(
        job({
          salaryMaxAmount: 1_000_000,
          salaryCurrency: "INR",
          salaryInterval: "year",
        }),
        rules,
      )[0],
    ).toMatchObject({ rule: "low-pay", live: true });
    expect(prescoreReason(hits[0])).toBe(
      "capped at 25: not a regular job — pre-scored without AI (upper bound); Rescore for an exact score",
    );
  });
});

describe("orderForScoring", () => {
  it("puts jobs that could score highest first, keeping the order otherwise", () => {
    const ordered = orderForScoring(
      [
        job({ id: "intern", title: "Intern" }),
        job({ id: "a" }),
        job({ id: "java", title: "Java Developer" }),
        job({ id: "b" }),
      ],
      rules,
    );
    expect(ordered.map((j) => j.id)).toEqual(["a", "b", "java", "intern"]);
  });
});
