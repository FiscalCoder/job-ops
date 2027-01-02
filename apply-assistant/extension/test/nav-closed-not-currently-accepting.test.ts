// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://jobs.example.com/job/Example-City-Backend-Engineer/123456/?feedId=1"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED, CLOSED_ELSEWHERE, MISSING, NOT_ACCEPTING, PAGE_GONE, readNavPage, SOUGHT_GONE } from "../src/autopilot/nav-page";

/**
 * A job board's link opens the posting's own address on a hosted careers site, which keeps the
 * page (search box, alerts, footer) but shows only "This position is not currently accepting
 * applications." where the job was. Plain code knew "not accepting applications" but not with
 * "currently", so the page went to Claude, whose "closed" verdict quoting it passed no known
 * wording either and was only held. It now counts as the page's own words, so the job expires.
 */

const POSTING = "https://jobs.example.com/job/Example-City-Backend-Engineer/123456/?feedId=1";
const LINK = "https://board.example.org/viewjob?jk=abc";

const TAKEN_DOWN = `<div id="header"><a href="#content">Skip to main content</a><a href="#">View Profile</a></div>
  <div id="content"><form name="keywordsearch"><input type="text" name="q" aria-label="Search by Keyword">
    <input type="submit" value="Search Jobs"></form><button>Create Alert</button>
    <div class="jobDisplay"><div class="jobTitle"></div>
      <div class="job"><p><strong>This position is not currently accepting applications.</strong></p></div></div></div>
  <div id="footer"><a href="https://jobs.example.com/search">Search Jobs</a><a href="https://example.com/">Careers</a></div>`;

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

describe("a posting that is not currently accepting applications", () => {
  it("is closed in the page's words", () => {
    document.title = "Backend Engineer Job Details | Example Corp";
    document.body.innerHTML = TAKEN_DOWN;
    const page = readNavPage();
    expect(page.closed).toBe("not currently accepting applications");
    expect(page.apply).toEqual([]);
  });

  it("expires in the page's own words without asking Claude", async () => {
    document.title = "Backend Engineer Job Details | Example Corp";
    document.body.innerHTML = TAKEN_DOWN;
    const { outcome, navigate } = await run('Page says "This position is not currently accepting applications."');
    expect(navigate).not.toHaveBeenCalled();
    expect(state.clicks).toBe(0);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "not currently accepting applications"` });
  });

  it("Claude's quote of it, below the top, is the page's own words too", async () => {
    document.title = "Example Careers";
    const menu = Array.from({ length: 60 }, (_, i) => `<a href="https://jobs.example.com/j/${i}">Open role number ${i} in engineering</a>`);
    document.body.innerHTML = `<header><nav>${menu.join(" ")}</nav></header><main><p>This position is not currently accepting applications.</p></main>`;
    expect(readNavPage().closed).toBeNull();
    const { outcome, navigate } = await run('Page says "This position is not currently accepting applications."');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "This position is not currently accepting applications"` });
  });

  it("known wording still comes first", () => {
    document.title = "Careers";
    document.body.innerHTML = `<h1>This job is no longer available</h1><p>This position is not currently accepting applications.</p>`;
    expect(readNavPage().closed).toBe("job is no longer available");
  });

  it("only near the top, like the other closed wording", () => {
    document.title = "Backend Engineer | Example Careers";
    document.body.innerHTML = `<h1>Backend Engineer</h1><button>Apply now</button><p>${"We build things. ".repeat(100)}</p>
      <p>Our other team is not currently accepting applications.</p>`;
    expect(readNavPage().closed).toBeNull();
  });

  it("an open posting refusing one way of applying stays open", () => {
    document.title = "Backend Engineer | Example Careers";
    document.body.innerHTML = `<h1>Backend Engineer</h1><p>We are not currently accepting applications from agencies.</p><button>Apply now</button>`;
    const page = readNavPage();
    expect(page.closed).toBeNull();
    expect(page.apply.map((a) => a.text)).toEqual(["Apply now"]);
  });

  it("wording", () => {
    for (const text of [
      "This position is not currently accepting applications.",
      "This job isn't currently accepting applications",
      "We are currently not accepting new applications for this role.",
      "The requisition is not presently accepting applicants.",
      "This role is not currently accepting applications at this time.",
      "This opening isn’t currently accepting applications.".replace(/[‘’]/g, "'"),
    ])
      expect(NOT_ACCEPTING.test(text), text).toBe(true);
    for (const text of [
      "This position is not yet accepting applications.",
      "We are not currently accepting applications by email; please apply online.",
      "We are not currently accepting applications from recruitment agencies.",
      "We are currently accepting applications.",
      "Now accepting applications!",
    ])
      expect(NOT_ACCEPTING.test(text), text).toBe(false);
    // Not already known: this is the fallback for what the other wording misses.
    for (const known of [CLOSED, MISSING, CLOSED_ELSEWHERE, SOUGHT_GONE, PAGE_GONE])
      expect(known.test("This position is not currently accepting applications."), String(known)).toBe(false);
  });
});
