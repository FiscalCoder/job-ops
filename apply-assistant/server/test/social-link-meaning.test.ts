import { describe, expect, it } from "vitest";
import { parseGenericPage } from "../src/plan/generic-schema.js";
import { buildPlan } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import type { WorkdayPage } from "../src/plan/workday-schema.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * Claude's page map has no meaning for an X/Twitter handle or a Facebook profile, so it calls
 * them "website": your website went into the "@" box (a handle the site rejects) and into
 * Facebook. A field that names another network, or is a bare "@" handle, is never your website.
 */

type Field = WorkdayPage["fields"][number];

const field = (ref: string, label: string, more: Partial<Field> = {}): Field => ({
  ref,
  key: ref,
  label,
  kind: "text",
  required: false,
  options: [],
  ...more,
});

describe("social profile fields Claude's map calls a website", () => {
  const resume = resumeFacts(fakeDesignResume);
  const page: WorkdayPage = {
    system: "generic",
    step: "/jobs/Careers/1 · Engineer",
    fields: [
      // Only the "@" in front of the box reads as its label.
      field("[name=rec-form_1]", "@", { meaning: "website" }),
      field("[name=rec-form_2]", "Facebook", { meaning: "website" }),
      field("[name=rec-form_3]", "rec-form_3", { meaning: "website", context: "Instagram profile" }),
      // A label that says nothing, and nothing about another network: your website, as before.
      field("[name=rec-form_4]", "rec-form_4", { meaning: "website" }),
    ],
  };
  const plan = buildPlan({
    schema: parseGenericPage(page, "Engineer", resume),
    resume,
    bank: new Map(),
  });
  const of = (ref: string) => plan.entries.find((e) => e.ref === ref);
  const website = resume.links.website ?? "";

  it("the website isn't typed into a handle's \"@\" box, Facebook or Instagram", () => {
    expect(website).not.toBe("");
    for (const ref of ["[name=rec-form_1]", "[name=rec-form_2]", "[name=rec-form_3]"]) {
      expect(of(ref)?.value ?? "").not.toBe(website);
      expect(of(ref)?.source ?? "").not.toBe("resume:website");
    }
  });
  it("a field the map calls a website, naming no other network, still gets your website", () => {
    expect(of("[name=rec-form_4]")?.value).toBe(website);
  });
});
