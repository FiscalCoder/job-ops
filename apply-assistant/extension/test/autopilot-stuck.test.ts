import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Finding the form never comes back for the first job (whatever it's stuck on).
vi.mock("../src/fill/controller", () => ({
  openForm: async (url: string) => {
    if (url.endsWith("/broken")) throw new Error("tab gone");
    return { id: 1 };
  },
}));
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<object>()),
  findForm: (_tab: number, { jobId }: { jobId: string }) =>
    jobId === "stuck" ? new Promise(() => {}) : Promise.resolve({ kind: "stuck", tabId: 1, url: "", reason: "no form" }),
}));

import { Autopilot, JOB_LIMIT_MS } from "../src/autopilot/runner";
import type { AutopilotDeps } from "../src/autopilot/runner";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const job = (jobId: string) => ({ jobId, score: 90, jobUrl: `https://careers.example.com/${jobId}`, title: jobId, employer: jobId, applicationLink: null, plan: null, target: { status: "none" } });

it("a job that stops responding is held and the next ones still run", async () => {
  const held: string[] = [];
  const abandon = vi.fn();
  const run = new Autopilot({
    client: { jobCost: async () => ({ cost: 0 }), traceEvents: async () => ({}), traceSnapshot: async () => ({}) },
    queue: async () => ["stuck", "diedTwice", "broken", "next"].map(job),
    fill: async () => "submitted",
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => false,
    unattended: {
      help: (jobId: string) => ({
        attempt: async (_run: string, status: string, reason = "") => (held.push(`${jobId} ${status}: ${reason}`), true),
        pass: async () => ({ kind: "clear" }),
      }),
      countStart: async (jobId: string) => (jobId === "diedTwice" ? 3 : 1),
      abandon,
    },
  } as unknown as AutopilotDeps).run();
  await vi.advanceTimersByTimeAsync(JOB_LIMIT_MS + 60_000);
  await run;
  expect(held).toEqual([
    "stuck held: It stopped responding",
    "diedTwice held: Autopilot stopped working twice on this job",
    "broken held: Something went wrong: tab gone",
    "next held: no form",
  ]);
  expect(abandon).toHaveBeenCalledOnce();
});
