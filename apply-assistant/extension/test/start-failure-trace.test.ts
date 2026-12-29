import { beforeEach, expect, it, vi } from "vitest";

/**
 * A run that never started was held as "The form couldn't be opened or read" with nothing in the
 * job's trace: some ways of failing (the form's tab gone before the run read it, the tab not
 * tracked or made active, another run still on screen) threw before any event, and the error was
 * only shown on screen. Each is now kept, with what the tab showed.
 */

let tab: Record<string, unknown> | null = null;
vi.stubGlobal("chrome", {
  tabs: {
    get: async (id: number) => {
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return { id, ...tab };
    },
  },
  webNavigation: { getFrame: async () => ({ url: "https://jobs.example.com/apply/1" }) },
});

const { traceNotStarted } = await import("../src/fill/start-failure");

type Event = { jobId: string; kind: string; message: string; data?: unknown };
let events: Event[] = [];
const api = {
  traceEvents: async (batch: readonly Event[]) => void events.push(...batch),
  traceSnapshot: async () => ({}),
};

beforeEach(() => {
  events = [];
  tab = null;
});

it("keeps why the run couldn't start, and that its tab was gone", async () => {
  await traceNotStarted(api, "j1", "No tab with id: 7.", 7);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ jobId: "j1", kind: "error" });
  expect(events[0]?.message).toBe("The run couldn't start: No tab with id: 7.");
  expect(events[0]?.data).toEqual({ tabId: 7, tab: { closed: true } });
});

it("keeps what the tab showed when it was still there", async () => {
  tab = { status: "complete", url: "https://jobs.example.com/apply/1", title: "Apply" };
  await traceNotStarted(api, "j2", "Tabs cannot be edited right now", 9);
  expect(events[0]?.message).toBe("The run couldn't start: Tabs cannot be edited right now");
  expect(events[0]?.data).toMatchObject({
    tabId: 9,
    tab: { closed: false, status: "complete", url: "https://jobs.example.com/apply/1", title: "Apply" },
  });
});

it("a run that opens its own tab keeps only why", async () => {
  await traceNotStarted(api, "j3", "Another run was still open");
  expect(events[0]?.data).toEqual({ tabId: null, tab: null });
});

it("never throws, even when the trace can't be sent", async () => {
  const down = { traceEvents: async () => Promise.reject(new Error("offline")), traceSnapshot: async () => ({}) };
  await expect(traceNotStarted(down, "j4", "boom", 7)).resolves.toBeUndefined();
});
