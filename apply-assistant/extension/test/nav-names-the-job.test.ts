// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.example.com/pages/careers"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigateRequest, QueueItem } from "../src/lib/api";

/**
 * A job's link was the company's home page; its Career link led to a careers page listing
 * several roles, none worded "Apply". Claude was asked what to click without being told which job
 * this was, said it couldn't choose, and the job was held. The job the queue holds (title,
 * employer, place) now goes with each question, so the role that is this job is clicked.
 */

const LIST = "https://www.example.com/pages/careers";
const FORM = "https://www.example.com/jobs/2/apply";
const ROLES = ["Data Analyst", "Backend Engineer", "Sales Lead"];

const careers = `<header><nav><a href="https://www.example.com/">Home</a></nav></header>
  <main><h1>Build something that lasts, and a career you're proud of.</h1>
    <label for="q">Search roles, teams and cities</label><input id="q" type="search">
    <label for="where">Location</label><select id="where"><option>All locations</option><option>Pune</option></select>
    <ul>${ROLES.map((r, i) => `<li><a class="role" href="https://www.example.com/jobs/${i + 1}">${r}</a> <span>Pune</span></li>`).join("")}</ul>
  </main>`;
const APPLICATION = `<main><h1>Apply: Backend Engineer</h1>
    <label for="firstName">First name</label><input id="firstName" name="firstName">
    <label for="lastName">Last name</label><input id="lastName" name="lastName">
    <label for="email">Email</label><input id="email" name="email" type="email">
    <label for="resume">Resume</label><input id="resume" type="file">
    <button type="button">Next</button></main>`;

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => {
  const frame = {
    childFrames: () => [],
    evaluate: async (fn: unknown, ...args: unknown[]) =>
      typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined,
    click: async (selector: string) => document.querySelector<HTMLElement>(selector)?.click(),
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
vi.mock("../src/fill/controller", () => ({
  waitForTabSettled: async () => undefined,
  openForm: async () => ({ id: 1 }),
}));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));
// The real findForm, watched: the runner's test below sees what it was given.
vi.mock("../src/autopilot/navigator", async (original) => {
  const real = await original<typeof import("../src/autopilot/navigator")>();
  return { ...real, findForm: vi.fn(real.findForm) };
});

const { findForm } = await import("../src/autopilot/navigator");
const { Autopilot } = await import("../src/autopilot/runner");
type AutopilotDeps = import("../src/autopilot/runner").AutopilotDeps;

const showCareers = () => {
  history.replaceState(null, "", LIST);
  document.title = "Careers | Example";
  document.body.innerHTML = careers;
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a.role"))
    a.addEventListener("click", (e) => {
      e.preventDefault();
      if (a.textContent !== "Backend Engineer") return;
      history.replaceState(null, "", FORM);
      document.body.innerHTML = APPLICATION;
    });
};

/** Claude as seen on that page: it picks the role named by the job, else it's stuck. */
const claude = vi.fn(async (_jobId: string, request: NavigateRequest) => {
  const line = request.forJob
    ? request.outline.split("\n").find((l) => l.includes(`| ${request.forJob?.title} |`))
    : undefined;
  return line
    ? { action: "click" as const, ref: line.split(" | ")[0] ?? "", why: "The role that is this job.", cost: 0, spent: 0 }
    : { action: "stuck" as const, ref: "", why: "A careers page listing 3 roles; the job is unknown.", cost: 0, spent: 0 };
});

const look = async (forJob?: NavigateRequest["forJob"]) => {
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate: claude },
    jobId: "job-1",
    link: LIST,
    trace: { event: () => undefined, snapshot: vi.fn(async () => undefined) },
    stopped: () => false,
    ...(forJob ? { forJob } : {}),
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return found;
};

beforeEach(() => {
  vi.useFakeTimers();
  claude.mockClear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: location.href, title: document.title }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
      remove: async () => undefined,
    },
  });
  showCareers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a careers page listing several roles", () => {
  it("tells Claude the job looked for, so its role is clicked and the form found", async () => {
    const outcome = await look({ title: "Backend Engineer", employer: "Example Co", location: "Pune" });
    expect(claude.mock.calls[0]?.[1].forJob).toEqual({ title: "Backend Engineer", employer: "Example Co", location: "Pune" });
    expect(outcome).toMatchObject({ kind: "form", url: FORM });
  });

  it("asks as before when no job is given", async () => {
    const outcome = await look();
    expect(claude.mock.calls[0]?.[1]).not.toHaveProperty("forJob");
    expect(outcome).toMatchObject({ kind: "stuck", reason: expect.stringContaining("the job is unknown") });
  });

  it("autopilot gives the queued job's title, employer and place to the search for its form", async () => {
    const given: unknown[] = [];
    vi.mocked(findForm).mockImplementationOnce(async (tabId, deps) => {
      given.push(deps.forJob);
      return { kind: "closed", tabId, url: LIST, reason: "gone" };
    });
    const item: QueueItem = {
      jobId: "j1",
      score: 80,
      title: "Backend Engineer",
      employer: "Example Co",
      location: "Pune",
      applicationLink: "https://www.example.com",
      plan: null,
      target: { status: "none" },
    };
    vi.useRealTimers();
    await new Autopilot({
      client: {
        jobCost: async () => ({ cost: 0 }),
        traceEvents: async () => undefined,
        traceSnapshot: async () => ({}),
      },
      queue: async () => [item],
      fill: async () => "submitted",
      ask: async () => "skip",
      status: () => {},
      autoExpire: async () => true,
      unattended: {
        help: () => ({ attempt: async () => true, pass: async () => ({ kind: "clear" }) }),
        countStart: async () => 1,
        abandon: () => {},
      },
    } as unknown as AutopilotDeps)
      .run()
      .catch(() => {});
    expect(given).toEqual([{ title: "Backend Engineer", employer: "Example Co", location: "Pune" }]);
  });
});
