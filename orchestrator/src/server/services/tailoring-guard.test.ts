import type { ResumeProfile } from "@shared/types";
import { describe, expect, it, vi } from "vitest";

vi.mock("@infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("./summary", () => ({ generateTailoring: vi.fn() }));

import { logger } from "@infra/logger";
import { generateTailoring as generateUnguarded } from "./summary";
import {
  generateTailoring,
  guardTailoring,
  looksLikePlaceholder,
} from "./tailoring-guard";

const profile = {
  basics: { name: "B. Dev", summary: "Full-stack engineer." },
  sections: {
    summary: {
      content:
        "Full-stack engineer with 6 years building React and Node.js products.",
    },
    skills: {
      items: [
        {
          id: "s1",
          name: "Frontend",
          description: "",
          level: 0,
          visible: true,
          keywords: ["React", "Next.js", "TypeScript", "Redux"],
        },
        {
          id: "s2",
          name: "Backend",
          description: "",
          level: 0,
          visible: true,
          keywords: ["Node.js", "Express", "PostgreSQL"],
        },
      ],
    },
    experience: {
      items: [
        {
          company: "Globex",
          position: "Senior Software Engineer",
          summary: "Built payment APIs with Node.js at scale.",
        },
      ],
    },
  },
} as unknown as ResumeProfile;

const tailored = {
  headline: "Staff Full Stack Engineer",
  summary:
    "Full-stack engineer with 6 years building React and Node.js products. Ran Kubernetes clusters at scale. Cut costs by 40%.",
  skills: [
    {
      name: "Frontend",
      keywords: ["ReactJS", "Angular", "TypeScript", "Redux"],
    },
    { name: "Backend", keywords: ["NodeJS", "Express", "Go"] },
  ],
};

describe("guardTailoring", () => {
  it("drops unbacked skills and refills the category from the base resume", () => {
    const { data, report } = guardTailoring(tailored, profile);
    expect(data.skills).toEqual([
      // ReactJS already is React, so the refill takes the next base skill.
      {
        name: "Frontend",
        keywords: ["ReactJS", "TypeScript", "Redux", "Next.js"],
      },
      { name: "Backend", keywords: ["NodeJS", "Express", "PostgreSQL"] },
    ]);
    expect(report.droppedSkills).toEqual(["Angular", "Go"]);
  });

  it("reads through wording variants, but never passes a skill on a lookalike", () => {
    const keywords = [
      "Unit Testing (Jest)",
      "RESTful Web Services",
      "Scala",
      "Java/TypeScript",
      "Software Architecture",
    ];
    const { report } = guardTailoring(
      { headline: "", summary: "", skills: [{ name: "x", keywords }] },
      {
        sections: {
          summary: {
            content: "Scalable REST APIs in TypeScript, tested with Jest.",
          },
        },
      } as unknown as ResumeProfile,
    );
    expect(report.droppedSkills).toEqual([
      "Scala",
      "Java/TypeScript",
      "Software Architecture",
    ]);
  });

  it("drops summary sentences with unbacked claims, keeping backed ones", () => {
    const { data, report } = guardTailoring(tailored, profile);
    expect(data.summary).toBe(
      "Full-stack engineer with 6 years building React and Node.js products.",
    );
    expect(report.droppedSentences).toEqual([
      "Ran Kubernetes clusters at scale.",
      "Cut costs by 40%.",
    ]);
  });

  it("falls back to the base summary when no sentence is backed", () => {
    const { data, report } = guardTailoring(
      { ...tailored, summary: "Led Kubernetes migrations at Initech." },
      profile,
    );
    expect(report.usedBaseSummary).toBe(true);
    expect(data.summary).toBe(
      "Full-stack engineer with 6 years building React and Node.js products.",
    );
  });

  it("accepts the job's employer and title as evidence, never its description", () => {
    const { report } = guardTailoring(
      { ...tailored, summary: "Excited to build Acme's checkout with React." },
      profile,
      { employer: "Acme", title: "Frontend Engineer" },
    );
    expect(report.droppedSentences).toEqual([]);
  });

  it("leaves the headline alone, only reporting a seniority the resume lacks", () => {
    const { data, report } = guardTailoring(tailored, profile);
    expect(data.headline).toBe("Staff Full Stack Engineer");
    expect(report.headlineSeniority).toEqual(["staff"]);
  });
});

describe("generateTailoring (log-only)", () => {
  it("returns the tailoring unchanged and logs what it would remove", async () => {
    vi.mocked(generateUnguarded).mockResolvedValueOnce({
      success: true,
      data: tailored,
    });
    const result = await generateTailoring("JD", profile, { id: "job-1" });
    expect(result).toEqual({ success: true, data: tailored });
    expect(logger.info).toHaveBeenCalledWith(
      "Tailoring guard (log only): would remove unbacked claims",
      expect.objectContaining({
        jobId: "job-1",
        droppedSkills: ["Angular", "Go"],
      }),
    );
  });

  it("passes failures through untouched", async () => {
    vi.mocked(generateUnguarded).mockResolvedValueOnce({
      success: false,
      error: "boom",
    });
    expect(await generateTailoring("JD", profile)).toEqual({
      success: false,
      error: "boom",
    });
  });
});

describe("guardTailoring with work notes", () => {
  it("lets the notes back a skill or sentence the resume alone doesn't", () => {
    const data = {
      headline: "Engineer",
      summary: "Ran Kubernetes clusters at scale.",
      skills: [{ name: "Backend", keywords: ["Node.js", "Kubernetes", "Go"] }],
    };
    const bare = guardTailoring(data, profile).report;
    expect(bare.droppedSkills).toEqual(["Kubernetes", "Go"]);
    const withNotes = guardTailoring(data, profile, {}, [
      "At Globex I ran our Kubernetes clusters.",
    ]).report;
    expect(withNotes.droppedSkills).toEqual(["Go"]);
    expect(withNotes.droppedSentences).toEqual([]);
  });

  it("reads other names for what the sources show as backed", () => {
    const summary =
      "Shipped Generative AI features with an LLM and Kubernetes-deployed services. Built a Claude-API assistant.";
    const report = guardTailoring(
      { headline: "Engineer", summary, skills: [] },
      profile,
      {},
      ["Built an LLM feature on Kubernetes using the Claude API."],
    ).report;
    expect(report.droppedSentences).toEqual([]);
  });
});

describe("placeholder tailoring (seen 2026-12-18: \"Test summary.\", skills A and B)", () => {
  const placeholder = {
    headline: "Engineer",
    summary: "Test summary.",
    skills: [{ name: "A", keywords: ["B"] }],
  };

  it("tells a trial answer from a real one", () => {
    expect(looksLikePlaceholder(placeholder)).toBe(true);
    expect(
      looksLikePlaceholder({
        ...tailored,
        summary:
          "Test summary for debugging schema validation issue with skills array parameter type",
      }),
    ).toBe(true);
    expect(
      looksLikePlaceholder({ ...tailored, skills: [{ name: "A", keywords: ["B", "C"] }] }),
    ).toBe(true);
    expect(looksLikePlaceholder(tailored)).toBe(false);
    // Real one-letter skills and test work are fine.
    expect(
      looksLikePlaceholder({
        ...tailored,
        summary:
          "Backend engineer who owns test automation and CI for payment services at scale.",
        skills: [{ name: "Languages", keywords: ["C", "R", "Go"] }],
      }),
    ).toBe(false);
  });

  it("asks once more, and keeps the second answer when it is real", async () => {
    vi.mocked(generateUnguarded)
      .mockResolvedValueOnce({ success: true, data: placeholder })
      .mockResolvedValueOnce({ success: true, data: tailored });
    const result = await generateTailoring("JD", profile, { id: "job-2" });
    expect(result.success).toBe(true);
    expect(result.data?.summary).toBe(tailored.summary);
  });

  it("fails rather than keep a placeholder twice", async () => {
    vi.mocked(generateUnguarded)
      .mockResolvedValueOnce({ success: true, data: placeholder })
      .mockResolvedValueOnce({ success: true, data: placeholder });
    const result = await generateTailoring("JD", profile, { id: "job-3" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/placeholder/);
  });
});
