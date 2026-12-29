// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { describeUnseenErrors, readUnseenErrors, type UnseenErrors } from "../src/fill/unseen-errors";

/**
 * A careers site's own form was sent twice and held both times on "No confirmation after Submit",
 * and the trace couldn't tell whether the site refused it with a message under a class of its own
 * (one the driver's error selector doesn't cover), marked fields invalid, or confirmed in words the
 * run doesn't know. What the page shows is now told before the hold, which is unchanged.
 */

const SEEN: UnseenErrors = {
  messages: [{ text: "Please enter a valid City", tag: "span", cls: "siteErrText" }],
  invalid: ["City"],
  headings: ["Senior Engineer"],
};

function waiting(read: unknown) {
  const events: [string, string, unknown][] = [];
  const attempts: string[] = [];
  const frame = { evaluate: async () => false, childFrames: () => [] };
  const page = { url: () => "https://careers.example.com/jobs/1/apply", evaluate: async () => false, mainFrame: () => frame };
  const help = {
    attempt: async (_run: unknown, status: string) => (attempts.push(status), true),
    pass: async () => ({ kind: "none" }),
    looking: false,
  };
  const driver = {
    submitted: async () => false,
    problems: async () => [],
    where: () => ({ page, frame }),
    ...(read === undefined
      ? {}
      : { unseenErrors: async () => (typeof read === "function" ? read() : read) }),
  };
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: true, holding: false, closed: false, pagesSent: 1,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Application", page, unattended: help,
    driver,
    trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
    dispatch: () => undefined,
    clearTimer: () => undefined,
    movedTo: async () => null,
  });
  const go = async () => {
    const done = run.afterOnward(help, "submit", new Date());
    await vi.advanceTimersByTimeAsync(70_000);
    await done;
  };
  return { go, events, attempts };
}

describe("no confirmation after Submit", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("tells what the page shows that problems() doesn't read, then holds as before", async () => {
    const { go, events, attempts } = waiting(SEEN);
    await go();
    expect(attempts).toEqual(["unconfirmed"]);
    expect(events.map(([kind]) => kind)).toEqual(["after-submit", "held"]);
    const [, message, data] = events[0] ?? [];
    expect(message).toContain(`"Please enter a valid City" (span siteErrText)`);
    expect(message).toContain(`fields marked invalid: "City"`);
    expect(data).toEqual(SEEN);
    expect(events[1]?.[1]).toBe("Submit clicked, not confirmed: No confirmation after Submit");
  });

  it("adds nothing when the page can't be read, or the driver can't read it", async () => {
    const broken = waiting(() => Promise.reject(new Error("detached Frame")));
    await broken.go();
    expect(broken.events.map(([kind]) => kind)).toEqual(["held"]);
    expect(broken.attempts).toEqual(["unconfirmed"]);
    const other = waiting(undefined);
    await other.go();
    expect(other.events.map(([kind]) => kind)).toEqual(["held"]);
  });
});

describe("readUnseenErrors: inside the page", () => {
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

  it("finds a message under the site's own class that the error selector misses, never a field's value", () => {
    document.body.innerHTML = `<h1>Senior Engineer</h1>
      <form><label for="city">City</label><input id="city" name="city" value="Springfield" aria-invalid="true">
      <div class="fieldWrap"><span class="siteErrText">Please enter a valid City</span></div>
      <label for="mail">Email</label><input id="mail" value="ada@example.com">
      <div class="error-message">Caught already: required</div>
      <span class="siteErrText" hidden>Please enter a valid Zip</span>
      <p>We will contact you soon.</p>
      <button type="submit">Submit Application</button></form>`;
    const seen = readUnseenErrors(".error-message, [role='alert']");
    expect(seen.messages).toEqual([{ text: "Please enter a valid City", tag: "span", cls: "siteErrText" }]);
    expect(seen.invalid).toEqual(["City"]);
    expect(seen.headings).toEqual(["Senior Engineer"]);
    const line = describeUnseenErrors(seen);
    expect(line).toContain(`"Please enter a valid City" (span siteErrText)`);
    expect(line).not.toContain("Springfield");
    expect(line).not.toContain("ada@example.com");
    expect(line).not.toContain("Caught already");
    expect(line).not.toContain("Zip");
  });

  it("names a confirmation in words, and says none on a plain page", () => {
    document.body.innerHTML = `<div><p>Thank you for applying!</p></div>`;
    expect(readUnseenErrors("[role='alert']")).toEqual({ messages: [], invalid: [], headings: ["Thank you for applying!"] });
    document.body.innerHTML = `<p>Nothing here</p>`;
    expect(describeUnseenErrors(readUnseenErrors("[role='alert']"))).toContain("doesn't cover: none; fields marked invalid: none; headings: none");
  });
});
