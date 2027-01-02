import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openStore } from "../../server/src/store/db";
import { releaseHolds } from "../../server/src/tools/release-holds";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A careers site's posting showed its Apply; the click changed nothing and the site then said it
 * was currently unavailable (the same host was back hours later). Claude was stuck, and the job was
 * held for a person, never tried again. The site's own outage (its notice, an "Unplanned Outage"
 * page Claude called closed) is now held as a site that couldn't be reached, which release-holds
 * --temporary puts back a day later. Every other stuck or closed answer is held as before.
 */

const POSTING = "https://careers.example.com/sites/jobs/job/4242";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: POSTING,
  title: "Backend Engineer",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: "page",
  embeds: [],
  ...over,
});

const JOB_PAGE = nav({
  apply: [
    { ref: "e2", text: "APPLY NOW" },
    { ref: "e3", text: "APPLY NOW" },
  ],
  outline: "e1 | link |  | https://careers.example.com/\ne2 | button | APPLY NOW\ne3 | button | APPLY NOW",
  text: "Backend Engineer. About the job. APPLY NOW",
  fingerprint: "posting",
});
const OUTAGE_PAGE = nav({ title: "Unplanned Outage", text: "Unplanned Outage. The Cloud service is temporarily unavailable.", fingerprint: "outage" });

const state = vi.hoisted(() => ({ page: null as unknown, clicks: 0 }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      {
        mainFrame: () => ({
          childFrames: () => [],
          evaluate: async (fn: unknown) => (fn === readNavPage ? state.page : { text: "APPLY NOW", href: "" }),
          // The click does nothing: the page stays the same.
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
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm, SITE_DOWN_HELD } = await import("../src/autopilot/navigator");

beforeEach(() => {
  vi.useFakeTimers();
  state.clicks = 0;
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: POSTING, title: "" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run(page: NavPage, action: string, why: string) {
  state.page = page;
  const navigate = vi.fn(async () => ({ action, ref: "", why, cost: 0, spent: 0 }));
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: POSTING,
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: vi.fn(async () => undefined) },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return { outcome: await found, navigate, events };
}

it("the site says it's currently unavailable after Apply: held as a site that couldn't be reached", async () => {
  const why = "Page says the career site is currently unavailable. APPLY NOW already clicked with no change, and the posting isn't marked closed.";
  const { outcome, navigate, events } = await run(JOB_PAGE, "stuck", why);
  expect(state.clicks).toBe(1);
  expect(navigate).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({
    kind: "stuck",
    url: POSTING,
    reason: `${SITE_DOWN_HELD} ("career site is currently unavailable"). Claude: ${why}`,
  });
  expect(events).toContain('The site says it\'s down for now ("career site is currently unavailable"): held to be tried again a day later');
});

it("an outage page Claude calls closed is held the same way, not as closed", async () => {
  const { outcome } = await run(OUTAGE_PAGE, "closed", "No posting or apply element is available.");
  expect(outcome).toMatchObject({ kind: "stuck", reason: `${SITE_DOWN_HELD} ("Unplanned Outage"). Claude: No posting or apply element is available.` });
});

it("other sites' words for it count too (Workday's maintenance page, ADP's service error)", async () => {
  for (const text of [
    "Workday is currently unavailable. We are experiencing a service interruption.",
    "We are experiencing technical difficulties.",
    "Problem with the service. Please try again after sometime",
  ]) {
    const { outcome } = await run(nav({ title: "", text, fingerprint: text }), "closed", "The posting isn't shown.");
    expect(outcome).toMatchObject({ kind: "stuck", reason: expect.stringContaining(SITE_DOWN_HELD) });
  }
});

it("any other stuck or closed answer is held as before", async () => {
  const stuck = await run(JOB_PAGE, "stuck", "APPLY NOW already clicked with no change.");
  expect(stuck.outcome).toMatchObject({ kind: "stuck", reason: "Claude: APPLY NOW already clicked with no change." });
  const closed = await run(nav({ text: "This position is temporarily unavailable." }), "closed", "The posting was removed.");
  expect(closed.outcome).toMatchObject({ kind: "closed", reason: "Claude: The posting was removed." });
});

it("such a hold is put back a day later, by what puts back holds that pass by themselves", async () => {
  const { outcome } = await run(JOB_PAGE, "stuck", "Page says the career site is currently unavailable.");
  const reason = outcome.kind === "stuck" ? outcome.reason.slice(0, 500) : "";
  const db = openStore(":memory:");
  db.prepare("insert into apply_attempts (user_id, job_id, run_id, status, reason, updated_at) values ('u1', 'job-1', 'r', 'held', ?, '2026-12-20 04:40:30')").run(reason);
  expect(releaseHolds(db, { userId: "u1", why: "passed", now: new Date("2026-12-20T10:00:00Z") })).toEqual([]);
  expect(releaseHolds(db, { userId: "u1", why: "passed", now: new Date("2026-12-21T05:00:00Z") })).toEqual(["job-1"]);
});
