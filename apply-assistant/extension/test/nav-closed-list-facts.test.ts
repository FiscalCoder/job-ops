// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.example.com/openings"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigateRequest } from "../src/lib/api";

/**
 * A job's link (a board's redirect) landed on the company's general openings list, and Claude
 * called the posting closed in words of its own ("redirected to a general list"). The job was held
 * and nothing showed whether the list had this job on it or was still drawing. Now one event says
 * what the page listed (its clickables, its text, this job's title among them) and its snapshot is
 * kept; the hold stays as it was.
 */

const LINK = "https://go.example.net/go/full-stack-developer-abc123?src=web";
const LIST = "https://www.example.com/openings";
const ROLES = ["Full Stack Developer", "Data Analyst", "Sales Lead"];

const openings = `<header><nav><a href="https://www.example.com/">Home</a></nav></header>
  <main><h1>Openings</h1>
    <ul>${ROLES.map((r, i) => `<li><a class="role" href="https://www.example.com/openings/${i + 1}">${r}</a> <span>Remote</span></li>`).join("")}</ul>
  </main>`;

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => {
  const frame = {
    childFrames: () => [],
    url: () => location.href,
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

const { findForm, closedPageFacts } = await import("../src/autopilot/navigator");

const WHY = "The job link redirected to the general openings list, not the specific posting, so the posting was likely taken down.";
const claude = vi.fn(async (_jobId: string, _request: NavigateRequest) => ({
  action: "closed" as const,
  ref: "",
  why: WHY,
  cost: 0,
  spent: 0,
}));

const look = async (title?: string) => {
  const events: { message: string; data?: Record<string, unknown> }[] = [];
  const snapshot = vi.fn(async () => undefined);
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate: claude },
    jobId: "job-1",
    link: LINK,
    trace: {
      event: (_kind: string, message: string, extra?: { data?: Record<string, unknown> }) =>
        events.push({ message, ...(extra?.data ? { data: extra.data } : {}) }),
      snapshot,
    },
    stopped: () => false,
    ...(title ? { forJob: { title, employer: "Example Co", location: null } } : {}),
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  const facts = events.find((e) => e.message.startsWith("Claude called it closed in words the page doesn't show"));
  return { outcome: await found, facts, snapshot };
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
  history.replaceState(null, "", LIST);
  document.title = "Openings | Example";
  document.body.innerHTML = openings;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Claude calls the list a redirected link landed on closed", () => {
  it("records that this job's title was among the list's links, keeps the page, and holds as before", async () => {
    const { outcome, facts, snapshot } = await look("Full Stack Developer");
    expect(claude).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "closed", url: LIST, reason: `Claude: ${WHY}` });
    expect(facts?.message).toContain("on the page the job's link redirected to");
    expect(facts?.message).toContain('"Full Stack Developer" in 1 of them');
    expect(facts?.data).toMatchObject({
      url: LIST,
      redirected: true,
      title: "Full Stack Developer",
      titleInText: true,
      matching: [expect.stringContaining("Full Stack Developer")],
      why: WHY,
    });
    expect(facts?.data?.clickables).toBeGreaterThanOrEqual(4);
    expect(snapshot).toHaveBeenCalledWith(expect.stringContaining("Claude closed:"), expect.any(Function));
  });

  it("records that the list doesn't show this job", async () => {
    const { outcome, facts } = await look("Platform Engineer");
    expect(outcome).toMatchObject({ kind: "closed", reason: `Claude: ${WHY}` });
    expect(facts?.message).toContain('"Platform Engineer" in 0 of them');
    expect(facts?.data).toMatchObject({ redirected: true, titleInText: false, matching: [] });
  });

  it("says so when no job title was given", async () => {
    const { facts } = await look();
    expect(facts?.message).toContain("no job title to look for");
    expect(facts?.data).toMatchObject({ title: null, titleInText: null, matching: [] });
  });
});

describe("closedPageFacts", () => {
  it("matches the title among the outline's link texts, whatever their case and punctuation", () => {
    const facts = closedPageFacts(
      {
        url: LIST,
        outline: "e1 | link | Home | https://www.example.com/\ne2 | link | Full-Stack developer (Remote) | https://www.example.com/openings/1",
        text: "Openings Full-Stack developer (Remote)",
      },
      { title: "Full Stack Developer", employer: "Example Co", location: null },
      false,
    );
    expect(facts).toMatchObject({ redirected: false, clickables: 2, titleInText: true });
    expect(facts.matching).toEqual(["e2 | link | Full-Stack developer (Remote) | https://www.example.com/openings/1"]);
  });
});
