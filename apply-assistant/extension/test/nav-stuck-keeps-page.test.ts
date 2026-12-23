import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";
import { captureDom } from "../src/trace/dom";

/**
 * A single-page careers site opened from the job's link showed only its header's home link: no
 * job text, no Apply. Claude said the page was blank and may not have loaded, and the job was held
 * with nothing of the page kept, so whether the site was slow or the posting gone couldn't be told.
 * Held on Claude's "stuck", the page's HTML and the tab's picture are now kept; a page that draws
 * while it's watched still goes on to its form, and keeps nothing.
 */

const POSTING = "https://jobs.example.com/careersite/requisition/7";
const FORM = "https://jobs.example.com/careersite/requisition/7/apply";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: POSTING,
  title: "Careers",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "e1 | link |  | https://jobs.example.com/",
  text: "",
  fingerprint: "blank",
  embeds: [],
  ...over,
});

/** drawAt: when (fake ms) the posting's text and Apply appear; Infinity: never. */
const state = vi.hoisted(() => ({ url: "", drawAt: 0 }));

const frame = (read: NavPage, goes?: string) => ({
  childFrames: () => [],
  evaluate: async (fn: unknown) =>
    fn === readNavPage
      ? read
      : fn === captureDom
        ? { html: '<html><body><header><a href="/">Home</a></header><main></main></body></html>', url: state.url }
        : { text: "Apply Now", href: "" },
  click: async () => {
    if (goes) state.url = goes;
  },
});

function pageNow() {
  if (state.url === FORM) return frame(nav({ url: FORM, form: true, fields: 3, fingerprint: "form" }));
  return Date.now() >= state.drawAt
    ? frame(
        nav({
          apply: [{ ref: "e2", text: "Apply Now" }],
          outline: "e1 | link |  | https://jobs.example.com/\ne2 | button | Apply Now",
          text: "Backend Engineer. About the job",
          fingerprint: "drawn",
        }),
        FORM,
      )
    : frame(nav());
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

const { findForm } = await import("../src/autopilot/navigator");

beforeEach(() => {
  vi.useFakeTimers();
  state.url = POSTING;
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

async function run() {
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Page is blank; it may not have loaded.", cost: 0, spent: 0 }));
  const kept: { reason: string; html?: string | null; url?: string | null; screenshot?: string | null }[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: POSTING,
    trace: {
      event: () => undefined,
      snapshot: vi.fn(async (reason: string, capture: () => Promise<object>) => void kept.push({ reason, ...(await capture()) })),
    },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  return { outcome: await found, kept };
}

it("keeps the page and its picture when Claude is stuck on a blank page that stays blank", async () => {
  state.drawAt = Number.POSITIVE_INFINITY;
  const { outcome, kept } = await run();
  expect(outcome).toMatchObject({ kind: "stuck", url: POSTING, reason: "Claude: Page is blank; it may not have loaded." });
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ reason: "Claude stuck: Page is blank; it may not have loaded.", url: POSTING, screenshot: "SHOT" });
  expect(kept[0]?.html).toContain("<main></main>");
});

it("keeps nothing and reaches the form when the blank page draws while it's watched", async () => {
  state.drawAt = Date.now() + 6_000;
  const { outcome, kept } = await run();
  expect(outcome).toMatchObject({ kind: "form", url: FORM });
  expect(kept).toEqual([]);
});
