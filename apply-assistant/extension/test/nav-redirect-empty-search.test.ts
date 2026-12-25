import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A hosted careers site sent a removed posting's link to its job search, filtered by the
 * posting's id: "No results found.", no Apply, no closed wording. The page went to Claude, whose
 * "closed" verdict is only held. A job search that found nothing, reached by the job's link
 * before anything was clicked and still saying so a moment later, is now the page's own words:
 * the job expires like any closed posting. The same page at the link's own address, or a list
 * that draws its results while it's read again, still goes to Claude.
 */

const LINK = "https://careers.example.com/CompanyJobs/Job.aspx?j=ex12&s=Board";
const SEARCH = "https://jobs.example.com/exampleco/jobs/search?j=ex12&src=Board";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: SEARCH,
  title: "Search Jobs | Example Co Careers",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "e1 | link | Example Co | https://jobs.example.com/\ne2 | button | Search",
  text: "Example Co Jobs Search Jobs All locations Springfield Search No results found. Privacy",
  fingerprint: "empty",
  embeds: [],
  ...over,
});

/** url: where the tab is; listedAt: when (fake ms) the list draws its results; Infinity: never. */
const state = vi.hoisted(() => ({ url: "", listedAt: 0 }));

function pageNow() {
  const read =
    Date.now() >= state.listedAt
      ? nav({ url: state.url, text: "Example Co Jobs Search Jobs 1 job found Backend Engineer Springfield", fingerprint: "listed" })
      : nav({ url: state.url });
  return {
    childFrames: () => [],
    evaluate: async (fn: unknown) => (fn === readNavPage ? read : { text: "", href: "" }),
    click: async () => undefined,
  };
}

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      { mainFrame: () => pageNow(), url: () => state.url, screenshot: async () => "SHOT", emulateFocusedPage: async () => undefined, on: () => undefined },
    ],
    disconnect: async () => undefined,
  }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm, PAGE_SAYS } = await import("../src/autopilot/navigator");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: state.url, title: "" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run(at: string, listedAt: number) {
  state.url = at;
  state.listedAt = listedAt;
  const navigate = vi.fn(async () => ({ action: "closed", ref: "", why: "The job search shows no results.", cost: 0, spent: 0 }));
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: LINK,
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: async () => undefined },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  return { outcome: await found, navigate, events };
}

it("expires on the page's own words when the job's link redirected to a job search that found nothing", async () => {
  const { outcome, navigate, events } = await run(SEARCH, Number.POSITIVE_INFINITY);
  expect(outcome).toMatchObject({ kind: "closed", url: SEARCH });
  expect(outcome.kind === "closed" && outcome.reason).toBe(
    `${PAGE_SAYS} "No results found" on the job search the job's link redirected to`,
  );
  expect(navigate).not.toHaveBeenCalled();
  expect(events.some((e) => e.includes('job search that found nothing ("No results found")'))).toBe(true);
});

it("still asks Claude when the same page is at the job's own address", async () => {
  const { outcome, navigate } = await run(LINK, Number.POSITIVE_INFINITY);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(outcome).toMatchObject({ kind: "closed", reason: "Claude: The job search shows no results." });
});

it("still asks Claude when the list draws its results while it's read again", async () => {
  const { outcome, navigate, events } = await run(SEARCH, Date.now() + 1_000);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(outcome).toMatchObject({ kind: "closed", reason: "Claude: The job search shows no results." });
  expect(events.some((e) => e.includes('said "No results found", but not 2.5s later'))).toBe(true);
});
