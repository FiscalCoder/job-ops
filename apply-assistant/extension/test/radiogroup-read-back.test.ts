// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { shownValue } from "../src/fill/generic-page";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * A Yes/No question drawn as a radio group (role=radiogroup) whose radios the reader didn't
 * see: Claude's selector found the group, and the run filled the group itself. It read back
 * every choice's words ("YesNo"), never the checked one, so the dropdown way, Claude's steps
 * and Claude's takeover all saw "No" not set, though it was checked, and the job was held. The
 * group now reads its checked radio, and when its dropdown way finds no list, its own radios
 * are picked.
 */

if (!globalThis.CSS?.escape)
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return document.body;
  },
});

// No whitespace between the choices, as the page drew them: its words run together.
const FORM =
  '<form><span id="q-title">Are you currently employed by Example Corp?</span>' +
  '<div role="radiogroup" id="internal_check" aria-labelledby="q-title" data-ac-ref="acc0x101">' +
  '<div><input type="radio" name="ic" id="internal_check-Yes" value="yes"><label id="internal_check-Yes-label" for="internal_check-Yes">Yes</label></div>' +
  '<div><input type="radio" name="ic" id="internal_check-No" value="no"><label id="internal_check-No-label" for="internal_check-No">No</label></div>' +
  "</div></form>";
const REF = '[data-ac-ref="acc0x101"]';

const handle = (el: Element) => ({
  click: async () => (el as HTMLElement).click(),
  focus: async () => (el as HTMLElement).focus(),
  evaluate: async (fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => fn(el, ...a),
});
const frame = {
  $: async (s: string) => {
    const el = document.querySelector(s.replace(/^pierce\//, ""));
    return el ? handle(el) : null;
  },
  $$: async (s: string) => [...document.querySelectorAll(s.replace(/^pierce\//, ""))].map(handle),
  $eval: async (s: string, fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => {
    const el = document.querySelector(s.replace(/^pierce\//, ""));
    if (!el) throw new Error(`no ${s}`);
    return fn(el, ...a);
  },
  evaluate: async (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a),
};
const keyboard = { type: async () => undefined, press: async () => undefined, down: async () => undefined, up: async () => undefined, sendCharacter: async () => undefined };

function driver(): GenericDriver {
  const d = Object.create(GenericDriver.prototype) as GenericDriver;
  Object.assign(d as object, { frame, page: { keyboard, mouse: { click: async () => undefined } }, doneOnPage: new Set() });
  return d;
}
const entry = { ref: REF, label: "Are you currently employed by Example Corp?", type: "select", required: true } as unknown as PlanEntry;
const radio = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`);
// The dropdown way, as it ends on a radio group: no list opened, nothing picked.
const dropdownWay = () =>
  vi
    .spyOn(GenericDriver.prototype as unknown as { custom: () => Promise<unknown> }, "custom")
    .mockResolvedValue({ ok: false, reason: 'No choice matching "No"' });

beforeEach(() => {
  document.body.innerHTML = FORM;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a radio group filled as one field", () => {
  it("reads the checked radio's label, never every choice's words", async () => {
    expect(shownValue(REF)).toBe("");
    radio("internal_check-No")?.click();
    expect(shownValue(REF)).toBe("No");
    expect(await driver().readBack(entry)).toBe("No");
  });

  it("reads a group of role=radio items by the one that's checked", () => {
    document.body.innerHTML =
      '<div role="radiogroup" id="g"><div role="radio" aria-checked="false">Yes</div><div role="radio" aria-checked="true">No</div></div>';
    expect(shownValue("#g")).toBe("No");
  });

  it("a group with no radios in it reads its words as before", () => {
    document.body.innerHTML = '<div role="radiogroup" id="g">Pick one</div>';
    expect(shownValue("#g")).toBe("Pick one");
  });

  it("picks its own radio when the dropdown way finds no list", async () => {
    dropdownWay();
    const outcome = await driver().fill(entry, "No");
    expect(radio("internal_check-No")?.checked).toBe(true);
    expect(radio("internal_check-Yes")?.checked).toBe(false);
    expect(outcome).toEqual({ ok: true, result: 'picked "No"' });
  });

  it("puts a wrong pick right", async () => {
    dropdownWay();
    radio("internal_check-Yes")?.click();
    expect((await driver().fill(entry, "No")).ok).toBe(true);
    expect(radio("internal_check-No")?.checked).toBe(true);
  });

  it("leaves a dropdown that isn't a radio group, and one that worked, as they were", async () => {
    const custom = dropdownWay();
    document.body.innerHTML = '<div role="listbox" data-ac-ref="acc0x102"><input type="radio" id="r1"><label for="r1">No</label></div>';
    const other = { ...entry, ref: '[data-ac-ref="acc0x102"]' } as PlanEntry;
    expect(await driver().fill(other, "No")).toEqual({ ok: false, reason: 'No choice matching "No"' });
    expect(radio("r1")?.checked).toBe(false);
    document.body.innerHTML = FORM;
    custom.mockResolvedValue({ ok: true, result: 'set to "No"' });
    expect(await driver().fill(entry, "No")).toEqual({ ok: true, result: 'set to "No"' });
    expect(radio("internal_check-No")?.checked).toBe(false);
  });
});
