// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeChallengeFrames, readChallengeFrames, type ChallengeSeen } from "../src/fill/challenge-seen";
import { RunController } from "../src/fill/controller";

/**
 * Sends on a form with an invisible captcha were held a few seconds after Submit as "The site
 * refused the page: CAPTCHA on the page", and the trace couldn't tell a picture challenge shown to a
 * person from a frame only counted as shown (off the window, covered, in a tab not looked at). Where
 * the challenge frame was is now told before the hold, which is unchanged.
 */

const CAPTCHA = "CAPTCHA on the page: solve it there";

const SEEN: ChallengeSeen = {
  page: "visible",
  focused: true,
  window: { width: 1366, height: 768 },
  frames: [
    { kind: "recaptcha", width: 400, height: 580, top: -10000, left: 0, inView: false, onTop: false, visibility: "visible", opacity: 1 },
  ],
  answers: 1,
  answered: 0,
};

function refusedWith(problems: string[], read: () => Promise<unknown>) {
  const events: [string, string, unknown][] = [];
  const attempts: string[] = [];
  const frame = { evaluate: read, childFrames: () => [] };
  const page = { url: () => "https://jobs.example.com/acme/1/application", evaluate: async () => false, mainFrame: () => frame };
  const help = {
    attempt: async (_run: unknown, status: string) => (attempts.push(status), true),
    pass: async () => ({ kind: "none" }),
    looking: false,
  };
  const driver = {
    submitted: async () => false,
    problems: async () => problems,
    where: () => ({ page, frame }),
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

describe("Submit refused for a captcha", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("tells where the challenge frame was, then holds as before", async () => {
    const { go, events, attempts } = refusedWith([CAPTCHA], async () => SEEN);
    await go();
    expect(attempts).toEqual(["unconfirmed"]);
    expect(events.map(([kind]) => kind)).toEqual(["captcha-seen", "held"]);
    const [, message, data] = events[0] ?? [];
    expect(message).toContain("recaptcha challenge 400x580 at 0,-10000 (outside the window, not on top, visibility visible, opacity 1)");
    expect(message).toContain("tab visible, focused");
    expect(message).toContain("captcha answers filled: 0 of 1");
    expect(data).toEqual(SEEN);
    expect(events[1]?.[1]).toBe(`Submit clicked, not confirmed: The site refused the page: ${CAPTCHA}`);
  });

  it("adds nothing for a refusal that isn't a captcha, or when the page can't be read", async () => {
    const other = refusedWith(["Required and still empty: Phone"], async () => SEEN);
    await other.go();
    expect(other.events.map(([kind]) => kind)).toEqual(["held"]);
    expect(other.attempts).toEqual(["unconfirmed"]);
    const broken = refusedWith([CAPTCHA], () => Promise.reject(new Error("detached Frame")));
    await broken.go();
    expect(broken.events.map(([kind]) => kind)).toEqual(["held"]);
    expect(broken.events[0]?.[1]).toBe(`Submit clicked, not confirmed: The site refused the page: ${CAPTCHA}`);
  });
});

describe("readChallengeFrames: inside the page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("tells a frame off the window from one shown on top, and an answer's presence, never the answer", () => {
    document.body.innerHTML = `<form><textarea name="g-recaptcha-response">secret-token</textarea><button>Submit</button></form>
      <div style="opacity: 0.5"><iframe id="far" src="https://captcha.example.com/recaptcha/api2/bframe?k=x"></iframe></div>
      <iframe id="near" src="https://captcha.example.com/hcaptcha.html#frame=challenge"></iframe>`;
    const near = document.getElementById("near");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.id === "far" ? -10000 : 100;
      return { top, left: 10, width: 400, height: 580, bottom: top + 580, right: 410 } as DOMRect;
    });
    document.elementFromPoint = () => near;
    const seen = readChallengeFrames();
    expect(seen.frames).toEqual([
      { kind: "recaptcha", width: 400, height: 580, top: -10000, left: 10, inView: false, onTop: false, visibility: "visible", opacity: 0.5 },
      { kind: "hcaptcha", width: 400, height: 580, top: 100, left: 10, inView: true, onTop: true, visibility: "visible", opacity: 1 },
    ]);
    expect(seen.answers).toBe(1);
    expect(seen.answered).toBe(1);
    const line = describeChallengeFrames(seen, 9_200);
    expect(line).toContain("9s after the click");
    expect(line).toContain("outside the window");
    expect(line).toContain("hcaptcha challenge 400x580 at 10,100 (in the window, on top");
    expect(line).not.toContain("secret-token");
  });

  it("says so when no challenge frame is left", () => {
    document.body.innerHTML = `<form><button>Submit</button></form>`;
    expect(describeChallengeFrames(readChallengeFrames(), 4_000)).toContain("no challenge frame");
  });
});
