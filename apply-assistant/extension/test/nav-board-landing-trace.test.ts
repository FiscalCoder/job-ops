import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A job board's click-through link that ended on another job board was held as "It leads to … a
 * job board" with nothing else: the navigator decides on the tab's address before any event, and
 * the held line has no data. Which board it was, and whether its address carried the employer's
 * own link, couldn't be told. The hold stays as it is; it now first records where the tab ended.
 */

const LINK = "https://clicks.example/api/v1/go/software-engineer-acme-abc123?src=web";
const BOARD = "https://jobs.board.example/jobs/view/123456/?utm_source=example";
const CARRIED =
  "https://jobs.board.example/jobs/view/externalApply/123456?url=https%3A%2F%2Fjobs.acme.example%2Fapply%2F1";

// The boards autopilot never opens are real companies; a made-up one stands in for them here.
vi.mock("../../server/src/links", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../server/src/links")>();
  return {
    ...real,
    notOurs: (url: string) => URL.canParse(url) && new URL(url).hostname.endsWith("board.example"),
  };
});

const connected = vi.hoisted(() => ({ count: 0 }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => {
    connected.count++;
    return { pages: async () => [], disconnect: async () => undefined };
  },
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

afterEach(() => {
  vi.unstubAllGlobals();
  connected.count = 0;
});

const HELD = expect.stringContaining("a job board: not opened automatically");

async function landedOn(url: string) {
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url, title: "Software Engineer | Acme", status: "complete" }),
      query: async () => [],
      update: async () => ({}),
    },
  });
  const trace = { event: vi.fn(), snapshot: vi.fn() };
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
    link: LINK,
  } as unknown as Parameters<typeof findForm>[1]);
  const seen = trace.event.mock.calls.find(([kind, message]) => kind === "navigate" && /job board/i.test(String(message)));
  return { outcome, seen };
}

describe("a link that ends on a job board", () => {
  it("is still held, after recording the board's address, the job's link and the tab's title", async () => {
    const { outcome, seen } = await landedOn(BOARD);
    expect(outcome).toMatchObject({ kind: "stuck", url: BOARD, reason: HELD });
    expect(seen?.[1]).toContain("jobs.board.example");
    expect(seen?.[2]).toMatchObject({
      data: { url: BOARD, link: LINK, host: "jobs.board.example", title: "Software Engineer | Acme", hop: 0, carried: null },
    });
    expect(connected.count).toBe(0);
  });

  it("records the employer's link the board's address carries", async () => {
    const { outcome, seen } = await landedOn(CARRIED);
    expect(outcome).toMatchObject({ kind: "stuck", reason: HELD });
    expect(seen?.[2]).toMatchObject({ data: { url: CARRIED, carried: "https://jobs.acme.example/apply/1" } });
  });
});
