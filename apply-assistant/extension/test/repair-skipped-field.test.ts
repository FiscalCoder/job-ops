// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * A required Yes/No question the reader named by its first choice ("Yes", not required) was
 * left out of the plan as optional. Next was refused ("This is a required field") and the page's
 * repair was asked, but only with the fields being filled: Claude said the question "isn't in
 * the field list", and the application was held (a live run, 2026-12-20). The plan's skipped
 * fields still on the page are offered to the repair too, after the rest, with their choices.
 */

const entry = (ref: string, label: string, extra: Partial<PlanEntry> = {}): PlanEntry =>
  ({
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

const name = entry("#name", "Full name", { value: "Testy" });
const prior = entry('input[name="prior"]', "Yes", {
  type: "radio",
  required: false,
  status: "skip",
  value: null,
  source: "question",
  reason: "Optional",
});
const hidden = entry("#src", "Source", { status: "skip", value: null, source: "hidden", reason: "Filled by the page" });
const gone = entry('input[name="gone"]', "No", { type: "radio", required: false, status: "skip", value: null, source: "question" });

const ERROR = "Have you been employed by Example Corp in the past?*YesNoThis is a required field";

function controller(fixes: { ref: string; value: string }[]) {
  const asked: { fields: { ref: string; options: string[] }[] }[] = [];
  const pages: { entries: PlanEntry[]; all: PlanEntry[] }[] = [];
  const driver = Object.assign(Object.create(GenericDriver.prototype), {
    readBack: async (e: PlanEntry) => (e.ref === name.ref ? "Testy" : ""),
    problems: async () => [ERROR],
    readPage: async () => ({
      system: "generic",
      step: "Apply",
      sections: [],
      fields: [
        { ref: name.ref, key: "name", label: "Full name", kind: "text", required: true, options: [] },
        { ref: prior.ref, key: "prior", label: "Yes", kind: "radio", required: false, options: ["Yes", "No"] },
        { ref: hidden.ref, key: "src", label: "Source", kind: "dropdown", required: false, options: ["Web"] },
      ],
    }),
  });
  const ctl = Object.assign(Object.create(RunController.prototype), {
    unattended: { autoApprove: true },
    driver,
    sent: false,
    claudeSpent: false,
    problems: [ERROR],
    pageStep: "Apply",
    repaired: new Set<string>(),
    answeredProblems: [],
    pageEntries: [name],
    state: { steps: [], cursor: 0, paused: false, countdownSeconds: 0, autoApproved: true, phase: "review" },
    job: { jobId: "job-1" },
    client: {
      repair: async (_job: string, body: { fields: { ref: string; options: string[] }[] }) => {
        asked.push(body);
        return { fixes, why: "stub" };
      },
    },
    trace: { event: () => {} },
    nextPage: async (_s: string, _c: unknown, _cl: boolean, _n: unknown, pre: { entries: PlanEntry[]; all: PlanEntry[] }) => {
      pages.push(pre);
    },
  });
  return { ctl, asked, pages };
}

describe("the site refuses a page over a field the plan skipped", () => {
  it("offers the skipped field still on the page to the repair, and fills Claude's answer", async () => {
    const { ctl, asked, pages } = controller([{ ref: prior.ref, value: "No" }]);
    ctl.pageSkipped = [prior, hidden, gone];
    expect(await ctl.repairPage()).toBe(true);
    const fields = asked[0]?.fields ?? [];
    expect(fields.map((f) => f.ref)).toEqual([name.ref, prior.ref]);
    expect(fields[1]?.options).toEqual(["Yes", "No"]);
    const fixed = pages[0]?.entries[0];
    expect(fixed).toMatchObject({ ref: prior.ref, status: "fill", value: "No", source: "claude:repair" });
    expect(pages[0]?.all.map((e) => e.ref)).toEqual([name.ref, prior.ref]);
  });

  it("a page with nothing skipped asks as before", async () => {
    const { ctl, asked } = controller([]);
    ctl.pageSkipped = [];
    expect(await ctl.repairPage()).toBe(false);
    expect(asked[0]?.fields.map((f) => f.ref)).toEqual([name.ref]);
  });
});
