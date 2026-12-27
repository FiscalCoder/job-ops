// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import type { PlanEntry } from "../src/fill/supervisor";
import { readOnward } from "../src/unattended/page-parts";

/**
 * A page of a multi-step form was at review with a status message ("Saving"), so the page's repair
 * asked Claude. While it waited, Claude's read alongside came back and started filling a field of
 * an added job entry again. The repair found nothing to fix, and the review went on to click Next
 * while that field was being typed: the entry was saved half typed, the site refused it (400),
 * and the application was refused at Submit ("You have 3 issues…", a live run, 2026-12-17). Next
 * or Submit now waits for the field in progress; the fill comes back to review and sends then.
 */

const employer = {
  ref: "#employerName-1",
  label: "Employer Name",
  section: "",
  type: "text",
  required: true,
  actionClass: "auto",
  status: "fill",
  value: "Example Corp",
  optionValues: null,
  source: "resume:experience.0.companyName",
} as PlanEntry;

function controller() {
  const events: [string, string][] = [];
  const clicks: string[] = [];
  const frame = {
    evaluate: async (fn: unknown) => (fn === readOnward ? { kind: "next", text: "Next", disabled: false } : false),
    click: async (selector: string) => {
      clicks.push(selector);
    },
    childFrames: () => [],
  };
  const page = { url: () => "https://jobs.example.com/apply/section/3", evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async () => true, looking: false };
  const driver = Object.assign(Object.create(GenericDriver.prototype), {
    frame,
    page,
    where: () => ({ page, frame }),
    problems: async () => ["Saving"],
    readBack: async () => "Example Corp",
    submitted: async () => false,
    highlight: async () => undefined,
  });
  const ctl = Object.assign(Object.create(RunController.prototype), {
    busy: false,
    closed: false,
    tabClosed: false,
    holding: false,
    onward: null,
    sent: false,
    claudeSpent: false,
    pagesSent: 0,
    reviewTraced: true,
    problems: [],
    answeredProblems: [],
    started: new Map(),
    settledSteps: new Map(),
    repaired: new Set<string>(),
    pageSkipped: [],
    pageEntries: [employer],
    pageStep: "Application, step 3 of 4",
    runId: "run-1",
    job: { jobId: "job-1" },
    page,
    driver,
    unattended: help,
    early: null,
    state: { steps: [{ seq: 1, entry: employer, state: "done", value: "Example Corp" }], cursor: 1, paused: false, countdownSeconds: 1, autoApproved: true, phase: "review" },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
    client: {
      // Claude's read alongside comes back while the repair waits: its field is being filled.
      repair: async () => {
        // As nextPage does: busy, the page's problems cleared, the plan's new steps.
        ctl.busy = true;
        ctl.problems = [];
        ctl.state = { ...ctl.state, steps: [...ctl.state.steps, { seq: 2, entry: employer, state: "running", value: "Example Corp" }], phase: "filling" };
        return { fixes: [], why: "The only message is a status, no field needs a fix." };
      },
    },
    fillTheRest: async () => false,
    recheck: async () => false,
    saveEntries: async () => false,
    fillNewFields: async () => false,
    emptiedFields: async () => [],
    traceEmptied: async () => undefined,
    snapshot: async () => undefined,
    emit: () => undefined,
    clearTimer: () => undefined,
    clearCookieBanner: async () => undefined,
    afterOnward: async () => undefined,
    dispatch: () => undefined,
  });
  return { ctl, events, clicks };
}

describe("Next or Submit while a field is being filled", () => {
  it("isn't clicked while Claude's read alongside fills a field the repair's wait let in", async () => {
    const { ctl, events, clicks } = controller();
    await ctl.loop();
    expect(clicks).toEqual([]);
    expect(events.map(([kind]) => kind)).not.toContain("send");
    expect(events.map(([kind]) => kind)).not.toContain("held");
  });

  it("is clicked once that fill is done and the page is at review again", async () => {
    const { ctl, events, clicks } = controller();
    await ctl.loop();
    ctl.busy = false;
    ctl.state = { ...ctl.state, cursor: 2, phase: "review" };
    await ctl.sendOn(ctl.unattended);
    expect(clicks).toEqual(["[data-ac-send]"]);
    expect(events.filter(([kind]) => kind === "send")).toHaveLength(1);
  });
});
