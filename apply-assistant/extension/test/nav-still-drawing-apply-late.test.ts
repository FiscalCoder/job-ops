import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A single-page careers site whose posting is drawn faded under a spinner while it loads: the job's
 * link moves to the posting's address by script, its long description is already on the page, and
 * only its Apply button is missing. Claude, seeing the spinner, is stuck. When loading ends, Apply
 * appears, but the page's text (cut at 3,000 characters) keeps its length and its first words, so
 * the fingerprint stays the same: an Apply button, a form, a sign-in or a closed notice appearing
 * counts as the page having changed too.
 */

const POSTING = "https://acme.careers.example/en/sites/CX_1/job/1001";
const APPLY = "https://acme.careers.example/en/sites/CX_1/job/1001/apply/email";
/** The same as long as the text's first words and its (cut) length are the same. */
const SAME = `${POSTING}|0|3000|Skip to main content Acme Careers Search Jobs Sign In Senior Backend Engineer`;

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: POSTING,
  title: "Acme careers",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: SAME,
  embeds: [],
  ...over,
});

/** drawAt: when (fake ms) the posting's Apply appears; Infinity: never. */
const state = vi.hoisted(() => ({ url: "", drawAt: 0, appears: "apply" as "apply" | "closed" }));

const frame = (read: NavPage, goes?: string) => ({
  childFrames: () => [],
  evaluate: async (fn: unknown) => (fn === readNavPage ? read : { text: "Apply Now", href: "" }),
  click: async () => {
    if (goes) state.url = goes;
  },
});

function pageNow() {
  if (state.url === APPLY) return frame(nav({ url: APPLY, form: true, fields: 3, fingerprint: "form" }));
  if (Date.now() < state.drawAt) return frame(nav({ text: "Senior Backend Engineer Job Description" }));
  return state.appears === "closed"
    ? frame(nav({ closed: "This job is no longer available" }))
    : frame(nav({ apply: [{ ref: "e5", text: "Apply Now" }] }), APPLY);
}

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [{ mainFrame: () => pageNow(), url: () => state.url, screenshot: async () => "SHOT", emulateFocusedPage: async () => undefined, on: () => undefined }],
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
  state.appears = "apply";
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
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Page is still loading (spinner).", cost: 0, spent: 0 }));
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: vi.fn() },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  return { outcome: await found, navigate, events };
}

it("reads the posting again once its Apply appears, though its cut text reads the same, and reaches the form", async () => {
  state.drawAt = Date.now() + 6_000;
  const { outcome, navigate, events } = await run();
  expect(outcome).toMatchObject({ kind: "form", url: APPLY });
  expect(navigate).toHaveBeenCalledOnce();
  expect(events).toContain("Claude was stuck on a page with nothing to click; it changed after 7.5s, so it's read again");
  expect(events.some((e) => e.startsWith('Clicked "Apply Now" (plain code)'))).toBe(true);
});

it("reads it again when the page says the posting is closed, though its cut text reads the same", async () => {
  state.drawAt = Date.now() + 6_000;
  state.appears = "closed";
  const { outcome, navigate } = await run();
  expect(outcome).toMatchObject({ kind: "closed", url: POSTING, reason: 'The page says "This job is no longer available"' });
  expect(navigate).toHaveBeenCalledOnce();
});

it("still holds when the spinner never goes and nothing appears", async () => {
  state.drawAt = Number.POSITIVE_INFINITY;
  const { outcome, navigate, events } = await run();
  expect(outcome).toMatchObject({ kind: "stuck", url: POSTING, reason: "Claude: Page is still loading (spinner)." });
  expect(navigate).toHaveBeenCalledOnce();
  expect(events).toContain("Claude was stuck on a page with nothing to click; it stayed the same for 10s");
});
