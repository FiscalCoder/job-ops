// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://careers.example.com/us/en/job/EX1/Software-Engineer"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readNavPage } from "../src/autopilot/nav-page";

/**
 * A hosted careers site's posting page has its Apply buttons, a job alert box ("Enter Email
 * address") and a box that emails the job to someone ("Your name", "Recipient Email"). Name and
 * email together read as the application form, so Apply was never clicked and the run held on the
 * job alert's empty email. Those boxes now count as the posting's own: Apply is clicked first, and
 * only once every Apply was tried does the page count as the form, as before.
 */

const POSTING = "https://careers.example.com/us/en/job/EX1/Software-Engineer";
const FORM = "https://careers.example.com/us/en/apply?jobSeqNo=EX1";

const SHARE_BOX = `<section><h2>Email this job</h2>
    <label for="email-job-name">Your name</label><input id="email-job-name" name="email-job-name" required>
    <label for="email-job-email">Recipient Email</label><input id="email-job-email" name="email-job-email">
    <button type="button">Send</button></section>`;
const ALERT_BOX = `<section><h2>Get notified for similar jobs</h2>
    <label for="notifiedEmail">Enter Email address (Required)</label><input id="notifiedEmail" name="notifiedEmail" required>
    <label><input type="checkbox" required> I have read and agree to the Privacy policy *</label></section>`;
const posting = (applyWorks: boolean) => `<header><nav><a href="https://careers.example.com/us/en">Careers</a></nav></header>
  <main><h1>Software Engineer</h1>
    <button type="button" id="interested" aria-label="I'm interested">I'm interested</button>
    <button type="button" id="apply" aria-label="Apply Now" data-works="${applyWorks}">Apply Now</button>
    <p>Build things with a friendly team.</p>${SHARE_BOX}${ALERT_BOX}</main>`;
const APPLICATION = `<main><h1>Apply: Software Engineer</h1>
    <label for="firstName">First name</label><input id="firstName" name="firstName">
    <label for="lastName">Last name</label><input id="lastName" name="lastName">
    <label for="email">Email</label><input id="email" name="email" type="email">
    <label for="resume">Resume</label><input id="resume" type="file">
    <button type="button">Next</button></main>`;

const state = vi.hoisted(() => ({ clicked: [] as string[] }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => {
  const frame = {
    childFrames: () => [],
    evaluate: async (fn: unknown, ...args: unknown[]) =>
      typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined,
    click: async (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      state.clicked.push(el?.textContent ?? "");
      el?.click();
    },
  };
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => frame,
          url: () => location.href,
          screenshot: async () => "SHOT",
          emulateFocusedPage: async () => undefined,
          on: () => undefined,
        },
      ],
      disconnect: async () => undefined,
    }),
    ExtensionTransport: { connectTab: async () => ({}) },
  };
});
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

const showPosting = (applyWorks: boolean) => {
  history.replaceState(null, "", POSTING);
  document.title = "Software Engineer | Example Careers";
  document.body.innerHTML = posting(applyWorks);
  document.getElementById("apply")?.addEventListener("click", () => {
    if (!applyWorks) return;
    history.replaceState(null, "", FORM);
    document.body.innerHTML = APPLICATION;
  });
};

const run = async () => {
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Nothing to click.", cost: 0, spent: 0 }));
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: POSTING,
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: vi.fn(async () => undefined) },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return { outcome: await found, navigate, events };
};

beforeEach(() => {
  vi.useFakeTimers();
  state.clicked = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: location.href, title: document.title }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a posting page whose only fields are its share and job alert boxes", () => {
  it("reads as the form only through those boxes", () => {
    showPosting(true);
    expect(readNavPage()).toMatchObject({ form: true, widgetsOnly: true });
  });

  it("an application form is still the form, also with a share box beside it", () => {
    history.replaceState(null, "", FORM);
    document.body.innerHTML = APPLICATION;
    expect(readNavPage()).toMatchObject({ form: true, widgetsOnly: false });
    document.body.innerHTML = APPLICATION.replace('<input id="resume" type="file">', "") + SHARE_BOX;
    expect(readNavPage()).toMatchObject({ form: true, widgetsOnly: false });
    // Its own job alert checkbox and an Apply that sends it: still the form, never clicked first.
    document.body.innerHTML = `<form>${APPLICATION.replace('<input id="resume" type="file">', "")
      .replace("<button type=\"button\">Next</button>", '<label><input type="checkbox" name="jobAlertOptIn"> Send me job alerts</label><button>Apply</button>')}</form>`;
    expect(readNavPage()).toMatchObject({ form: true, widgetsOnly: false });
  });

  it("clicks Apply first and finds the application behind it", async () => {
    showPosting(true);
    const { outcome, navigate, events } = await run();
    expect(outcome).toMatchObject({ kind: "form", url: FORM });
    expect(state.clicked).toContain("Apply Now");
    expect(navigate).not.toHaveBeenCalled();
    expect(events.some((e) => e.includes("posting's own boxes"))).toBe(true);
  });

  it("once every Apply was tried and nothing moved, the page is the form as before", async () => {
    showPosting(false);
    const { outcome, navigate } = await run();
    expect(outcome).toMatchObject({ kind: "form", url: POSTING });
    expect(state.clicked).toEqual(["I'm interested", "Apply Now"]);
    expect(navigate).not.toHaveBeenCalled();
  });
});
