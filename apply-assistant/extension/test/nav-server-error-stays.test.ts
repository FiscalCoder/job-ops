import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * The job's link reached the CDN in front of the careers site, which kept answering with its own
 * error page ("504 Gateway Timeout ERROR · The request could not be satisfied") after every load
 * again. Claude is asked as before, and its answer comes back with the page's words, so the run can
 * hold it as a site that couldn't be reached instead of a posting that closed.
 */

const LINK = "https://careers.acme.example/jobs/4242/job?utm_source=board";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: LINK,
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

const ERROR_PAGE = nav({
  title: "ERROR: The request could not be satisfied",
  text: "504 Gateway Timeout ERROR The request could not be satisfied. We can't connect to the server for this app or website at this time.",
  fingerprint: "error",
});
const POSTING = nav({ title: "Backend Engineer", text: "Backend Engineer", form: true, fields: 4, fingerprint: "form" });
const BLANK = nav({ title: "Acme careers", text: "Acme careers. Nothing to see here.", fingerprint: "blank" });

/** failing: how many loads (the first included) show the error page; after: the page once it's gone. */
const state = vi.hoisted(() => ({ loads: 1, failing: 1, after: null as unknown }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      {
        mainFrame: () => ({
          childFrames: () => [],
          evaluate: async (fn: unknown) => (fn === readNavPage ? (state.loads <= state.failing ? ERROR_PAGE : state.after) : null),
        }),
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

const update = vi.fn(async (_tabId: number, props: { url?: string }) => {
  if (props.url) state.loads++;
  return {};
});

beforeEach(() => {
  vi.useFakeTimers();
  state.loads = 1;
  state.after = POSTING;
  update.mockClear();
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: LINK, title: "Acme careers" }),
      query: async () => [{ id: 1 }],
      update,
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run() {
  const navigate = vi.fn(async () => ({ action: "closed", ref: "", why: "An error page with no application elements.", cost: 0, spent: 0 }));
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace: { event: () => undefined, snapshot: vi.fn() },
    stopped: () => false,
    link: LINK,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(200_000);
  return { outcome: await found, navigate };
}

it("an error page still there after every load again comes back with its words and Claude's answer as before", async () => {
  state.failing = Number.POSITIVE_INFINITY;
  const { outcome, navigate } = await run();
  expect(update).toHaveBeenCalledTimes(3);
  expect(navigate).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({
    kind: "closed",
    reason: "Claude: An error page with no application elements.",
    serverError: "504 Gateway Timeout",
  });
});

it("isn't marked when a load again shows the posting, or when the page Claude calls closed isn't an error page", async () => {
  state.failing = 1;
  const reached = await run();
  expect(reached.outcome).toMatchObject({ kind: "form", url: LINK });
  expect(reached.outcome).not.toHaveProperty("serverError");

  // Gone after a load again, but what's there now is put to Claude: its answer alone, as before.
  state.loads = 1;
  state.after = BLANK;
  const blank = await run();
  expect(blank.navigate).toHaveBeenCalledOnce();
  expect(blank.outcome).toMatchObject({ kind: "closed", reason: "Claude: An error page with no application elements." });
  expect(blank.outcome).not.toHaveProperty("serverError");

  // Never an error page.
  state.loads = 1;
  state.failing = 0;
  update.mockClear();
  const plain = await run();
  expect(update).not.toHaveBeenCalled();
  expect(plain.outcome).not.toHaveProperty("serverError");
});
