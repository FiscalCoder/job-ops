import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A careers system's CDN answered every load with its "504 Gateway Timeout" page, for days and on
 * every employer's site built on it, while it had worked the day before. Whether the site was down
 * for everyone or turned only this browser away wasn't recorded. When the error page stays after
 * every load again, its event now carries the page's status, how long the server took to answer and
 * the cookies sent there, counted only; the hold itself is unchanged.
 */

const LINK = "https://careers.acme.example/jobs/4242/job?utm_source=board";

const ERROR_PAGE: NavPage = {
  url: LINK,
  title: "ERROR: The request could not be satisfied",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "504 Gateway Timeout ERROR The request could not be satisfied. We can't connect to the server for this app or website at this time.",
  fingerprint: "error",
  embeds: [],
};

const COOKIES = [
  { name: "session", value: "s3cr3t-value", domain: ".acme.example" },
  { name: "lang", value: "en", domain: "careers.acme.example" },
];
const state = vi.hoisted(() => ({ readable: true }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      {
        mainFrame: () => ({
          childFrames: () => [],
          evaluate: async (fn: unknown) => (fn === readNavPage ? ERROR_PAGE : null),
        }),
        evaluate: async () => {
          if (!state.readable) throw new Error("Target closed");
          return { status: 504, waitMs: 10012, loadMs: 10140 };
        },
        cookies: async () => {
          if (!state.readable) throw new Error("Target closed");
          return COOKIES;
        },
        url: () => LINK,
        screenshot: async () => "SHOT",
        emulateFocusedPage: async () => undefined,
        on: () => undefined,
      },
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
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: LINK, title: "Acme careers" }),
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
  const events: { message: string; data?: Record<string, unknown> }[] = [];
  const navigate = vi.fn(async () => ({ action: "closed", ref: "", why: "An error page with no application elements.", cost: 0, spent: 0 }));
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace: {
      event: (_kind: string, message: string, extra?: { data?: Record<string, unknown> }) => events.push({ message, data: extra?.data }),
      snapshot: vi.fn(),
    },
    stopped: () => false,
    link: LINK,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(200_000);
  const outcome = await found;
  return { outcome, stayed: events.find((e) => e.message.startsWith("Still the site's error page")) };
}

it("an error page that stayed is recorded with its status, the server's wait and the cookies sent, counted only", async () => {
  state.readable = true;
  const { outcome, stayed } = await run();
  expect(stayed?.data).toMatchObject({
    url: LINK,
    error: "504 Gateway Timeout",
    facts: { status: 504, waitMs: 10012, loadMs: 10140, cookies: { count: 2, bytes: 25, largest: 19, shared: 1 } },
  });
  expect(JSON.stringify(stayed?.data)).not.toContain("s3cr3t-value");
  expect(JSON.stringify(stayed?.data)).not.toContain("session");
  // The hold is as before.
  expect(outcome).toMatchObject({ kind: "closed", serverError: "504 Gateway Timeout" });
});

it("what can't be read is null, and the hold is the same", async () => {
  state.readable = false;
  const { outcome, stayed } = await run();
  expect(stayed?.data).toMatchObject({ facts: { status: null, waitMs: null, loadMs: null, cookies: null } });
  expect(outcome).toMatchObject({ kind: "closed", serverError: "504 Gateway Timeout" });
});
