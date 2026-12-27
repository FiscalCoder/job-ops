// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.example.com/careers/job/example-1"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A posting's Apply Now, clicked by plain code soon after the page loaded, changed nothing; it has
 * no link, and Claude was stuck: its application dialog's close button was there, the dialog not
 * on show. Whether the page's script wasn't ready yet, the dialog opened where the fingerprint
 * doesn't look, or the site did nothing wasn't recorded. Now an event says what the button and
 * the page were like before and after; the run goes on exactly as before.
 */

const POSTING = "https://www.example.com/careers/job/example-1";
const FORM = "https://www.example.com/careers/apply/example-1";
const LONG = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}: we build friendly software for example customers.`).join(" ");

const state = vi.hoisted(() => ({ clicked: [] as string[] }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => {
  const frame = {
    childFrames: () => [],
    evaluate: async (fn: unknown, ...args: unknown[]) =>
      typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined,
    click: async (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      state.clicked.push(el?.textContent ?? "");
      el?.click();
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

type Opens = "nothing yet" | "unseen dialog" | "the form" | "link";
const showPosting = (opens: Opens) => {
  history.replaceState(null, "", POSTING);
  document.title = "Full Stack Developer | Example";
  const apply =
    opens === "link"
      ? `<a id="apply" href="${FORM}" aria-label="Apply Now" onclick="return false">Apply Now</a>`
      : `<button type="button" id="apply" aria-label="Apply Now">Apply Now</button>`;
  document.body.innerHTML = `<main><h1>Job Detail</h1>${apply}<p>${LONG}</p></main>
    <div id="modal" role="dialog" aria-modal="true" style="opacity: 0"><button aria-label="Close application modal"></button><div id="steps"></div></div>`;
  const button = document.getElementById("apply") as HTMLElement & Record<string, unknown>;
  if (opens === "unseen dialog") {
    // A framework's button: opens its dialog at the end of a long page, with no field yet.
    button.__reactProps$example = {};
    button.addEventListener("click", () => {
      (document.getElementById("modal") as HTMLElement).style.opacity = "1";
      (document.getElementById("steps") as HTMLElement).innerHTML = "<button>Upload resume</button><button>Continue</button>";
    });
  }
  if (opens === "the form")
    button.addEventListener("click", () => {
      history.replaceState(null, "", FORM);
      document.body.innerHTML = `<main><label for="n">Name</label><input id="n" name="name"><label for="e">Email</label><input id="e" type="email" name="email"><input type="file"></main>`;
    });
};

type Event = { readonly message: string; readonly data?: Record<string, unknown> };

const run = async () => {
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Apply Now was already clicked and nothing changed.", cost: 0, spent: 0 }));
  const events: Event[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: POSTING,
    trace: { event: (_k: string, message: string, extra?: Omit<Event, "message">) => void events.push({ message, data: extra?.data }), snapshot: async () => undefined },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return { outcome: await found, navigate, events };
};

const changedNothing = (events: readonly Event[]) => events.filter((e) => /^"Apply Now" changed nothing: /.test(e.message));

beforeEach(() => {
  vi.useFakeTimers();
  state.clicked = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: 20, height: 20, top: 10, left: 10, bottom: 30, right: 30 } as DOMRect;
  });
  const tabs = { get: async () => ({ id: 1, url: location.href, title: document.title }), query: async () => [{ id: 1 }], update: async () => ({}) };
  vi.stubGlobal("chrome", { tabs });
});
afterEach(() => void [vi.useRealTimers(), vi.restoreAllMocks(), vi.unstubAllGlobals()]);

describe("an Apply click that changed nothing", () => {
  it("says no framework had the button and nothing moved, and holds as before", async () => {
    showPosting("nothing yet");
    const { outcome, navigate, events } = await run();
    expect(outcome).toMatchObject({ kind: "stuck", reason: "Claude: Apply Now was already clicked and nothing changed." });
    expect(state.clicked).toEqual(["Apply Now"]);
    expect(navigate).toHaveBeenCalledTimes(1);
    const [event] = changedNothing(events);
    expect(event?.message).toContain("no framework seen on the button");
    expect(event?.message).toContain("0 changes in the page after it");
    expect(event?.data?.after).toMatchObject({ mutations: 0, dialogs: 1, dialogsShown: 0, connected: true, framework: false });
    expect(event?.data?.before).toMatchObject({ framework: false, mutations: null, dialogsShown: 0 });
    // Recorded right after the click's own event; the navigator's re-read marks aren't counted as changes.
    const clicked = events.findIndex((e) => e.message.startsWith('Clicked "Apply Now"'));
    expect(events.indexOf(event as Event)).toBe(clicked + 1);
  });

  it("tells a dialog that opened where the fingerprint doesn't look", async () => {
    showPosting("unseen dialog");
    const { events } = await run();
    expect(events.some((e) => e.message === 'Clicked "Apply Now" (plain code) → nothing changed')).toBe(true);
    const [event] = changedNothing(events);
    expect(event?.message).toContain("a script had the button");
    expect(event?.message).toContain("1 of 1 dialogs on show (0 before)");
    expect(event?.data?.after).toMatchObject({ framework: true, dialogsShown: 1 });
    expect((event?.data?.after as { mutations: number }).mutations).toBeGreaterThan(0);
  });

  it("adds nothing when the click moved on, or its link was opened instead", async () => {
    showPosting("the form");
    const moved = await run();
    expect(moved.outcome).toMatchObject({ kind: "form", url: FORM });
    expect(changedNothing(moved.events)).toEqual([]);
    showPosting("link");
    const linked = await run();
    expect(linked.events.some((e) => e.message.includes("nothing changed, so its link was opened"))).toBe(true);
    expect(changedNothing(linked.events)).toEqual([]);
  });
});
