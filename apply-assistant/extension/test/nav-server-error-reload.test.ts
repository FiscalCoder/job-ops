import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * The job's link reached the CDN in front of the careers site, which answered with its own error
 * page ("504 Gateway Timeout ERROR · The request could not be satisfied"), a moment's failure that
 * says nothing about the posting. It was read once, put to Claude, called closed, and the job was
 * held. Such a page is now loaded again after a wait, a few times; one that stays goes on as before.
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

/** failing: how many loads (the first included) show the error page. */
const state = vi.hoisted(() => ({ loads: 1, failing: 1 }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      {
        mainFrame: () => ({
          childFrames: () => [],
          evaluate: async (fn: unknown) => (fn === readNavPage ? (state.loads <= state.failing ? ERROR_PAGE : POSTING) : null),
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

const { findForm, serverErrorOf } = await import("../src/autopilot/navigator");

const update = vi.fn(async (_tabId: number, props: { url?: string }) => {
  if (props.url) state.loads++;
  return {};
});

beforeEach(() => {
  vi.useFakeTimers();
  state.loads = 1;
  update.mockClear();
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: LINK, title: "ERROR: The request could not be satisfied" }),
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
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: vi.fn() },
    stopped: () => false,
    link: LINK,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(200_000);
  return { outcome: await found, navigate, events };
}

it("loads a CDN's 504 page again and reaches the posting's form, without Claude", async () => {
  state.failing = 1;
  const { outcome, navigate, events } = await run();
  expect(outcome).toMatchObject({ kind: "form", url: LINK });
  expect(navigate).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledWith(1, { url: LINK });
  expect(events).toContain('The site answered with its error page ("504 Gateway Timeout"): loading it again in 15s (1 of 3)');
});

it("an error page that stays is put to Claude as before, after three loads again", async () => {
  state.failing = Number.POSITIVE_INFINITY;
  const { outcome, navigate, events } = await run();
  expect(update).toHaveBeenCalledTimes(3);
  expect(navigate).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({ kind: "closed", reason: "Claude: An error page with no application elements." });
  expect(events).toContain('Still the site\'s error page ("504 Gateway Timeout") after 3 loads again');
});

it("is the server's error page only by its title or top, with no form, Apply or closed wording", () => {
  expect(serverErrorOf(ERROR_PAGE)).toBe("504 Gateway Timeout");
  expect(serverErrorOf(nav({ title: "502 Bad Gateway", text: "502 Bad Gateway nginx" }))).toBe("502 Bad Gateway");
  expect(serverErrorOf(nav({ title: "503 Service Temporarily Unavailable" }))).toBe("503 Service Temporarily Unavailable");
  expect(serverErrorOf(nav({ title: "Site Reliability Engineer", text: `${"Keep our services up. ".repeat(20)} No 504 Gateway Timeout on our watch.` }))).toBeNull();
  expect(serverErrorOf({ ...ERROR_PAGE, apply: [{ ref: "e1", text: "Apply now" }] })).toBeNull();
  expect(serverErrorOf({ ...ERROR_PAGE, form: true })).toBeNull();
  expect(serverErrorOf(nav({ title: "Backend Engineer", text: "Backend Engineer. Gateway services team." }))).toBeNull();
});
