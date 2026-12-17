import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";

/**
 * A Greenhouse posting on the company's own careers page, its form in a frame inside a closed
 * "Application" tab (or loaded by the page's Apply): the run fills the page as it is, so with the
 * form not on show it found no field and no Submit and held. Its Apply is now clicked once first.
 */

const seen: { jobId: string; checkOnly?: boolean; openApply?: boolean }[] = [];
vi.mock("../src/fill/controller", () => ({ openForm: async () => ({ id: 1 }) }));
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<object>()),
  findForm: (_tab: number, deps: { jobId: string; checkOnly?: boolean; openApply?: boolean }) => {
    seen.push({ jobId: deps.jobId, checkOnly: deps.checkOnly, openApply: deps.openApply });
    return Promise.resolve({ kind: "closed", tabId: 1, url: "", reason: "gone" });
  },
}));

import { applyBeforeRun } from "../src/autopilot/navigator";
import { Autopilot, JOB_LIMIT_MS } from "../src/autopilot/runner";
import type { AutopilotDeps } from "../src/autopilot/runner";

const LINK = "https://careers.acme.example/acme/job?gh_jid=1234";
const page = (over: Partial<NavPage> = {}): NavPage => ({
  url: LINK,
  title: "Backend Developer | Acme",
  closed: null,
  form: false,
  login: false,
  apply: [{ ref: "0:e11", text: "Apply now" }, { ref: "0:e22", text: "Apply now" }],
  outline: "",
  text: "About the role · Application",
  fingerprint: "",
  embeds: [],
  ...over,
});
const greenhouse = { checkOnly: true, openApply: true, link: LINK };

describe("a known posting whose form is behind its Apply", () => {
  it("is opened by its Apply first when the form isn't on show", () => {
    expect(applyBeforeRun(page(), greenhouse, 0)).toBe(true);
  });

  it("is handed to the run as before when the form is on show, after the first click, or with nothing to click", () => {
    expect(applyBeforeRun(page({ form: true }), greenhouse, 0)).toBe(false);
    expect(applyBeforeRun(page(), greenhouse, 1)).toBe(false);
    expect(applyBeforeRun(page({ apply: [] }), greenhouse, 0)).toBe(false);
  });

  it("never clicks on a page the link redirected to, a sign-in or a closed posting", () => {
    expect(applyBeforeRun(page({ url: "https://careers.acme.example/jobs" }), greenhouse, 0)).toBe(false);
    expect(applyBeforeRun(page({ login: true }), greenhouse, 0)).toBe(false);
    expect(applyBeforeRun(page({ closed: "no longer accepting applications" }), greenhouse, 0)).toBe(false);
  });

  it("only for a run that fills the page as it is: Ashby's and Lever's open their own form", () => {
    expect(applyBeforeRun(page(), { checkOnly: true, link: LINK }, 0)).toBe(false);
    expect(applyBeforeRun(page(), { openApply: true, link: LINK }, 0)).toBe(false);
  });
});

describe("autopilot asks for it", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("on Greenhouse postings only", async () => {
    const job = (jobId: string, target: object) => ({
      jobId, score: 90, jobUrl: `https://careers.example.com/${jobId}`, title: jobId, employer: jobId,
      applicationLink: `https://careers.example.com/${jobId}/apply`, plan: null, target,
    });
    const run = new Autopilot({
      client: { jobCost: async () => ({ cost: 0 }), traceEvents: async () => ({}), traceSnapshot: async () => ({}) },
      queue: async () => [
        job("gh", { status: "planned", ats: "greenhouse", postingUrl: LINK }),
        job("ashby", { status: "planned", ats: "ashby", postingUrl: "https://jobs.board.example/acme/1" }),
        job("other", { status: "none" }),
      ],
      fill: async () => "submitted",
      ask: async () => "skip",
      status: () => {},
      autoExpire: async () => false,
      unattended: {
        help: () => ({ attempt: async () => true, pass: async () => ({ kind: "clear" }) }),
        countStart: async () => 1,
        abandon: () => {},
      },
    } as unknown as AutopilotDeps).run();
    await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS + 60_000);
    await run;
    expect(seen.map(({ jobId, openApply }) => [jobId, openApply])).toEqual([
      ["gh", true],
      ["ashby", false],
      ["other", false],
    ]);
  });
});
