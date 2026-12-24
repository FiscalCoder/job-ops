// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://jobs.example.com/acme/722" }
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPageMakeup } from "../src/autopilot/nav-makeup";
import { readNavPage } from "../src/autopilot/nav-page";

/**
 * A posting's screenshot showed "Apply Now", yet readNavPage listed nothing clickable; Claude named
 * it by its words, that couldn't be clicked, and the job was held with nothing showing why (shadow
 * roots, a canvas, a div with a handler, frames past those read all read the same). Such a page now
 * leaves one event with what each frame is made of; the hold is as before.
 */

const POSTING = "https://jobs.example.com/acme/722";

const tab = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [tab.page], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

/** The posting drawn inside an open shadow root: the document itself holds no button or link. */
function shadowPosting() {
  document.body.innerHTML = "<div id='app'></div>";
  const root = document.querySelector("#app")!.attachShadow({ mode: "open" });
  root.innerHTML = `<header><a href="/">Home</a></header><h1>Backend Developer</h1><p>About the job</p><button>Apply Now</button>`;
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom lays nothing out: every box is on show.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width: 50, height: 20, top: 0, left: 0, right: 50, bottom: 20, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function heldWith(answers: { action: string; ref: string; why: string }[]) {
  const main = {
    url: () => POSTING,
    childFrames: () => [],
    // Read in this document: both readers run for real.
    evaluate: async (fn: unknown, arg?: unknown) =>
      fn === readNavPage ? readNavPage() : fn === readPageMakeup ? readPageMakeup(String(arg)) : null,
    click: async () => undefined,
  };
  tab.page = { mainFrame: () => main, url: () => POSTING, screenshot: async () => "SHOT", emulateFocusedPage: async () => undefined, on: () => undefined };
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ id: 1, url: POSTING, title: "Backend Developer" }), query: async () => [], update: async () => ({}) },
  });
  const navigate = vi.fn(async () => ({ ...(answers.shift() ?? { action: "stuck", ref: "", why: "Nothing to click" }), cost: 0, spent: 0 }));
  const trace = { event: vi.fn(), snapshot: vi.fn(async () => undefined) };
  const running = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace,
    stopped: () => false,
    link: POSTING,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.runAllTimersAsync();
  const outcome = await running;
  const makeups = trace.event.mock.calls.filter(([, message]) => String(message).startsWith("Nothing read as clickable"));
  return { outcome, makeups, navigate };
}

describe("a page where nothing reads as clickable", () => {
  it("records what it's made of when Claude names Apply Now by its words, and holds as before", async () => {
    shadowPosting();
    const { outcome, makeups } = await heldWith([
      { action: "click", ref: "Apply Now", why: "The outline lists no elements, but the screenshot shows Apply Now" },
      { action: "stuck", ref: "", why: "The earlier Apply Now click failed" },
    ]);
    expect(outcome).toMatchObject({ kind: "stuck", reason: "Claude: The earlier Apply Now click failed" });
    // Once for the page, though Claude was asked twice there.
    expect(makeups).toHaveLength(1);
    const [, message, options] = makeups[0]!;
    expect(message).toContain(`Claude said click "Apply Now"`);
    expect(message).toContain(`"Apply Now": button in shadow clickable`);
    const data = (options as { data: { words: string; frameCount: number; frames: Record<string, unknown>[] } }).data;
    expect(data.words).toBe("Apply Now");
    expect(data.frameCount).toBe(1);
    expect(data.frames[0]).toMatchObject({ url: POSTING, clickables: 0, openShadowRoots: 1, shadowClickables: 2, canvases: 0 });
    expect(data.frames[0]?.worded).toEqual([
      expect.objectContaining({ tag: "button", clickable: true, shadow: true, shown: true }),
    ]);
  });

  it("tells a div with a handler and a closed root apart from a shadow root", () => {
    const closed = (el: HTMLElement) => (el.attachShadow({ mode: "closed" }).innerHTML = "<button>Apply</button>");
    customElements.define("x-widget", class extends HTMLElement { constructor() { super(); closed(this); } });
    document.body.innerHTML = `<x-widget></x-widget><h1>Backend Developer</h1><div onclick="void 0" style="cursor:pointer">Apply Now</div>`;
    const makeup = readPageMakeup("apply now");
    expect(makeup).toMatchObject({ clickables: 0, openShadowRoots: 0, hostsWithoutRoot: 1 });
    expect(makeup.worded).toEqual([
      expect.objectContaining({ tag: "div", clickable: false, handler: true, pointer: true, shadow: false }),
    ]);
  });

  it("adds nothing when the page has something clickable", async () => {
    document.body.innerHTML = `<header><a href="/">Home</a></header><h1>Backend Developer</h1>`;
    const { outcome, makeups } = await heldWith([{ action: "stuck", ref: "", why: "No Apply on the page" }]);
    expect(outcome).toMatchObject({ kind: "stuck" });
    expect(makeups).toHaveLength(0);
  });
});
