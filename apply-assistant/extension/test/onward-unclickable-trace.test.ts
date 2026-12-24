// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { describeUnclickable, readUnclickable } from "../src/fill/unclickable";
import { readOnward } from "../src/unattended/page-parts";

/**
 * Submit held on Puppeteer's "Node is either not clickable or not an Element": a button hidden since
 * it was read, one that can't be scrolled to, and the job page's Apply behind a form opened over it
 * all throw it, and the trace couldn't tell which. What the button was like is now told first.
 */

const NOT_CLICKABLE = "Node is either not clickable or not an Element";

function sending(read: unknown, clickError: Error | null) {
  const events: [string, string, unknown][] = [];
  const attempts: string[] = [];
  const clicks: string[] = [];
  const frame = {
    evaluate: async (fn: unknown) =>
      fn === readOnward
        ? { kind: "submit", text: "Apply Now", disabled: false }
        : fn === readUnclickable ? (typeof read === "function" ? read() : read) : false,
    click: async (selector: string) => {
      clicks.push(selector);
      if (clickError) throw clickError;
    },
    childFrames: () => [],
  };
  const page = { url: () => "https://jobs.example.com/acme/detail/1", evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async (_run: unknown, status: string) => (attempts.push(status), true), looking: false };
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: false, holding: false, closed: false, pagesSent: 0,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Application", page, unattended: help,
    driver: { submitted: async () => false, problems: async () => [], where: () => ({ page, frame }) },
    trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
    dispatch: () => undefined,
    afterOnward: async () => undefined,
  });
  return { go: () => run.sendOn(help), events, attempts, clicks };
}

const behind = {
  text: "Apply Now", boxes: 1, box: { x: 40, y: 2310, width: 120, height: 40 }, window: { width: 1365, height: 756 },
  inWindow: false, pageLocked: true, inFixed: false, clipped: false, inForm: false, covered: null,
  panel: { fields: 3, buttons: ["Continue"] },
};
const OUTSIDE = "outside the window (at 40,2310; the window is 1365x756): the page's scrolling is turned off";

describe("the onward click that throws before reaching the page", () => {
  it("tells what the button was like, then holds as before", async () => {
    const { go, events, attempts, clicks } = sending(behind, new Error(NOT_CLICKABLE));
    await go();
    expect(clicks).toEqual(["[data-ac-send]"]);
    expect(attempts).toEqual(["sending", "unconfirmed"]);
    const kinds = events.map(([kind]) => kind);
    expect(kinds.indexOf("unclickable")).toBeGreaterThan(kinds.indexOf("send"));
    expect(kinds.indexOf("unclickable")).toBeLessThan(kinds.indexOf("held"));
    const [, message, data] = events.find(([kind]) => kind === "unclickable") ?? [];
    expect(message).toContain(OUTSIDE);
    expect(message).toContain(`3 field(s) and its own button(s) "Continue"`);
    expect(data).toMatchObject({ panel: { fields: 3 }, error: NOT_CLICKABLE });
    expect(events.find(([kind]) => kind === "held")?.[1]).toBe(`Submit clicked, not confirmed: Something went wrong: ${NOT_CLICKABLE}`);
  });

  it("adds nothing when the click goes through, or the page can't be read", async () => {
    const fine = sending(behind, null);
    await fine.go();
    expect(fine.events.map(([kind]) => kind)).not.toContain("unclickable");
    const unread = sending(() => Promise.reject(new Error("detached Frame")), new Error(NOT_CLICKABLE));
    await unread.go();
    expect(unread.events.map(([kind]) => kind).filter((k) => k !== "send")).toEqual(["held"]);
  });
});

describe("readUnclickable: inside the page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
  });
  const rect = (x: number, y: number, width: number, height: number) =>
    ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height }) as DOMRect;

  it("a button hidden since it was read: no box; none marked: drawn again", () => {
    document.body.innerHTML = `<form><input id="email" type="email"><button data-ac-send="1">Apply Now</button></form>`;
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    const seen = readUnclickable();
    expect(seen).toMatchObject({ text: "Apply Now", boxes: 0, box: null, inWindow: false, inForm: true });
    expect(describeUnclickable(seen, "Apply Now")).toBe(
      `"Apply Now" took no click: it has no box on the page now (hidden or drawn again since it was read); it's in a form with fields`,
    );
    document.body.innerHTML = "";
    expect(readUnclickable()).toBeNull();
    expect(describeUnclickable(null, "Submit")).toContain("no longer marked on the page");
  });

  it("the job page's Apply far down a page whose scrolling is off, a form opened over it", () => {
    document.body.innerHTML = `<main><h1>Engineer</h1><button id="apply" data-ac-send="1">Apply Now</button></main>
      <div id="panel"><label>Email <input type="email"></label><label>Profile <input type="text"></label>
      <input type="file"><button>Continue</button></div>`;
    // A panel opened over the page turned the page's scrolling off.
    document.body.style.overflowY = "hidden";
    const apply = document.getElementById("apply") as HTMLElement;
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this === apply ? rect(40, 2310, 120, 40) : rect(0, 0, 400, 300);
    });
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1365 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 756 });
    const at = document as unknown as { elementFromPoint?: () => Element };
    at.elementFromPoint = () => document.querySelector("#panel label") as Element;
    try {
      const seen = readUnclickable();
      expect(seen).toMatchObject({ inWindow: false, pageLocked: true, inForm: false, panel: { fields: 3, buttons: ["Continue"] } });
      expect(describeUnclickable(seen, "Apply Now")).toContain(OUTSIDE);
    } finally {
      delete at.elementFromPoint;
    }
  });
});
