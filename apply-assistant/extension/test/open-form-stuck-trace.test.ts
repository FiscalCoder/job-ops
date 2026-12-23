import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A posting whose tab never finishes: still on its way to another address, or closed by Chrome
// (a download). Which one it was is only known from what the tab showed when it was given up on.
let tabNow: (() => Promise<object>) | null = null;
vi.stubGlobal("chrome", {
  tabs: {
    create: async () => ({ id: 7, status: "loading" }),
    get: async () => (tabNow ? tabNow() : Promise.reject(new Error("No tab with id: 7"))),
    onUpdated: { addListener: () => {}, removeListener: () => {} },
  },
  webNavigation: { getFrame: async () => ({ url: "https://careers.example.com/jobs/1" }) },
});

const { openForm, stuckTabOf } = await import("../src/fill/run-tab");
const { Autopilot } = await import("../src/autopilot/runner");
import type { AutopilotDeps } from "../src/autopilot/runner";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  tabNow = null;
});

const LINK = "https://careers.example.com/jobs/1";
const onItsWay = async () => ({ id: 7, status: "loading", url: LINK, pendingUrl: "https://slow.example.com/apply", title: "Jobs" });

it("a posting that took too long keeps what its tab showed: on its way elsewhere, or closed", async () => {
  tabNow = onItsWay;
  const late = openForm(LINK).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(31_000);
  const error = await late;
  expect(String(error)).toMatch(/took too long to load/);
  expect(stuckTabOf(error)).toEqual({
    closed: false,
    status: "loading",
    url: LINK,
    pendingUrl: "https://slow.example.com/apply",
    shown: LINK,
    title: "Jobs",
  });

  tabNow = null;
  const gone = openForm(LINK).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(31_000);
  expect(stuckTabOf(await gone)).toEqual({ closed: true });
  expect(stuckTabOf(new Error("other"))).toBeUndefined();
});

it("a job whose posting never loads records the link and its tab before it's held", async () => {
  tabNow = onItsWay;
  const events: { kind: string; message: string; data?: unknown }[] = [];
  const held: string[] = [];
  const run = new Autopilot({
    client: {
      jobCost: async () => ({ cost: 0 }),
      traceEvents: async (batch: typeof events) => void events.push(...batch),
      traceSnapshot: async () => ({}),
    },
    queue: async () => [
      { jobId: "slow", score: 90, jobUrl: LINK, title: "Engineer", employer: "Example", applicationLink: null, plan: null, target: { status: "none" } },
    ],
    fill: async () => "submitted",
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => false,
    unattended: {
      help: () => ({
        attempt: async (_run: string, status: string, reason = "") => (held.push(`${status}: ${reason}`), true),
        pass: async () => ({ kind: "clear" }),
      }),
      countStart: async () => 1,
      abandon: () => {},
    },
  } as unknown as AutopilotDeps).run();
  await vi.advanceTimersByTimeAsync(40_000);
  await run;
  expect(held).toEqual(["held: Something went wrong: The posting took too long to load"]);
  const opened = events.find((e) => e.kind === "error" && e.message.includes(LINK));
  expect(opened?.message).toBe(`Couldn't open ${LINK}: The posting took too long to load`);
  expect(opened?.data).toEqual({
    link: LINK,
    tab: { closed: false, status: "loading", url: LINK, pendingUrl: "https://slow.example.com/apply", shown: LINK, title: "Jobs" },
  });
});
