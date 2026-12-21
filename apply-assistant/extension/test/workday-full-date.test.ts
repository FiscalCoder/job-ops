// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanEntry } from "../src/fill/supervisor";
import { WorkdayDriver } from "../src/fill/workday-driver";

/**
 * A required Workday questionnaire date ("When are you available to start?") has Month, Day
 * and Year spin buttons. The driver only typed month and year ("09/2025", "2019"), so a full
 * date answer ("2099-03-15") went into the year alone and the page refused "Required and still
 * empty: Month, Day, Year". Each part is now typed into its own spin button, by name.
 */

if (!globalThis.CSS?.escape)
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });

const REF = "primaryQuestionnaire--q1";
const spin = (part: string, empty: string) =>
  `<div aria-hidden="true" data-automation-id="${part}-display">${empty}</div>` +
  `<input role="spinbutton" aria-required="true" data-automation-id="${part}-input" value="">`;
const question = (sections: string) =>
  `<div data-automation-id="formField-q1" data-fkit-id="${REF}"><fieldset><legend><p>When are you available to start?<abbr>*</abbr></p></legend>` +
  `<div role="group" data-automation-id="dateInputWrapper">${sections}</div></fieldset></div>`;

// Like Workday: the spin button's input has no size, clicking the "MM" it shows focuses it, and
// what you type shows in place of "MM".
document.addEventListener("click", (e) => {
  const display = (e.target as Element).closest("[data-automation-id$='-display']");
  (display?.nextElementSibling as HTMLElement | null)?.focus();
});
const handle = (el: Element) => ({
  click: async () => (el as HTMLElement).click(),
  focus: async () => (el as HTMLElement).focus(),
  evaluate: async (fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => fn(el, ...a),
});
const frame = {
  $: async (s: string) => {
    const el = document.querySelector(s);
    return el ? handle(el) : null;
  },
  $$: async (s: string) => [...document.querySelectorAll(s)].map(handle),
  $eval: async (s: string, fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => {
    const el = document.querySelector(s);
    if (!el) throw new Error(`no ${s}`);
    return fn(el, ...a);
  },
  $$eval: async (s: string, fn: (els: Element[], ...a: unknown[]) => unknown, ...a: unknown[]) =>
    fn([...document.querySelectorAll(s)], ...a),
  evaluate: async (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a),
};
const keyboard = {
  type: async (text: string) => {
    const input = document.activeElement as HTMLInputElement | null;
    if (!input || input.getAttribute("role") !== "spinbutton") return;
    input.value += text;
    if (input.previousElementSibling) input.previousElementSibling.textContent = input.value;
  },
  press: async () => undefined,
};

function driver(): WorkdayDriver {
  const d = Object.create(WorkdayDriver.prototype) as WorkdayDriver;
  Object.assign(d as object, { frame, page: { keyboard } });
  return d;
}
const entry = { ref: REF, label: "When are you available to start?", type: "text" } as unknown as PlanEntry;
const shown = (part: string) =>
  document.querySelector(`[data-automation-id='${part}-display']`)?.textContent;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Workday questionnaire date", () => {
  it("types month, day and year of a full date into their own spin buttons", async () => {
    document.body.innerHTML = question(
      `${spin("dateSectionMonth", "MM")}/${spin("dateSectionDay", "DD")}/${spin("dateSectionYear", "YYYY")}`,
    );
    const outcome = await driver().fill(entry, "2099-03-15");
    expect(outcome).toEqual({ ok: true, result: "set to 03/15/2099" });
    expect(shown("dateSectionMonth")).toBe("03");
    expect(shown("dateSectionDay")).toBe("15");
    expect(shown("dateSectionYear")).toBe("2099");
    expect(await driver().readBack(entry)).toBe("03/15/2099");
  });

  it("finds each part by name when the page shows the day first", async () => {
    document.body.innerHTML = question(
      `${spin("dateSectionDay", "DD")}/${spin("dateSectionMonth", "MM")}/${spin("dateSectionYear", "YYYY")}`,
    );
    const outcome = await driver().fill(entry, "03/15/2099");
    expect(outcome.ok).toBe(true);
    expect(shown("dateSectionDay")).toBe("15");
    expect(shown("dateSectionMonth")).toBe("03");
  });

  it("a month-and-year box still takes month and year as before", async () => {
    document.body.innerHTML = question(`${spin("dateSectionMonth", "MM")}/${spin("dateSectionYear", "YYYY")}`);
    expect(await driver().fill(entry, "09/2025")).toEqual({ ok: true, result: "set to 09/2025" });
    document.body.innerHTML = question(`${spin("dateSectionMonth", "MM")}/${spin("dateSectionYear", "YYYY")}`);
    expect(await driver().fill(entry, "2099-03-15")).toEqual({ ok: true, result: "set to 03/2099" });
  });
});
