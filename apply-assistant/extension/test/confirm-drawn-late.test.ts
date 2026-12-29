// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";

/**
 * After Submit the page moved to a thank-you page that drew its message a moment later: read too
 * early it showed only a footer heading, was planned with no fields, and the run held it as "No
 * confirmation after Submit". A page after Submit with nothing to fill is now read once more for
 * the confirmation before that hold; a page still silent is held as before.
 */
function afterSubmit(confirmed: boolean, url = "https://careers.example.com/applythankyou") {
  const events: [string, string][] = [];
  const attempts: string[] = [];
  const applied: string[] = [];
  const clicks: string[] = [];
  let loops = 0;
  const frame = {
    evaluate: async () => false,
    click: async (selector: string) => {
      clicks.push(selector);
    },
    childFrames: () => [],
  };
  const page = { url: () => url, evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async (_run: unknown, status: string) => (attempts.push(status), true), looking: false };
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: true, holding: false, closed: false, pagesSent: 1,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [], cursor: 0 }, runId: "run-1", pageStep: "Follow us", page, unattended: help,
    driver: { submitted: async () => confirmed, problems: async () => [], where: () => ({ page, frame }) },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
    dispatch: () => undefined,
    apply: (event: { type: string }) => applied.push(event.type),
    loop: async () => {
      loops++;
    },
  });
  return { go: () => run.sendOn(help), run, events, attempts, applied, clicks, loops: () => loops };
}

describe("sendOn on the page after Submit with nothing to fill", () => {
  it("a confirmation drawn by now is taken as sent, nothing clicked again", async () => {
    const s = afterSubmit(true);
    await s.go();
    expect(s.attempts).toEqual(["submitted"]);
    expect(s.applied).toEqual(["submitted"]);
    expect(s.clicks).toEqual([]);
    expect(s.loops()).toBe(1);
    expect(s.events.some(([kind]) => kind === "held")).toBe(false);
    expect(s.events.some(([kind, message]) => kind === "decision" && message.includes("confirmation once drawn"))).toBe(true);
  });

  it("a page still without a confirmation is held as before", async () => {
    const s = afterSubmit(false);
    await s.go();
    expect(s.attempts).toEqual(["unconfirmed"]);
    expect(s.events.find(([kind]) => kind === "held")?.[1]).toBe("Submit clicked, not confirmed: No confirmation after Submit");
    expect(s.clicks).toEqual([]);
  });
});
