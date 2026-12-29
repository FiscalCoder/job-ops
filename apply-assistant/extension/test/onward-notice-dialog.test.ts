// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { readNotice } from "../src/fill/notice";
import { readNoOnward } from "../src/fill/no-onward";
import { UNDOES } from "../src/unattended/dialogs";
import { SENSITIVE } from "../src/unattended/gate";
import { readOnward } from "../src/unattended/page-parts";

/**
 * The last step of a careers site's form opened a modal "Before submitting" notice (an OK and a
 * close ×) once it was filled. It covered the page's SUBMIT, so no Next or Submit was found and the
 * run held. A notice that only informs is now closed with its OK, and the button read again; any
 * other dialog is left alone and the hold comes as before.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const read = (html: string) => {
  document.body.innerHTML = html;
  return readNotice(SENSITIVE.source, UNDOES.source);
};
const marked = () => document.querySelector("[data-ac-notice]")?.textContent ?? null;
const FORM = `<form><label for="n">Full Name</label><input id="n" value="Ada Example"></form><button>BACK</button><button>SUBMIT</button>`;
const notice = (inside: string, attrs = `role="dialog" aria-modal="true"`) =>
  `${FORM}<div ${attrs}><header><h2>Before submitting</h2><button aria-label="Close">×</button></header>${inside}</div>`;
const WORDS = `<p>Check that your resume and the application say the same.</p><p>You can't edit it once it's sent.</p>`;

describe("readNotice: inside the page", () => {
  it("marks the OK of a notice that only informs", () => {
    expect(read(notice(`${WORDS}<footer><button>OK</button></footer>`))).toEqual({ button: "OK", title: "Before submitting" });
    expect(marked()).toBe("OK");
    expect(read(notice(`${WORDS}<button>Got it</button>`))).toMatchObject({ button: "Got it" });
  });

  it("marks its close when that's the only button", () => {
    expect(read(notice(WORDS))).toMatchObject({ button: "Close" });
    expect(document.querySelector("[data-ac-notice]")?.getAttribute("aria-label")).toBe("Close");
  });

  it("leaves alone a dialog with a field, a choice, or words that undo or claim", () => {
    expect(read(notice(`${WORDS}<input type="email"><button>OK</button>`))).toBeNull();
    expect(read(notice(`${WORDS}<button>Cancel</button><button>OK</button>`))).toBeNull();
    expect(read(notice(`${WORDS}<button>Accept</button>`))).toBeNull();
    expect(read(notice(`<p>Withdraw your application?</p><button>OK</button>`))).toBeNull();
    expect(read(notice(`<p>Do you have a disability?</p><button>OK</button>`))).toBeNull();
    expect(read(notice(`<p>Sign in to go on.</p><button>OK</button>`))).toBeNull();
    expect(marked()).toBeNull();
  });

  it("leaves alone a dialog that isn't modal, one not shown, two at once, or a bare ×", () => {
    expect(read(notice(`${WORDS}<button>OK</button>`, `role="dialog"`))).toBeNull();
    expect(read(notice(`${WORDS}<button>OK</button>`, `role="dialog" aria-modal="true" hidden`))).toBeNull();
    expect(read(`${notice(`${WORDS}<button>OK</button>`)}<div role="alertdialog" aria-modal="true"><button>OK</button></div>`)).toBeNull();
    expect(read(`${FORM}<div role="dialog" aria-modal="true"><p>Saved.</p><button>×</button></div>`)).toBeNull();
    expect(read(FORM)).toBeNull();
  });
});

const SUBMIT = { kind: "submit", text: "SUBMIT", disabled: false };

function sending(found: unknown, opens = true) {
  const events: [string, string][] = [];
  const attempts: string[] = [];
  const clicks: string[] = [];
  let closed = false;
  const frame = {
    evaluate: async (fn: unknown) =>
      fn === readOnward ? (closed ? SUBMIT : null) : fn === readNotice ? (closed ? null : found) : fn === readNoOnward ? null : false,
    click: async (selector: string) => {
      clicks.push(selector);
      if (selector === "[data-ac-notice]" && opens) closed = true;
    },
    childFrames: () => [],
  };
  const page = { url: () => "https://jobs.example.com/apply/section/3", evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async (_run: unknown, status: string) => (attempts.push(status), true), looking: false };
  const onward: string[] = [];
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: false, holding: false, closed: false, pagesSent: 0,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Application, step 3 of 3", page, unattended: help,
    driver: { submitted: async () => false, problems: async () => [], where: () => ({ page, frame }) },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
    dispatch: () => undefined,
    clearTimer: () => undefined,
    clearCookieBanner: async () => undefined,
    afterOnward: async (_help: unknown, kind: string) => void onward.push(kind),
  });
  const go = async (looking = false) => {
    const done = run.sendOn({ ...help, looking });
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
  };
  return { go, run, events, attempts, clicks, onward };
}

describe("sendOn with a notice over the page's Submit", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("closes the notice, then sends the page's Submit with every check a Submit gets", async () => {
    const s = sending({ button: "OK", title: "Before submitting" });
    await s.go();
    expect(s.clicks).toEqual(["[data-ac-notice]", "[data-ac-send]"]);
    expect(s.attempts).toEqual(["sending"]);
    expect(s.onward).toEqual(["submit"]);
    expect(s.events.some(([kind, message]) => kind === "decision" && message.includes(`("Before submitting") with "OK"`))).toBe(true);
    expect(s.events.some(([kind]) => kind === "held")).toBe(false);
  });

  it("a look run closes it and still stops before the final Submit", async () => {
    const s = sending({ button: "OK", title: "Before submitting" });
    await s.go(true);
    expect(s.clicks).toEqual(["[data-ac-notice]"]);
    expect(s.attempts).toEqual(["held"]);
    expect(s.events.at(-1)?.[1]).toContain("Look run: stopped before \"SUBMIT\"");
  });

  it("holds as before when no notice is there, or no button shows after it", async () => {
    const none = sending(null);
    await none.go();
    expect(none.clicks).toEqual([]);
    expect(none.attempts).toEqual(["held"]);
    expect(none.events.map(([kind]) => kind)).toEqual(["held"]);
    expect(none.events[0]?.[1]).toBe("Held, nothing sent: No Next or Submit button found");

    const stays = sending({ button: "OK", title: "Before submitting" }, false);
    await stays.go();
    expect(stays.clicks).toEqual(["[data-ac-notice]"]);
    expect(stays.attempts).toEqual(["held"]);
    expect(stays.events.at(-1)?.[1]).toBe("Held, nothing sent: No Next or Submit button found");
  });
});
