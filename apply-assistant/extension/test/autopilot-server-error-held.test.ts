import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { releaseHolds } from "../../server/src/tools/release-holds";

/**
 * The site's server kept answering with its error page after every load again: unattended, the job
 * is held as a site that couldn't be reached, so it's put back a day later on its own. Every other
 * hold keeps Claude's reason as before.
 */

vi.mock("../src/fill/controller", () => ({ openForm: async () => ({ id: 1 }) }));
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<object>()),
  findForm: (_tab: number, { jobId }: { jobId: string }) =>
    Promise.resolve(
      jobId === "cdn"
        ? { kind: "closed", tabId: 1, url: "", reason: "Claude: An error page.", serverError: "504 Gateway Timeout" }
        : jobId === "cdnLook"
          ? { kind: "stuck", tabId: 1, url: "", reason: "Claude: An error page.", serverError: "504 Gateway Timeout" }
          : { kind: "closed", tabId: 1, url: "", reason: "Claude: The posting is gone." },
    ),
}));

import { Autopilot } from "../src/autopilot/runner";
import type { AutopilotDeps } from "../src/autopilot/runner";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const job = (jobId: string) => ({ jobId, score: 90, jobUrl: `https://careers.example.com/${jobId}`, title: jobId, employer: jobId, applicationLink: null, plan: null, target: { status: "none" } });

async function held(jobs: readonly string[]): Promise<Map<string, string>> {
  const reasons = new Map<string, string>();
  const run = new Autopilot({
    client: { jobCost: async () => ({ cost: 0 }), traceEvents: async () => ({}), traceSnapshot: async () => ({}) },
    queue: async () => jobs.map(job),
    fill: async () => "submitted",
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => false,
    unattended: {
      help: (jobId: string) => ({
        // A look run (an emailed link of an application already sent) holds as before.
        looking: jobId === "cdnLook",
        attempt: async (_run: string, status: string, reason = "") => (reasons.set(jobId, `${status}: ${reason}`), true),
        pass: async () => ({ kind: "clear" }),
      }),
      countStart: async () => 1,
      abandon: vi.fn(),
    },
  } as unknown as AutopilotDeps).run();
  await vi.advanceTimersByTimeAsync(60_000);
  await run;
  return reasons;
}

it("holds a server error page that stayed as a site that couldn't be reached; other holds as before", async () => {
  const reasons = await held(["cdn", "gone", "cdnLook"]);
  expect(reasons.get("cdn")).toBe(
    `held: The site kept answering with its error page, so it couldn't be reached ("504 Gateway Timeout"). Claude: An error page.`,
  );
  expect(reasons.get("gone")).toBe("held: Claude: The posting is gone.");
  expect(reasons.get("cdnLook")).toBe("held: Claude: An error page.");
});

it("is put back a day later by release-holds, Claude's closed is not", async () => {
  const reasons = await held(["cdn", "gone"]);
  const db = new DatabaseSync(":memory:");
  db.exec(
    "create table apply_attempts (user_id text, job_id text, status text, reason text, updated_at text); create table trace_events (user_id text, job_id text, ts text, source text, kind text, message text)",
  );
  const add = db.prepare("insert into apply_attempts values ('u', ?, 'held', ?, '2026-12-01 08:00:00')");
  for (const [id, line] of reasons) add.run(id, line.replace(/^held: /, ""));
  const back = releaseHolds(db, { userId: "u", why: "what held it has passed", now: new Date("2026-12-02T09:00:00Z") });
  expect(back).toEqual(["cdn"]);
});
