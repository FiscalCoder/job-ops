// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { describeNoOnward, readNoOnward } from "../src/fill/no-onward";
import { readOnward } from "../src/unattended/page-parts";

/**
 * A filled form held on "No Next or Submit button found", on every run of one careers site, and the
 * trace couldn't tell why: words the finder doesn't know, a button in a header, one not shown, one
 * that isn't a button. What the page's buttons are like is now told before the hold, which is unchanged.
 */

const SEEN = {
  buttons: [
    { text: "Send it", tag: "button", type: "submit", shown: true, disabled: false, inForm: true, inChrome: "", afterFilled: true },
    { text: "Apply", tag: "a", type: "", shown: true, disabled: false, inForm: false, inChrome: "header", afterFilled: false },
  ],
  total: 2,
  forms: 1,
  dialogs: 0,
  frames: 0,
};

function sending(read: unknown) {
  const events: [string, string, unknown][] = [];
  const attempts: string[] = [];
  const clicks: string[] = [];
  const frame = {
    evaluate: async (fn: unknown) =>
      fn === readOnward ? null : fn === readNoOnward ? (typeof read === "function" ? read() : read) : false,
    click: async (selector: string) => void clicks.push(selector),
    childFrames: () => [],
  };
  const page = { url: () => "https://jobs.example.com/o/engineer/c/new", evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async (_run: unknown, status: string) => (attempts.push(status), true), looking: false };
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: false, holding: false, closed: false, pagesSent: 0,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Application", page, unattended: help,
    driver: { submitted: async () => false, problems: async () => [], where: () => ({ page, frame }) },
    trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
    dispatch: () => undefined,
    clearTimer: () => undefined,
    afterOnward: async () => undefined,
  });
  const go = async () => {
    const done = run.sendOn(help);
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
  };
  return { go, events, attempts, clicks };
}

describe("no Next or Submit on a filled page", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("tells the page's buttons, then holds as before with nothing clicked", async () => {
    const { go, events, attempts, clicks } = sending(SEEN);
    await go();
    expect(clicks).toEqual([]);
    expect(attempts).toEqual(["held"]);
    expect(events.map(([kind]) => kind)).toEqual(["no-onward", "held"]);
    const [, message, data] = events[0] ?? [];
    expect(message).toContain(`"Send it" (button submit, in a form with fields, past a filled field)`);
    expect(message).toContain(`"Apply" (a, in the header)`);
    expect(data).toMatchObject({ forms: 1, buttons: [{ text: "Send it" }, { text: "Apply" }] });
    expect(events[1]?.[1]).toBe("Held, nothing sent: No Next or Submit button found");
  });

  it("adds nothing when the page can't be read", async () => {
    const { go, events, attempts } = sending(() => Promise.reject(new Error("detached Frame")));
    await go();
    expect(events.map(([kind]) => kind)).toEqual(["held"]);
    expect(attempts).toEqual(["held"]);
  });
});

describe("readNoOnward: inside the page", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const size = this.closest("[hidden]") ? 0 : 100;
      return { width: size, height: size } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("puts the filled form's own button first, and says where the others sit", () => {
    document.body.innerHTML = `<header><a href="/jobs">All jobs</a><a href="/o/engineer/c/new">Apply</a></header>
      <main><form><label>Full name <input id="name" value="Ada Example"></label>
      <label>Email <input type="email" value="ada@example.com"></label>
      <button type="button">Upload</button><button type="submit">Send it</button>
      <div hidden><button>Next</button></div></form></main>
      <footer><a href="/privacy">Privacy</a></footer>`;
    expect(readOnward()).toBeNull();
    const seen = readNoOnward();
    expect(seen).toMatchObject({ total: 6, forms: 1, dialogs: 0, frames: 0 });
    expect(seen.buttons[0]).toEqual({
      text: "Send it", tag: "button", type: "submit", shown: true, disabled: false, inForm: true, inChrome: "", afterFilled: true,
    });
    expect(seen.buttons.find((b) => b.text === "Next")).toMatchObject({ shown: false, inForm: true });
    expect(seen.buttons.find((b) => b.text === "Apply")).toMatchObject({ tag: "a", inChrome: "header", inForm: false });
    const line = describeNoOnward(seen);
    expect(line).toMatch(/^No Next or Submit known on the page: its buttons "Send it" \(button submit, in a form with fields, past a filled field\)/);
    expect(line).toContain(`"Next" (button, not shown, in a form with fields, past a filled field)`);
    expect(line).toContain("1 form(s) with fields, 0 dialog(s) shown, 0 frame(s)");
    // Never a field's value.
    expect(line).not.toContain("ada@example.com");
    expect(line).not.toContain("Ada Example");
  });

  it("an empty page: no buttons", () => {
    document.body.innerHTML = `<p>Nothing here</p>`;
    const seen = readNoOnward();
    expect(seen).toMatchObject({ buttons: [], total: 0, forms: 0 });
    expect(describeNoOnward(seen)).toContain("its buttons none;");
  });
});
