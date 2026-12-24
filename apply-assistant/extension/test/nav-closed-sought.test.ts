// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://careers.example.com/global/en/job/EX1234/Backend-Engineer"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED, CLOSED_ELSEWHERE, MISSING, readNavPage, SOUGHT_GONE } from "../src/autopilot/nav-page";

/**
 * A hosted careers platform shows, at a removed posting's own address, "The job you are searching
 * for is not available." with its header, a job search and similar jobs. The plain-code reader
 * didn't know that wording, so the page went to Claude, whose "closed" verdict is only held. It now
 * counts as the page's own words, so the job expires like any closed posting.
 */

const POSTING = "https://careers.example.com/global/en/job/EX1234/Backend-Engineer";

const NOT_AVAILABLE = `<header><nav><a href="https://careers.example.com/">Example Careers</a>
    <a href="https://careers.example.com/search">Search Jobs</a><a href="https://careers.example.com/login">Sign in</a></nav></header>
  <main><div class="job-not-available"><h1>The job you are searching for is not available.</h1>
    <p>Search for other jobs below.</p><input type="search" aria-label="Search by keyword"><button>Search</button></div>
    <section><h2>Similar Jobs</h2><a href="https://careers.example.com/job/1">Data Engineer</a></section></main>`;

const state = vi.hoisted(() => ({ clicks: 0 }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", async () => {
  const { readNavPage: read } = await import("../src/autopilot/nav-page");
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => ({
            childFrames: () => [],
            evaluate: async (fn: unknown) => (fn === read ? read() : { text: "", href: "" }),
            click: async () => void state.clicks++,
          }),
          url: () => POSTING,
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

const { findForm, PAGE_SAYS } = await import("../src/autopilot/navigator");

beforeEach(() => {
  state.clicks = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: POSTING, title: "" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a removed posting worded as the job you're searching for", () => {
  it("the page saying the job you are searching for is not available is closed", () => {
    document.title = "Search Jobs | Example Careers";
    document.body.innerHTML = NOT_AVAILABLE;
    const page = readNavPage();
    expect(page.closed).toBe("job you are searching for is not available");
    expect(page.apply).toEqual([]);
  });

  it("expires in the page's own words without asking Claude", async () => {
    document.title = "Search Jobs | Example Careers";
    document.body.innerHTML = NOT_AVAILABLE;
    const navigate = vi.fn(async () => ({ action: "closed", ref: "", why: "The posting is no longer listed.", cost: 0, spent: 0 }));
    const outcome = await findForm(1, {
      client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
      jobId: "job-1",
      link: POSTING,
      trace: { event: () => undefined, snapshot: vi.fn(async () => undefined) },
      stopped: () => false,
    } as unknown as Parameters<typeof findForm>[1]);
    expect(navigate).not.toHaveBeenCalled();
    expect(state.clicks).toBe(0);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "job you are searching for is not available"` });
  });

  it("known wording still comes first", () => {
    document.title = "Careers";
    document.body.innerHTML = `<h1>This job is no longer available</h1><p>The job you are searching for is not available.</p>`;
    expect(readNavPage().closed).toBe("job is no longer available");
  });

  it("only near the top, like the other closed wording", () => {
    document.title = "Backend Engineer | Example Careers";
    document.body.innerHTML = `<h1>Backend Engineer</h1><button>Apply now</button><p>${"We build things. ".repeat(100)}</p>
      <p>If the job you are looking for is not available, write to us.</p>`;
    expect(readNavPage().closed).toBeNull();
  });

  it("wording", () => {
    for (const text of [
      "The job you are searching for is not available.",
      "Sorry, the position you're looking for is no longer active",
      "The posting you are looking for is unavailable",
      "The job you’re looking for does not exist",
      "The role that you are searching for was not available",
    ])
      expect(SOUGHT_GONE.test(text), text).toBe(true);
    for (const text of [
      "Find the job you are looking for",
      "The job you are searching for is available in 3 locations",
      "Not finding the role you are looking for? Join our talent community",
      "Search for jobs. Results not available yet",
    ])
      expect(SOUGHT_GONE.test(text), text).toBe(false);
    // Not already known: this is the fallback for what the other wording misses.
    for (const known of [CLOSED, MISSING, CLOSED_ELSEWHERE])
      expect(known.test("The job you are searching for is not available."), String(known)).toBe(false);
  });
});
