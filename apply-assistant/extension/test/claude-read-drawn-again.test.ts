// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * Claude's read alongside the fill began on the form as first drawn; right after, the site
 * changed its URL and drew the form again, its generated ids counting on (`#input-7` became
 * `#input-50`). The résumé's ref matched nothing, so the page was planned again from what's on
 * screen; then Claude's read came back and replaced that fresh plan with its old ids. "Country
 * code" wasn't found, the page's one plain re-read was spent, and the application was held (a
 * live run, 2026-12-19). Claude's refs that match nothing give way to the fresh plan's fields.
 */

const FORM = `<form>
  <label for="Contact_firstname">First name</label><input id="Contact_firstname" value="Ada">
  <label for="input-50">Country code</label><input id="input-50">
  <label for="input-59">Gender:</label><input id="input-59">
  <input type="checkbox" name="q_consent">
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

const first = entry("#Contact_firstname", "First name");
const oldCode = entry("#input-7", "Country code");
const oldGender = entry("#input-16", "Gender:");
const consent = entry('input[name="q_consent"]', "Yes", { type: "checkbox", value: "Yes", source: "claude:page" });
const code = entry("#input-50", "Country code");
const gender = entry("#input-59", "Gender:");

function controller(early: PlanEntry[], pageEntries: PlanEntry[]) {
  const events: string[] = [];
  const run = <T>(fn: unknown, args: unknown[]) => (fn as (...a: unknown[]) => T)(...args);
  const frame = { evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args) };
  const driver = Object.assign(Object.create(GenericDriver.prototype), { frame });
  const ctl = Object.assign(Object.create(RunController.prototype), {
    busy: false,
    closed: false,
    tabClosed: false,
    unattended: null,
    driver,
    pageStep: "Application",
    pageEntries,
    leftAlone: new Set<string>(),
    started: new Map<string, number>(),
    early: { step: "Application", entries: early },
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

describe("Claude's read alongside comes back after the page was drawn again", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    document.body.innerHTML = FORM;
  });

  it("fills the fresh plan's fields, not Claude's ids that match nothing now", async () => {
    const { ctl, events } = controller([first, oldCode, oldGender, consent], [first, code, gender]);
    expect(await ctl.takeEarly()).toBe(true);
    expect(refs(ctl)).toEqual([code.ref, gender.ref, consent.ref]);
    expect(ctl.claudeFound?.entries.map((e: PlanEntry) => e.ref)).toEqual([consent.ref]);
    expect(events.some((m) => /older than the page \(it was drawn again\)/.test(m))).toBe(true);
  });

  it("unchanged when every ref of Claude's is on the page", async () => {
    const { ctl, events } = controller([first, code, gender, consent], [first, code, gender]);
    await ctl.takeEarly();
    expect(refs(ctl)).toEqual([code.ref, gender.ref, consent.ref]);
    expect(events.some((m) => /older than the page/.test(m))).toBe(false);
  });

  it("unchanged when the plan in progress has nothing Claude's read doesn't name (the step's own re-read follows)", async () => {
    const { ctl, events } = controller([first, oldCode, consent], [first, oldCode]);
    await ctl.takeEarly();
    expect(refs(ctl)).toEqual([oldCode.ref, consent.ref]);
    expect(events.some((m) => /older than the page/.test(m))).toBe(false);
  });
});
