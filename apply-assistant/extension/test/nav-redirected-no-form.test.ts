// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.acme.example/?gh_jid=4242"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A Greenhouse posting whose link now redirects to the company's home page (the posting's id left
 * in its query, so it isn't a bare home page): no form, no Apply. A known system's posting was only
 * checked for being closed, so this page was handed to the run as "the form" and started as a form
 * run. Now a page the link redirected to with nothing on it is looked at like any other job's page.
 */

const LINK = "https://boards.greenhouse.example/acme/jobs/4242";
const state = vi.hoisted(() => ({ url: "https://www.acme.example/?gh_jid=4242", clicks: 0 }));

const HOME = `<header><nav><a href="https://www.acme.example/products">Products</a>
    <a href="https://www.acme.example/about">About us</a><a href="https://www.acme.example/blog">Blog</a></nav></header>
  <main><h1>Software for every team</h1><p>We build tools that help teams ship.</p>
    <a href="https://www.acme.example/demo">Book a demo</a></main>`;

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", async () => {
  const { readNavPage: read } = await import("../src/autopilot/nav-page");
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => ({
            childFrames: () => [],
            evaluate: async (fn: unknown) => (fn === read ? read() : { text: "", href: "" }),
            click: async () => void state.clicks++,
          }),
          url: () => state.url,
          screenshot: async () => "SHOT",
          emulateFocusedPage: async () => undefined,
          on: () => undefined,
        },
      ],
      disconnect: async () => undefined,
    }),
    ExtensionTransport: { connectTab: async () => ({}) },
  };
});
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

type Event = { kind: string; message: string; data?: Record<string, unknown> };

const run = async (answer: { action: string; why: string }, over: Record<string, unknown> = {}) => {
  const navigate = vi.fn(async () => ({ ref: "", cost: 0, spent: 0, ...answer }));
  const events: Event[] = [];
  // Claude stuck on a page with nothing to click: it's watched for still drawing (waits, faked).
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const looking = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: LINK,
    checkOnly: true,
    openApply: true,
    trace: {
      event: (kind: string, message: string, extra?: { data?: Record<string, unknown> }) =>
        void events.push({ kind, message, ...(extra?.data ? { data: extra.data } : {}) }),
      snapshot: vi.fn(async () => undefined),
    },
    stopped: () => false,
    ...over,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  const outcome = await looking;
  vi.useRealTimers();
  return { outcome, navigate, events };
};

beforeEach(() => {
  state.clicks = 0;
  state.url = "https://www.acme.example/?gh_jid=4242";
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: state.url, title: "Acme" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
  document.title = "Acme · Software for every team";
  document.body.innerHTML = HOME;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a known system's posting whose link redirected to a page with no form and no Apply", () => {
  it("isn't handed to the run as the form: Claude looks, and its closed answer holds it", async () => {
    const { outcome, navigate, events } = await run({
      action: "closed",
      why: "The job's link landed on the company's home page; no posting or application form.",
    });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "closed", reason: expect.stringMatching(/^Claude: /) });
    expect(events.some((e) => e.kind === "navigate" && /redirected/.test(e.message) && /no form/.test(e.message))).toBe(
      true,
    );
  });

  it("Claude stuck there: marked as looked at elsewhere, so the run doesn't fill it", async () => {
    const { outcome } = await run({ action: "stuck", why: "No application form or Apply button on this page." });
    expect(outcome).toMatchObject({ kind: "stuck", elsewhere: true });
  });

  it("Claude finds the form there: handed to the run as before", async () => {
    const { outcome } = await run({ action: "form", why: "The application form is on this page." });
    expect(outcome).toMatchObject({ kind: "form" });
  });

  it("the posting's own page, not redirected, is handed to the run without Claude as before", async () => {
    const { outcome, navigate } = await run({ action: "stuck", why: "unused" }, { link: state.url });
    expect(navigate).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: "form" });
  });

  it("a redirected page with an Apply, or a job not on a known system, is read as before", async () => {
    document.body.innerHTML = `${HOME}<button>Apply now</button>`;
    const withApply = await run({ action: "stuck", why: "unused" });
    expect(withApply.navigate).not.toHaveBeenCalled();
    expect(withApply.outcome).toMatchObject({ kind: "form" });
    document.body.innerHTML = HOME;
    const other = await run({ action: "stuck", why: "Nothing here." }, { checkOnly: false, openApply: false });
    expect(other.outcome).toMatchObject({ kind: "stuck", reason: "Claude: Nothing here." });
    expect(other.outcome).not.toHaveProperty("elsewhere");
  });
});
