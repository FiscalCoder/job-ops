// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  listStillOpen,
  openLabel,
  readWorkdayPage,
  workdayStep,
} from "../src/fill/workday-driver";
import { isWorkdayApply } from "../src/track/job-match";

/**
 * The Workday page reader on the recorded LPL Financial pages (2026-10-21; personal values
 * replaced by fakes): what the server is asked to plan on each page.
 */

if (!globalThis.CSS?.escape)
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });

const load = (name: string) => {
  const html = readFileSync(
    path.join(process.cwd(), "test/fixtures/workday", `${name}.html`),
    "utf8",
  );
  document.documentElement.innerHTML = html
    .replace(/^<!doctype html>\s*/i, "")
    .replace(/^<html[^>]*>|<\/html>$/g, "");
};

describe("readWorkdayPage", () => {
  it("My Information: each field once, by its stable id, with its kind and required flag", () => {
    load("my-information");
    const page = readWorkdayPage();
    expect(page.step).toBe("My Information");
    expect(workdayStep()).toBe("My Information");
    const byKey = (key: string) => page.fields.find((f) => f.key === key);
    expect(byKey("legalName--firstName")).toMatchObject({
      ref: "name--legalName--firstName",
      kind: "text",
      label: "Given Name(s)",
      required: true,
    });
    expect(byKey("country")).toMatchObject({
      ref: "country--country",
      kind: "dropdown",
      required: true,
    });
    expect(byKey("source")).toMatchObject({
      kind: "search",
      label: "How Did You Hear About Us?",
    });
    expect(byKey("countryPhoneCode")?.kind).toBe("search");
    expect(byKey("candidateIsPreviousWorker")).toMatchObject({
      ref: "previousWorker--candidateIsPreviousWorker",
      kind: "radio",
      options: ["Yes", "No"],
      required: true,
    });
    expect(byKey("preferredCheck")?.kind).toBe("checkbox");
    expect(new Set(page.fields.map((f) => f.ref)).size).toBe(
      page.fields.length,
    );
    // Workday's header menus aren't form fields.
    expect(page.fields.some((f) => /utility/i.test(f.ref))).toBe(false);
  });

  it("Application Questions: every question is a field with its question as the label", () => {
    load("application-questions");
    const page = readWorkdayPage();
    expect(page.step).toBe("Application Questions");
    const dropdowns = page.fields.filter((f) => f.kind === "dropdown");
    expect(dropdowns.length).toBeGreaterThanOrEqual(10);
    expect(
      page.fields.find((f) => f.label === "Are you 18 or older?"),
    ).toMatchObject({ kind: "dropdown", required: true });
    expect(
      page.fields.find((f) => f.label === "What is your current fixed salary?"),
    ).toMatchObject({ kind: "textarea", required: true });
    for (const f of page.fields) expect(f.ref).toMatch(/^primaryQuestionnaire--/);
  });

  it("a questionnaire label longer than the server takes keeps its question at the end, and goes whole too", () => {
    const countries = ["Afghanistan", "Belarus", "Burma", "Cambodia", "Central African Republic", "China", "Cuba", "Eritrea", "Haiti", "Iran", "Iraq", "Lebanon", "Libya", "Nicaragua", "North Korea", "Russia", "Somalia", "South Sudan", "Sudan", "Syria", "Venezuela", "Yemen", "Zimbabwe"];
    const preamble =
      "To follow U.S. export control rules, Example Corp may collect details about nationality for some roles, to check whether a licence is needed. This is only for compliance and has no effect on hiring decisions. Example Corp is an equal opportunity employer and does not discriminate on nationality or any other protected trait. Please read the list of countries below and answer the question that follows it.";
    const question = "Are you a citizen or national of any of the countries listed above?";
    document.body.innerHTML = `<div data-automation-id="progressBarActiveStep">Application Questions</div>
      <div data-automation-id="formField-q1" data-fkit-id="primaryQuestionnaire--q1">
        <label><div><p>${preamble}</p><ul>${countries.map((c) => `<li>${c}</li>`).join("")}</ul><p>${question}</p></div><abbr>*</abbr></label>
        <button aria-haspopup="listbox">Select One</button>
      </div>
      <div data-automation-id="formField-q2" data-fkit-id="primaryQuestionnaire--q2">
        <label>Are you willing to relocate?<abbr>*</abbr></label>
        <button aria-haspopup="listbox">Select One</button>
      </div>`;
    const [long, short] = readWorkdayPage().fields;
    expect(long?.label.length).toBeLessThanOrEqual(500);
    expect(long?.label.startsWith("To follow U.S. export control rules")).toBe(true);
    expect(long?.label.endsWith(question)).toBe(true);
    expect(long?.fullLabel).toContain(countries.join(""));
    expect(long?.fullLabel?.endsWith(question)).toBe(true);
    expect(short).toMatchObject({ label: "Are you willing to relocate?", required: true });
    expect(short?.fullLabel).toBeUndefined();
  });

  it("My Experience: work history and dates as such (the server leaves them to Workday)", () => {
    load("my-experience");
    const page = readWorkdayPage();
    expect(
      page.fields.filter((f) => f.ref.startsWith("workExperience-")).length,
    ).toBeGreaterThan(8);
    expect(page.fields.some((f) => f.kind === "date")).toBe(true);
    // The resume was already uploaded on the first page: nothing to attach here.
    expect(page.fields.some((f) => f.ref === "file-upload-input-ref")).toBe(
      false,
    );
  });

  it("Voluntary Disclosures: gender and the terms checkbox", () => {
    load("voluntary-disclosures");
    const page = readWorkdayPage();
    expect(page.fields.map((f) => [f.key, f.kind, f.required])).toEqual([
      ["gender", "dropdown", false],
      ["acceptTermsAndAgreements", "checkbox", true],
    ]);
    expect(page.fields[1]?.options).toEqual([
      "Yes, I have read and consent to the terms and conditions",
    ]);
  });

  it("Guidehouse My Experience: a resume already uploaded is left alone, else it's a file field", () => {
    load("guidehouse-my-experience");
    expect(readWorkdayPage().fields.some((f) => f.kind === "file")).toBe(false);
    // The same page before anything was uploaded: My Experience's own Resume/CV field
    // (its container's data-automation-id is just "formField-").
    for (const done of document.querySelectorAll(
      "[data-automation-id='file-upload-successful']",
    ))
      done.remove();
    expect(
      readWorkdayPage().fields.find((f) => f.kind === "file"),
    ).toMatchObject({
      ref: "resumeAttachments--attachments",
      label: "Upload a file (5MB max)",
      required: true,
    });
  });

  it("Guidehouse Application Questions: each question by its questionnaire id", () => {
    load("guidehouse-application-questions");
    const page = readWorkdayPage();
    expect(page.step).toBe("Application Questions");
    expect(page.fields).toHaveLength(15);
    for (const f of page.fields) expect(f.ref).toMatch(/^primaryQuestionnaire--/);
    expect(
      page.fields.find((f) => f.label === "What are your salary expectations?"),
    ).toMatchObject({ kind: "textarea", required: true });
    expect(
      page.fields.find((f) => f.label === "Are you willing to relocate?"),
    ).toMatchObject({ kind: "dropdown", required: true });
  });

  it("Walmart My Experience (Apply Manually): empty sections to add to, skills, LinkedIn", () => {
    load("walmart-my-experience");
    const page = readWorkdayPage();
    expect(page.step).toBe("My Experience");
    expect(page.sections.map((s) => [s.id, s.label, s.entries])).toEqual([
      ["Work-Experience-section", "Work Experience", 0],
      ["Education-section", "Education", 0],
      ["Certifications-section", "Certifications", 0],
      ["Languages-section", "Languages", 0],
      ["Websites-section", "Websites", 0],
    ]);
    expect(page.fields.map((f) => [f.ref, f.kind])).toEqual([
      ["skills--skills", "search"],
      // The resume was attached already.
      ["socialNetworkAccounts--linkedInAccount", "text"],
    ]);
  });

  it("optional extra attachments beside the resume's own upload aren't offered the resume", () => {
    load("guidehouse-my-experience");
    for (const done of document.querySelectorAll(
      "[data-automation-id='file-upload-successful']",
    ))
      done.remove();
    const resume = document.querySelector(
      "[data-fkit-id='resumeAttachments--attachments']",
    );
    const extra = resume?.cloneNode(true) as HTMLElement;
    extra.setAttribute("data-fkit-id", "additionalAttachments--attachments");
    for (const mark of extra.querySelectorAll("abbr")) mark.remove();
    for (const el of extra.querySelectorAll("[aria-required]"))
      el.removeAttribute("aria-required");
    resume?.after(extra);
    const files = () =>
      readWorkdayPage()
        .fields.filter((f) => f.kind === "file")
        .map((f) => f.ref);
    expect(files()).toEqual(["resumeAttachments--attachments"]);
    // Required, it's still listed.
    extra.querySelector("label, legend")?.append(document.createElement("abbr"));
    expect(files()).toContain("additionalAttachments--attachments");
  });

  it("Review: nothing to fill", () => {
    load("review");
    expect(readWorkdayPage()).toMatchObject({ step: "Review", fields: [] });
  });
});

describe("a list left open (Lowe's)", () => {
  const field = (id: string, list: string, open: boolean, option: string) =>
    `<div data-fkit-id="${id}"><button aria-haspopup="listbox" aria-expanded="${open}" aria-controls="${list}"></button></div>
     <ul role="listbox" id="${list}"><li role="option">${option}</li></ul>`;

  it("is never taken for another field's, and is known to be open", () => {
    // jsdom has no layout: everything counts as shown.
    const layout = vi
      .spyOn(HTMLElement.prototype, "offsetParent", "get")
      .mockReturnValue(document.body);
    document.body.innerHTML =
      field("country", "w9s81", true, "Hungary") +
      field("phoneType", "w9s88", true, "Mobile") +
      '<ul role="listbox"><li role="option">No owner</li></ul>';
    const options = [...document.querySelectorAll("[role=option]")];
    const read = (own: string) => options.map((o) => openLabel(o, own));
    expect(read('[data-fkit-id="phoneType"]')).toEqual([null, "Mobile", "No owner"]);
    expect(read('[data-fkit-id="country"]')).toEqual(["Hungary", null, "No owner"]);
    const [country] = document.querySelectorAll("button");
    expect(country && listStillOpen(country)).toBe(true);
    country?.setAttribute("aria-expanded", "false");
    expect(country && listStillOpen(country)).toBe(false);
    // Once closed, nothing is excluded: exactly the lookup as before.
    expect(read('[data-fkit-id="phoneType"]')[0]).toBe("Hungary");
    layout.mockRestore();
  });
});

describe("isWorkdayApply", () => {
  it("is true only on Workday's apply flow", () => {
    expect(
      isWorkdayApply(
        "https://lplfinancial.wd1.myworkdayjobs.com/en-US/External/job/Bangalore/Engineer_R1/apply/applyManually",
      ),
    ).toBe(true);
    expect(
      isWorkdayApply("https://wd5.myworkdaysite.com/recruiting/acme/x/job/1/apply"),
    ).toBe(true);
    expect(
      isWorkdayApply(
        "https://lplfinancial.wd1.myworkdayjobs.com/en-US/External/job/Bangalore/Engineer_R1",
      ),
    ).toBe(false);
    expect(isWorkdayApply("https://example.com/apply")).toBe(false);
  });
});

describe("Workday application pages belong to their job page", () => {
  it("matches the job saved with its Workday listing address", async () => {
    const { jobForAddress } = await import("../src/track/job-match");
    const item = {
      jobId: "j1",
      title: "Engineer",
      employer: "LPL",
      score: 80,
      jobUrl:
        "https://lplfinancial.wd1.myworkdayjobs.com/en-US/External/job/Bangalore/Engineer_R1",
      target: { status: "none" },
      plan: null,
    };
    expect(
      jobForAddress(
        "https://lplfinancial.wd1.myworkdayjobs.com/en-US/External/job/Bangalore/Engineer_R1/apply/applyManually",
        [item],
      ),
    ).toMatchObject({ how: "listing", item: { jobId: "j1" } });
    expect(
      jobForAddress(
        "https://lplfinancial.wd1.myworkdayjobs.com/en-US/External/job/Bangalore/Other_R2/apply",
        [item],
      ),
    ).toBeNull();
  });
});
