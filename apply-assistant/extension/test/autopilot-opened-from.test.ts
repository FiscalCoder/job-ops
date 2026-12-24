import { expect, it, vi } from "vitest";

// Opening the tab and looking at its page aren't what's tested: the tab opens at once and the
// page is a closed posting, so the job ends right after the "opened" event.
vi.mock("../src/fill/run-tab", async (original) => ({
  ...(await original<typeof import("../src/fill/run-tab")>()),
  openForm: async () => ({ id: 7 }),
}));
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<typeof import("../src/autopilot/navigator")>()),
  findForm: async () => ({ kind: "closed", tabId: 7, url: "https://www.example.com/", reason: "gone" }),
}));
vi.stubGlobal("chrome", {
  tabs: { remove: async () => {}, get: async () => ({ id: 7 }) },
});

const { Autopilot } = await import("../src/autopilot/runner");
import type { AutopilotDeps } from "../src/autopilot/runner";
import type { QueueItem } from "../src/lib/api";

type Event = { kind: string; message: string; data?: Record<string, unknown> };

async function openedEvent(item: Partial<QueueItem>): Promise<Event | undefined> {
  const events: Event[] = [];
  await new Autopilot({
    client: {
      jobCost: async () => ({ cost: 0 }),
      traceEvents: async (batch: Event[]) => void events.push(...batch),
      traceSnapshot: async () => ({}),
    },
    queue: async () => [
      { jobId: "j1", score: 80, title: "Engineer", employer: "Example", plan: null, target: { status: "none" }, ...item },
    ],
    fill: async () => "submitted",
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => true,
    unattended: {
      help: () => ({ attempt: async () => true, pass: async () => ({ kind: "clear" }) }),
      countStart: async () => 1,
      abandon: () => {},
    },
  } as unknown as AutopilotDeps)
    .run()
    .catch(() => {});
  return events.find((e) => e.kind === "autopilot");
}

it("records that it opened the job's application link, and the job page it didn't open", async () => {
  const opened = await openedEvent({
    applicationLink: "https://www.example.com",
    jobUrl: "https://jobs.example.org/listing/42",
  });
  expect(opened?.message).toBe("Autopilot opened https://www.example.com");
  expect(opened?.data).toEqual({
    link: "https://www.example.com",
    score: 80,
    from: "application link",
    jobUrl: "https://jobs.example.org/listing/42",
  });
});

it("records a job page opened for want of an application link, with nothing else", async () => {
  const opened = await openedEvent({ applicationLink: null, jobUrl: "https://jobs.example.org/listing/42" });
  expect(opened?.data).toEqual({ link: "https://jobs.example.org/listing/42", score: 80, from: "job page" });
});

it("records a known system's posting as the posting", async () => {
  const opened = await openedEvent({
    applicationLink: "https://www.example.com",
    jobUrl: "https://jobs.example.org/listing/42",
    target: { status: "matched", ats: "lever", postingUrl: "https://postings.example.com/1" },
  });
  expect(opened?.data).toEqual({ link: "https://postings.example.com/1", score: 80, from: "posting" });
});
