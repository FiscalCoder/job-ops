import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A single-page careers site: the posting's "Apply now" changes the address to /apply by script
 * (the tab never shows loading) and draws the form a few seconds later, a spinner till then. The
 * page was read at once and Claude, seeing only the spinner, called it stuck, so the job was held.
 * When Claude is stuck on a page with nothing to click, it's watched a little longer and read again
 * once it changed; a page that stays the same is held as before.
 */

const POSTING = "https://acme.careers.example/acme/1234";
const APPLY = "https://acme.careers.example/acme/1234/apply";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: POSTING,
  title: "Acme careers",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: "",
  embeds: [],
  ...over,
});

/** drawAt: when (fake ms) the apply page's form appears; Infinity: never. */
const state = vi.hoisted(() => ({ url: "", drawAt: 0 }));

const frame = (read: NavPage, goes?: string) => ({
  childFrames: () => [],
  evaluate: async (fn: unknown) => (fn === readNavPage ? read : { text: "Apply now", href: "" }),
  click: async () => {
    if (goes) state.url = goes;
  },
});

function pageNow() {
  if (state.url === POSTING)
    return frame(nav({ apply: [{ ref: "e1", text: "Apply now" }], text: "Backend Developer", fingerprint: "posting" }), APPLY);
  return Date.now() >= state.drawAt
    ? frame(nav({ url: APPLY, form: true, fields: 3, fingerprint: "form" }))
    : frame(nav({ url: APPLY, text: "Open application", fingerprint: "spinner" }));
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
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Only a loading spinner.", cost: 0, spent: 0 }));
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

it("reads the page again when Claude is stuck on a page still drawing, and reaches its form", async () => {
  state.drawAt = Date.now() + 9_000;
  const { outcome, navigate, events } = await run();
  expect(outcome).toMatchObject({ kind: "form", url: APPLY });
  expect(navigate).toHaveBeenCalledOnce();
  expect(events).toContain("Claude was stuck on a page with nothing to click; it changed after 7.5s, so it's read again");
});

it("still holds when Claude is stuck and the page stays the same", async () => {
  state.drawAt = Number.POSITIVE_INFINITY;
  const { outcome, navigate, events } = await run();
  expect(outcome).toMatchObject({ kind: "stuck", url: APPLY, reason: "Claude: Only a loading spinner." });
  expect(navigate).toHaveBeenCalledOnce();
  expect(events).toContain("Claude was stuck on a page with nothing to click; it stayed the same for 10s");
});
