import { describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";
import type { PlanEntry } from "../src/fill/supervisor";
import { WorkdayDriver } from "../src/fill/workday-driver";

/**
 * Picking a salary kind brought up two questions: a follow-up the page drew at once, and a
 * required currency list the site drew a moment later, after the check for new fields had looked
 * but before the page was read to plan them. The plan had both; only the one the check had seen
 * was filled, the read counted the other as known, and the site refused the page for the empty
 * list (a live run, 2027-01-02). A field the page's plan never had is new too.
 */

const entry = (ref: string, label: string, extra: Partial<PlanEntry> = {}): PlanEntry => ({
  ref,
  label,
  section: "",
  type: "text",
  required: true,
  actionClass: "auto",
  status: "fill",
  value: "x",
  optionValues: null,
  source: "bank:x",
  ...extra,
}) as PlanEntry;

const kind = entry("q--kind", "Salary kind", { type: "select", value: "Annual" });
const optional = entry("q--note", "Anything else?", { required: false, status: "skip", value: "" });
const followUp = entry("q--followup", "If No, tell us more", { type: "textarea" });
const currency = entry("q--currency", "Salary currency", { type: "select", value: "Euro" });

const field = (e: PlanEntry) => ({ ref: e.ref, label: e.label, kind: "text", required: e.required, value: "" });

function controller(later: PlanEntry[]) {
  const events: string[] = [];
  // What the page shows: the follow-up at the first look, the currency list from the next one.
  let reads = 0;
  const shown = () => {
    reads++;
    return [kind, optional, followUp, ...(reads > 1 ? later : [])];
  };
  const frame = {
    evaluate: async () => ({ step: "Application Questions", fields: shown().map(field), sections: [] }),
    $: async () => null,
  };
  const driver = Object.assign(Object.create(WorkdayDriver.prototype), {
    frame,
    page: { keyboard: { press: async () => {} }, frames: () => [frame] },
    lastRefs: [kind, optional].map((e) => e.ref).join("|"),
    step: async () => "Application Questions",
    problems: async () => [],
  });
  const planned: PlanEntry[][] = [];
  const ctl = Object.assign(Object.create(RunController.prototype), {
    busy: false,
    closed: false,
    tabClosed: false,
    unattended: null,
    driver,
    pageStep: "Application Questions",
    pageEntries: [kind],
    pageSkipped: [optional],
    leftAlone: new Set<string>(),
    started: new Map<string, number>(),
    early: null,
    claudeFound: null,
    answeredProblems: [],
    state: {
      steps: [{ seq: 1, entry: kind, state: "done", value: "Annual" }],
      cursor: 1,
      paused: false,
      countdownSeconds: 0,
      autoApproved: true,
      phase: "filling",
    },
    job: { jobId: "job-1" },
    client: {
      planPage: async (_job: string, page: { fields: { ref: string }[] }) => {
        const entries = [kind, optional, followUp, currency].filter((e) =>
          page.fields.some((f) => f.ref === e.ref),
        );
        planned.push(entries);
        return { entries };
      },
    },
    trace: { event: (_kind: string, message: string) => events.push(message) },
    toWorkday: async () => false,
    logFinishedSteps: async () => {},
    snapshot: async () => {},
    readAlongside: () => {},
    clearTimer: () => {},
    emit: () => {},
    loop: () => {},
  });
  return { ctl, events, planned };
}

const refs = (ctl: { state: { steps: { entry: PlanEntry }[] } }) =>
  ctl.state.steps.map((s) => s.entry.ref);

describe("a question the page draws while its new fields are being planned", () => {
  it("is filled with the one the check for new fields saw", async () => {
    const { ctl, events, planned } = controller([currency]);
    expect(await ctl.fillNewFields()).toBe(true);
    expect(planned[0]?.map((e) => e.ref)).toContain(currency.ref);
    expect(refs(ctl)).toEqual([followUp.ref, currency.ref]);
    expect(events.some((m) => /now also asks: .*Salary currency/.test(m))).toBe(true);
    // Nothing new after that: the check ends.
    expect(await ctl.fillNewFields()).toBe(false);
  }, 15_000);

  it("not the fields the page's plan had already, filled or left out", async () => {
    const { ctl } = controller([]);
    expect(await ctl.fillNewFields()).toBe(true);
    expect(refs(ctl)).toEqual([followUp.ref]);
  }, 15_000);
});
