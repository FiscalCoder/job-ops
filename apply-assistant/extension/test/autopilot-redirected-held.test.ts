import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * A Greenhouse posting whose link redirected to a page with nothing on it, where no form was found
 * either (`elsewhere`): held with the reason, never started as a form run. A known system's posting
 * that wasn't redirected still goes to its run as before, whatever the check found.
 */

vi.mock("../src/fill/controller", () => ({ openForm: async () => ({ id: 1 }) }));
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<object>()),
  findForm: (_tab: number, { jobId }: { jobId: string }) =>
    Promise.resolve(
      jobId === "home"
        ? { kind: "stuck", tabId: 1, url: "https://www.acme.example/?gh_jid=1", reason: "Claude: No form here.", elsewhere: true }
        : { kind: "stuck", tabId: 1, url: "https://boards.greenhouse.example/acme/jobs/2", reason: "Claude: Not sure." },
    ),
}));

import { Autopilot } from "../src/autopilot/runner";
import type { AutopilotDeps } from "../src/autopilot/runner";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const job = (jobId: string) => ({
  jobId,
  score: 90,
  jobUrl: `https://careers.example.com/${jobId}`,
  title: jobId,
  employer: jobId,
  applicationLink: null,
  plan: null,
  target: { status: "planned", ats: "greenhouse", postingUrl: `https://boards.greenhouse.example/acme/jobs/${jobId}` },
});

it("holds a redirected posting with nothing on it; a posting that wasn't redirected is filled as before", async () => {
  const reasons = new Map<string, string>();
  const filled: string[] = [];
  const run = new Autopilot({
    client: { jobCost: async () => ({ cost: 0 }), traceEvents: async () => ({}), traceSnapshot: async () => ({}) },
    queue: async () => [job("home"), job("posting")],
    fill: async (item: { jobId: string }) => (filled.push(item.jobId), "submitted"),
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => false,
    unattended: {
      help: (jobId: string) => ({
        attempt: async (_run: string, status: string, reason = "") => (reasons.set(jobId, `${status}: ${reason}`), true),
        pass: async () => ({ kind: "clear" }),
      }),
      countStart: async () => 1,
      abandon: vi.fn(),
    },
  } as unknown as AutopilotDeps).run();
  await vi.advanceTimersByTimeAsync(60_000);
  await run;
  expect(filled).toEqual(["posting"]);
  expect(reasons.get("home")).toBe("held: Claude: No form here.");
});
