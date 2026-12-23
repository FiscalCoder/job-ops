import { afterEach, describe, expect, it, vi } from "vitest";
import { captureDom } from "../src/trace/dom";

/**
 * A job held as "The link is broken (404 Page not found)" left nothing but its tab's title: the
 * navigator decides on the title before it reads the page, and keeps no page. Whether the posting
 * was removed, the page was still drawing itself, or the link went elsewhere couldn't be told.
 * The hold stays as it is; it now first records where the tab ended, what the page says, and the
 * page itself.
 */

const LINK = "https://careers.acme.example/en-us/job-detail/1234/software-engineer";
const LANDED = "https://careers.acme.example/en-us/not-found";
const HTML = "<html><body><h1>Page not found</h1><p>The job you are looking for is no longer available.</p></body></html>";

const tab = vi.hoisted(() => ({ page: null as unknown, connected: 0, disconnected: 0 }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => {
    tab.connected++;
    return { pages: async () => [tab.page], disconnect: async () => void tab.disconnected++ };
  },
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

afterEach(() => {
  vi.unstubAllGlobals();
  tab.connected = 0;
  tab.disconnected = 0;
});

const main = {
  url: () => LANDED,
  childFrames: () => [],
  evaluate: async (fn: unknown) => (fn === captureDom ? { html: HTML, url: LANDED, title: "", trimmed: false } : null),
};
const fakePage = {
  mainFrame: () => main,
  url: () => LANDED,
  screenshot: async () => "SHOT",
  emulateFocusedPage: async () => undefined,
  on: () => undefined,
  evaluate: async () => "Page not found The job you are looking for is no longer available.",
};

async function opened(title: string) {
  tab.page = fakePage;
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: LANDED, title, status: "complete" }),
      query: async () => [],
      update: async () => ({}),
    },
  });
  const kept: { reason: string; html?: string | null; url?: string | null; screenshot?: string | null }[] = [];
  const trace = {
    event: vi.fn(),
    snapshot: vi.fn(async (reason: string, capture: () => Promise<object>) => void kept.push({ reason, ...(await capture()) })),
  };
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
    link: LINK,
    passWall: async () => ({ kind: "none" }),
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, kept, trace };
}

describe("a link held as broken by its tab's title", () => {
  it("is still held, after recording where the tab ended, what the page says, and the page itself", async () => {
    const { outcome, kept, trace } = await opened("404 Page not found");
    expect(outcome).toMatchObject({ kind: "closed", reason: "The link is broken (404 Page not found)" });
    const seen = trace.event.mock.calls.find(([kind, message]) => kind === "navigate" && /broken/i.test(String(message)));
    expect(seen).toBeDefined();
    expect(seen?.[2]).toMatchObject({
      data: {
        url: LANDED,
        link: LINK,
        redirected: true,
        title: "404 Page not found",
        text: expect.stringContaining("no longer available"),
      },
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.reason).toBe("broken link: 404 Page not found");
    expect(kept[0]?.html).toContain("no longer available");
    expect(kept[0]?.screenshot).toBe("SHOT");
    expect(tab.disconnected).toBe(tab.connected);
  });

  it("records the title and address even when the page can't be read", async () => {
    tab.page = null;
    const trace = { event: vi.fn(), snapshot: vi.fn() };
    vi.stubGlobal("chrome", {
      tabs: { get: async () => ({ id: 1, url: LANDED, title: "Page Not Found", status: "complete" }), query: async () => [], update: async () => ({}) },
    });
    const outcome = await findForm(1, {
      client: { recipes: async () => [], recordRecipe: async () => ({}) },
      jobId: "job-1",
      trace,
      stopped: () => false,
      link: LANDED,
    } as unknown as Parameters<typeof findForm>[1]);
    expect(outcome).toMatchObject({ kind: "closed", reason: "The link is broken (Page Not Found)" });
    const seen = trace.event.mock.calls.find(([kind, message]) => kind === "navigate" && /broken/i.test(String(message)));
    expect(seen?.[2]).toMatchObject({ data: { url: LANDED, link: LANDED, redirected: false, title: "Page Not Found", text: null } });
    expect(trace.snapshot).not.toHaveBeenCalled();
  });
});
