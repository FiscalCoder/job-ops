// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * Claude's read alongside the fill found a field the reader doesn't see (a text-message consent
 * asked with styled Yes/No radios and no label). Then attaching the résumé made the site draw its
 * phone country list again with a new id: the page was planned again without Claude, from the
 * reader alone, and the consent was left out. Every field filled, the site's Apply stayed greyed
 * out and the application was held (a live run, 2026-12-20). What only Claude found, and is still
 * on the page, stays in the plan.
 */

const FORM = `<form>
  <label for="field-12">First name</label><input id="field-12" value="Ada">
  <input id="field-78" role="combobox" aria-label="Search" value="+44 GB">
  <div role="radiogroup" data-ac-ref="acc0x111">
    <div role="radio" aria-checked="false">Yes</div><div role="radio" aria-checked="false">No</div>
  </div>
</form>`;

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

const first = entry("#field-12", "First name");
const country = entry("#field-31", "x7Qp2LmZa");
const redrawn = entry("#field-78", "k9Wd3RtYb");
const consent = entry('[data-ac-ref="acc0x111"]', "Text message updates", {
  type: "radio",
  required: false,
  value: "No",
  optionValues: ["Yes", "No"],
  source: "claude:page",
});

function controller(replan: PlanEntry[]) {
  const events: string[] = [];
  const run = <T>(fn: unknown, args: unknown[]) => (fn as (...a: unknown[]) => T)(...args);
  const frame = { evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args) };
  const driver = Object.assign(Object.create(GenericDriver.prototype), {
    frame,
    readPage: async () => ({ fields: replan.map((e) => ({ ref: e.ref, label: e.label })) }),
  });
  const ctl = Object.assign(Object.create(RunController.prototype), {
    busy: false,
    closed: false,
    tabClosed: false,
    unattended: null,
    driver,
    pageStep: "Application",
    pageEntries: [first, country],
    leftAlone: new Set<string>(),
    started: new Map<string, number>(),
    early: { step: "Application", entries: [first, country, consent] },
    claudeFound: null,
    state: {
      steps: [{ seq: 1, entry: first, state: "done", value: "Ada" }],
      cursor: 0,
      paused: false,
      countdownSeconds: 0,
      autoApproved: true,
      phase: "filling",
    },
    job: { jobId: "job-1" },
    client: { planPage: async () => ({ entries: replan }) },
    trace: { event: (_kind: string, message: string) => events.push(message) },
    toWorkday: async () => false,
    logFinishedSteps: async () => {},
    snapshot: async () => {},
    readAlongside: () => {},
    clearTimer: () => {},
    emit: () => {},
    loop: () => {},
  });
  return { ctl, events };
}

const refs = (ctl: { state: { steps: { entry: PlanEntry }[] } }) =>
  ctl.state.steps.map((s) => s.entry.ref);

describe("the page planned again without Claude after a field was drawn again", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    document.body.innerHTML = FORM;
  });

  it("keeps the field only Claude's read found, still on the page", async () => {
    const { ctl, events } = controller([first, redrawn]);
    await ctl.takeEarly();
    expect(refs(ctl)).toContain(consent.ref);
    await ctl.nextPage("Application", { kind: "from", from: { ref: country.ref, label: country.label, nth: 0 } }, false);
    expect(refs(ctl)).toEqual([first.ref, redrawn.ref, consent.ref]);
    expect(ctl.pageEntries.map((e: PlanEntry) => e.ref)).toContain(consent.ref);
    expect(events.some((m) => /only Claude's read found are still on the page/.test(m))).toBe(true);
  });

  it("not when it's gone from the page, nor when the plain plan has it already", async () => {
    const { ctl } = controller([first, redrawn]);
    await ctl.takeEarly();
    document.querySelector("[role=radiogroup]")?.remove();
    await ctl.nextPage("Application", { kind: "from", from: { ref: country.ref, label: country.label, nth: 0 } }, false);
    expect(refs(ctl)).toEqual([first.ref, redrawn.ref]);

    const again = controller([first, redrawn, consent]);
    document.body.innerHTML = FORM;
    await again.ctl.takeEarly();
    await again.ctl.nextPage("Application", { kind: "from", from: { ref: country.ref, label: country.label, nth: 0 } }, false);
    expect(refs(again.ctl)).toEqual([first.ref, redrawn.ref, consent.ref]);
  });

  it("another page: nothing carried over", async () => {
    const { ctl } = controller([first]);
    await ctl.takeEarly();
    await ctl.nextPage("Next page", undefined, false);
    expect(refs(ctl)).toEqual([first.ref]);
  });
});
