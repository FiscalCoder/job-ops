// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://careers.example.com/en/example/123456/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED, CLOSED_ELSEWHERE, MISSING, PAGE_GONE, readNavPage, SOUGHT_GONE } from "../src/autopilot/nav-page";

/**
 * A job board's link redirects to the posting's own address on the company's careers site, which
 * answers with its "not found" page: "Not found" and "The page you are looking for does not exist."
 * Plain code knew "doesn't exist" but not "does not exist", so the page went to Claude, whose
 * "closed" verdict quoting it passed no known wording either and was only held. It now counts as
 * the page's own words, so the job expires like any closed posting.
 */

const POSTING = "https://careers.example.com/en/example/123456/";
const LINK = "https://jobs.example.org/v2/job?id=abc";

const NOT_FOUND = `<header><nav><a href="https://careers.example.com/">Example Careers</a>
    <a href="https://careers.example.com/en/search">Search jobs</a></nav></header>
  <main><h1>Not found</h1><p>The page you are looking for does not exist.</p>
    <a href="https://careers.example.com/">Go to the home page</a></main>`;

const state = vi.hoisted(() => ({ clicks: 0 }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", async () => {
  const { readNavPage: read, findQuotesOnPage: find } = await import("../src/autopilot/nav-page");
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => ({
            childFrames: () => [],
            evaluate: async (fn: unknown, ...args: unknown[]) =>
              fn === read ? read() : fn === find ? find(args[0] as string[]) : { text: "", href: "" },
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

const run = async (why: string) => {
  const navigate = vi.fn(async () => ({ action: "closed", ref: "", why, cost: 0, spent: 0 }));
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: LINK,
    trace: { event: () => undefined, snapshot: vi.fn(async () => undefined) },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, navigate };
};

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

describe("the posting's address answering with the site's not-found page", () => {
  it("the page you are looking for does not exist is closed", () => {
    document.title = "Example Careers";
    document.body.innerHTML = NOT_FOUND;
    const page = readNavPage();
    expect(page.closed).toBe("page you are looking for does not exist");
    expect(page.apply).toEqual([]);
  });

  it("expires in the page's own words without asking Claude", async () => {
    document.title = "Example Careers";
    document.body.innerHTML = NOT_FOUND;
    const { outcome, navigate } = await run("Page says the posting is gone.");
    expect(navigate).not.toHaveBeenCalled();
    expect(state.clicks).toBe(0);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "page you are looking for does not exist"` });
  });

  it("Claude's quote of it, below the top, is the page's own words too", async () => {
    document.title = "Example Careers";
    const menu = Array.from({ length: 60 }, (_, i) => `<a href="https://careers.example.com/j/${i}">Open role number ${i} in engineering</a>`);
    document.body.innerHTML = `<header><nav>${menu.join(" ")}</nav></header><main><p>The page you are looking for does not exist.</p></main>`;
    expect(readNavPage().closed).toBeNull();
    const { outcome, navigate } = await run('Page says "The page you are looking for does not exist." The posting is gone.');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "The page you are looking for does not exist"` });
  });

  it("known wording still comes first", () => {
    document.title = "Careers";
    document.body.innerHTML = `<h1>This job is no longer available</h1><p>The page you are looking for does not exist.</p>`;
    expect(readNavPage().closed).toBe("job is no longer available");
  });

  it("only near the top, like the other closed wording", () => {
    document.title = "Backend Engineer | Example Careers";
    document.body.innerHTML = `<h1>Backend Engineer</h1><button>Apply now</button><p>${"We build things. ".repeat(100)}</p>
      <p>If the page you are looking for does not exist, write to us.</p>`;
    expect(readNavPage().closed).toBeNull();
  });

  it("wording", () => {
    for (const text of [
      "The page you are looking for does not exist.",
      "Sorry, the page you're searching for no longer exists",
      "The page that you are looking for could not be found",
      "The page you’re looking for can't be found",
    ])
      expect(PAGE_GONE.test(text), text).toBe(true);
    for (const text of [
      "Find the page you are looking for",
      "Not finding the page you are looking for? Search our jobs",
      "The page you are looking for exists in 3 languages",
      "This page does not store cookies",
    ])
      expect(PAGE_GONE.test(text), text).toBe(false);
    // Not already known: this is the fallback for what the other wording misses.
    for (const known of [CLOSED, MISSING, CLOSED_ELSEWHERE, SOUGHT_GONE])
      expect(known.test("The page you are looking for does not exist."), String(known)).toBe(false);
  });
});
