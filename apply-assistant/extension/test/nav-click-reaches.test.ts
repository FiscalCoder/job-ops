// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.example.com/careers/job/example-2"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A posting's two "Apply now" buttons changed nothing and Claude was stuck, a chat window on
 * show: the first click reached its button, the second never reached one. Whether a chat drawn
 * over the button took the click, a menu toggle didn't open its menu, or a click opened the chat
 * wasn't recorded. Now the "changed nothing" event also says what a click at the button's middle
 * reaches, its aria-expanded before and after, a toggle's menu items on show, and the frames on
 * show; the run goes on exactly as before.
 */

const POSTING = "https://www.example.com/careers/job/example-2";
const LONG = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}: we build friendly software for example customers.`).join(" ");

const state = vi.hoisted(() => ({ clicked: [] as string[], onTop: null as null | (() => Element | null) }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => {
  const frame = {
    childFrames: () => [],
    evaluate: async (fn: unknown, ...args: unknown[]) =>
      typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined,
    // A mouse click lands on whatever is on top of the element's middle.
    click: async (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      const hit = ((state.onTop ? state.onTop() : null) as HTMLElement | null) ?? el;
      state.clicked.push(hit?.tagName.toLowerCase() ?? "");
      hit?.click();
    },
  };
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => frame,
          url: () => location.href,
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

const showPosting = (kind: "covered by a chat" | "menu toggle") => {
  history.replaceState(null, "", POSTING);
  document.title = "Full Stack Developer | Example";
  const apply =
    kind === "menu toggle"
      ? `<div class="btn-group"><button type="button" id="apply" aria-label="Apply now" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false">Apply now</button>
         <ul class="dropdown-menu" style="display: none"><li><a href="https://www.example.com/careers/apply/example-2">Apply now</a></li><li><a href="https://www.example.com/careers/profile">Apply with profile</a></li></ul></div>`
      : `<button type="button" id="apply" aria-label="Apply now">Apply now</button>`;
  const chat = kind === "covered by a chat" ? `<iframe id="chat" title="Chat" style="position: fixed; right: 0; bottom: 0"></iframe>` : "";
  document.body.innerHTML = `<main><h1>Job Detail</h1>${apply}<p>${LONG}</p></main>${chat}`;
  state.onTop = () => document.getElementById(kind === "covered by a chat" ? "chat" : "apply");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => state.onTop?.() ?? null });
};

type Event = { readonly message: string; readonly data?: Record<string, unknown> };

const run = async () => {
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Apply now was already clicked and nothing changed.", cost: 0, spent: 0 }));
  const events: Event[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-2",
    link: POSTING,
    trace: { event: (_k: string, message: string, extra?: Omit<Event, "message">) => void events.push({ message, data: extra?.data }), snapshot: async () => undefined },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return { outcome: await found, navigate, events };
};

const changedNothing = (events: readonly Event[]) => events.filter((e) => /^"Apply now" changed nothing: /.test(e.message));

beforeEach(() => {
  vi.useFakeTimers();
  state.clicked = [];
  state.onTop = null;
  // Drawn as a 20 px box, except inside a closed menu (display: none), which draws nothing.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.closest("[style*='display: none']")
      ? ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 } as DOMRect)
      : ({ width: 20, height: 20, top: 10, left: 10, bottom: 30, right: 30 } as DOMRect);
  });
  const tabs = { get: async () => ({ id: 1, url: location.href, title: document.title }), query: async () => [{ id: 1 }], update: async () => ({}) };
  vi.stubGlobal("chrome", { tabs });
});
afterEach(() => {
  delete (document as unknown as Record<string, unknown>).elementFromPoint;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("what an Apply click that changed nothing reached", () => {
  it("says a chat frame drawn over the button took the click, and holds as before", async () => {
    showPosting("covered by a chat");
    const { outcome, navigate, events } = await run();
    expect(outcome).toMatchObject({ kind: "stuck", reason: "Claude: Apply now was already clicked and nothing changed." });
    expect(state.clicked).toEqual(["iframe"]);
    expect(navigate).toHaveBeenCalledTimes(1);
    const [event] = changedNothing(events);
    expect(event?.message).toContain("the click point reaches iframe (fixed)");
    expect(event?.message).toContain("1 frames on show (1 before)");
    expect(event?.message).not.toContain("aria-expanded");
    expect(event?.data?.after).toMatchObject({ reaches: "iframe (fixed)", framesShown: 1, expanded: null, menu: null });
  });

  it("says a menu toggle got the click and its menu didn't open", async () => {
    showPosting("menu toggle");
    const { outcome, events } = await run();
    expect(outcome).toMatchObject({ kind: "stuck" });
    expect(state.clicked).toEqual(["button"]);
    const [event] = changedNothing(events);
    expect(event?.message).toContain("the click point reaches itself");
    expect(event?.message).toContain("aria-expanded false → false");
    expect(event?.message).toContain("its menu: 0 of 2 items on show, 0 with a link");
    expect(event?.message).toContain("0 frames on show (0 before)");
    expect(event?.data?.after).toMatchObject({ reaches: "itself", expanded: "false", menu: { items: 2, shown: 0, links: 0 } });
  });
});
