import { beforeEach, expect, it, vi } from "vitest";

// The tab opens at once; what each look finds is set by the test, in order.
const opened: Array<{ url: string; tabId?: number }> = [];
vi.mock("../src/fill/run-tab", async (original) => ({
  ...(await original<typeof import("../src/fill/run-tab")>()),
  openForm: async (url: string, tabId?: number) => {
    opened.push({ url, ...(tabId === undefined ? {} : { tabId }) });
    return { id: 7 };
  },
}));
type Look = { kind: string; tabId: number; url: string; reason?: string; unreachable?: boolean };
const looks: Look[] = [];
const looked: string[] = [];
vi.mock("../src/autopilot/navigator", async (original) => ({
  ...(await original<typeof import("../src/autopilot/navigator")>()),
  findForm: async (_tabId: number, deps: { link: string }) => {
    looked.push(deps.link);
    return looks.shift() ?? { kind: "stuck", tabId: 7, url: "", reason: "nothing more" };
  },
}));
vi.stubGlobal("chrome", {
  tabs: { remove: async () => {}, get: async () => ({ id: 7 }), update: async () => ({ id: 7 }) },
});

const { Autopilot } = await import("../src/autopilot/runner");
import type { AutopilotDeps } from "../src/autopilot/runner";
import type { QueueItem } from "../src/lib/api";

type Event = { kind: string; message: string; data?: Record<string, unknown> };

beforeEach(() => {
  opened.length = 0;
  looks.length = 0;
  looked.length = 0;
});

async function run(item: Partial<QueueItem>, ...found: Look[]) {
  looks.push(...found);
  const events: Event[] = [];
  const held: string[] = [];
  const filled: number[] = [];
  await new Autopilot({
    client: {
      jobCost: async () => ({ cost: 0 }),
      traceEvents: async (batch: Event[]) => void events.push(...batch),
      traceSnapshot: async () => ({}),
    },
    queue: async () => [
      { jobId: "j1", score: 80, title: "Engineer", employer: "Example", plan: null, target: { status: "none" }, ...item },
    ],
    fill: async (_item: QueueItem, tabId: number) => (filled.push(tabId), "submitted"),
    ask: async () => "skip",
    status: () => {},
    autoExpire: async () => true,
    unattended: {
      help: () => ({
        attempt: async (_run: string, _status: string, reason: string) => (held.push(reason), true),
        pass: async () => ({ kind: "clear" }),
      }),
      countStart: async () => 1,
      abandon: () => {},
    },
  } as unknown as AutopilotDeps)
    .run()
    .catch(() => {});
  return { events, held, filled };
}

const links = {
  applicationLink: "https://code.example.com/example-team/example-tool",
  jobUrl: "https://forum.example.org/item?id=42",
};

it("opens the job page when Claude finds nothing to apply with on the application link", async () => {
  const { held, filled, events } = await run(
    links,
    { kind: "stuck", tabId: 7, url: links.applicationLink, reason: "Claude: A source code repository, not a job posting." },
    { kind: "form", tabId: 7, url: links.jobUrl },
  );
  expect(looked).toEqual([links.applicationLink, links.jobUrl]);
  expect(opened).toEqual([{ url: links.applicationLink }, { url: links.jobUrl, tabId: 7 }]);
  expect(filled).toEqual([7]);
  expect(held).toEqual([]);
  expect(events.find((e) => e.message.startsWith("Nothing to apply with"))?.data).toEqual({
    link: links.applicationLink,
    jobUrl: links.jobUrl,
    reason: "Claude: A source code repository, not a job posting.",
  });
});

it("holds with the job page's reason when that one has nothing either", async () => {
  const { held } = await run(
    links,
    { kind: "closed", tabId: 7, url: links.applicationLink, reason: "Claude: The company's home page, no posting." },
    { kind: "stuck", tabId: 7, url: links.jobUrl, reason: "Claude: Applying is by email only." },
  );
  expect(looked).toEqual([links.applicationLink, links.jobUrl]);
  expect(held).toEqual(["Claude: Applying is by email only."]);
});

it("doesn't open the job page when the page itself said it's closed, or there's no other job page", async () => {
  await run(links, { kind: "closed", tabId: 7, url: links.applicationLink, reason: 'The page says "This job is closed"' });
  expect(looked).toEqual([links.applicationLink]);
  looked.length = 0;
  await run(
    { applicationLink: null, jobUrl: links.jobUrl },
    { kind: "stuck", tabId: 7, url: links.jobUrl, reason: "Claude: Applying is by email only." },
  );
  expect(looked).toEqual([links.jobUrl]);
  looked.length = 0;
  await run(links, { kind: "stuck", tabId: 7, url: "", reason: "Claude: offline", unreachable: true });
  expect(looked).toEqual([links.applicationLink]);
});
