import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyTailoredExperience,
  baseRoles,
  bulletsOf,
  guardExperience,
  openable,
} from "./tailored-experience";
import { loadWorkNotes } from "./work-notes";

const resume = {
  sections: {
    experience: {
      items: [
        {
          id: "exp-a",
          company: "Acme Health",
          position: "Senior Engineer",
          period: "2025 - 2026",
          hidden: false,
          description:
            "<ul><li>Migrated 12 services to Kubernetes, cutting deployment failures by 30%.</li><li>Built a review screen in React for coders.</li><li>Wrote runbooks for the on-call team rotation.</li></ul>",
        },
        {
          id: "exp-b",
          company: "Beta Labs",
          position: "Engineer",
          period: "2021 - 2024",
          hidden: false,
          description:
            "<ul><li>Cut build time by 3X with Webpack caching changes.</li><li>Built micro-frontends with Module Federation.</li><li>Set up Docker Compose for local development work.</li></ul>",
        },
        { id: "exp-hidden", company: "Old", hidden: true, description: "x" },
      ],
    },
  },
};

const notes = [
  {
    name: "acme-genai",
    text: "At Acme I built a GenAI coding check with 95% accuracy using Python and an LLM fallback.",
  },
  {
    name: "beta",
    text: "At Beta I led a Storybook design system used by 40 engineers.",
  },
];

describe("tailored experience", () => {
  it("reads bullets and visible roles from the base resume", () => {
    expect(bulletsOf("<ul><li>One &amp; two</li><li>Three</li></ul>")).toEqual([
      "One & two",
      "Three",
    ]);
    expect(baseRoles(resume).map((r) => r.id)).toEqual(["exp-a", "exp-b"]);
  });

  it("keeps backed bullets and drops a number or name from nowhere or from another employer", () => {
    const roles = baseRoles(resume);
    const { experience, dropped } = guardExperience(
      {
        "exp-a": [
          "Built a GenAI coding check in Python with an LLM fallback, reaching 95% accuracy.",
          "Migrated 12 services to Kubernetes, cutting deployment failures by 30%.",
          "Wrote runbooks for the on-call team rotation and new engineers.",
          "Shipped an LLM-based coding check in Python reaching 95% accuracy.",
          "Led a Storybook design system used by 40 engineers across teams.", // Beta's work
          "Cut cloud costs by 60% with autoscaling tuned for traffic peaks.", // invented
          "Helped migrate 12 services to Kubernetes, cutting deployment failures by 30%.", // weak verb
        ],
        "exp-b": [
          "Cut build time by 10X with Webpack caching changes everywhere.", // wrong number
          "Built micro-frontends with Module Federation for independent releases.",
        ],
      },
      roles,
      notes,
    );
    expect(experience["exp-a"]).toHaveLength(3); // capped at the base count of 3
    expect(dropped.join("\n")).not.toMatch(/LLM-based/);
    expect(experience["exp-a"]?.join(" ")).not.toMatch(/Storybook|60%/);
    // Beta is left with one backed bullet, too few: it keeps its base bullets.
    expect(experience["exp-b"]).toBeUndefined();
    expect(dropped.join("\n")).toMatch(/Storybook/);
    expect(dropped.join("\n")).toMatch(/10X/);
    expect(dropped.join("\n")).toMatch(/weak opening verb: Helped/);
  });

  it("writes the bullets into the matching entry only", () => {
    const copy = structuredClone(resume) as unknown as Record<string, unknown>;
    applyTailoredExperience(copy, { "exp-b": ["Built <b>things</b> & more"] });
    const items = (copy.sections as typeof resume.sections).experience.items;
    expect(items[1]?.description).toBe(
      "<ul><li>Built &lt;b&gt;things&lt;/b&gt; &amp; more</li></ul>",
    );
    expect(items[0]?.description).toBe(
      resume.sections.experience.items[0]?.description,
    );
  });
});

describe("work notes", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("are read only for their owner", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-"));
    writeFileSync(join(dir, "acme.md"), "notes");
    writeFileSync(join(dir, "skip.txt"), "not a note");
    process.env.WORK_NOTES_DIR = dir;
    process.env.WORK_NOTES_USER_ID = "owner";
    expect(loadWorkNotes("owner")).toEqual([{ name: "acme", text: "notes" }]);
    expect(loadWorkNotes("someone-else")).toEqual([]);
    expect(loadWorkNotes(undefined)).toEqual([]);
  });
});

describe("openable", () => {
  it("is a web link auto-apply would open, never a job board or a text-only job", () => {
    expect(openable({ applicationLink: "https://jobs.lever.co/acme/1" })).toBe(
      true,
    );
    expect(openable({ jobUrl: "https://www.linkedin.com/jobs/view/1" })).toBe(
      false,
    );
    expect(
      openable({
        applicationLink: "https://himalayas.app/x",
        jobUrl: "https://acme.com/j",
      }),
    ).toBe(false);
    expect(openable({ jobUrl: "urn:jobops:text:1" })).toBe(false);
    expect(openable({})).toBe(false);
  });
});
