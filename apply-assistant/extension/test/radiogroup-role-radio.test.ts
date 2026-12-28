// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { shownValue } from "../src/fill/generic-page";
import type { PlanEntry } from "../src/fill/supervisor";

// A Yes/No group of role=radio buttons (Radix) with hidden stand-in radios: clicking the stand-ins
// chose nothing and Submit was refused ("Choose Yes or No."). Now its button is clicked.
if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });

const REF = '[data-ac-ref="acc0x201"]';
let choice = "";
/** The page, and its script: the choice lives in it; the buttons show it; the stand-ins copy it. */
function draw(standIn: boolean, body?: string): void {
  const item = (v: string, words: string) =>
    `<div><button type="button" role="radio" aria-checked="false" value="${v}" id="r-${v}"></button>` +
    (standIn ? `<input type="radio" aria-hidden="true" tabindex="-1" value="${v}" style="pointer-events:none;opacity:0">` : "") +
    `<label for="r-${v}">${words}</label></div>`;
  document.body.innerHTML =
    body ?? `<form><div role="radiogroup" data-ac-ref="acc0x201">${item("yes", "Yes")}${item("no", "No")}</div></form>`;
  choice = "";
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")];
  for (const b of buttons)
    b.addEventListener("click", () => {
      choice = b.value;
      for (const o of buttons) {
        o.setAttribute("aria-checked", String(o === b));
        if (o.nextElementSibling instanceof HTMLInputElement) o.nextElementSibling.checked = o === b;
      }
    });
}

const handle = (el: Element) => ({
  click: async () => (el as HTMLElement).click(),
  evaluate: async (fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => fn(el, ...a),
});
const find = (s: string) => document.querySelector(s.replace(/^pierce\//, ""));
const frame = {
  $: async (s: string) => (find(s) ? handle(find(s) as Element) : null),
  $$: async (s: string) => [...document.querySelectorAll(s.replace(/^pierce\//, ""))].map(handle),
  $eval: async (s: string, fn: (el: Element) => unknown) => fn(find(s) as Element),
  evaluate: async (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a),
};
const blank = () => Object.create(GenericDriver.prototype) as GenericDriver;
const driver = () => ((d) => Object.assign(d as object, { frame, page: {}, doneOnPage: new Set() }) && d)(blank());
const entry = { ref: REF, label: "Have you shipped a product built with Example Toolkit?", type: "select", required: true } as unknown as PlanEntry;
// The dropdown way, as it ends on a radio group: no list opened, nothing picked.
const dropdownWay = (outcome: object = { ok: false, reason: 'No choice matching "No"' }) =>
  vi.spyOn(GenericDriver.prototype as unknown as { custom: () => Promise<unknown> }, "custom").mockResolvedValue(outcome);

afterEach(() => vi.restoreAllMocks());

describe("a radio group drawn as role=radio buttons", () => {
  // Here the stand-in is ticked by script and reads back "picked", as off screen in Chrome.
  it("clicks the button worded like the answer, past its hidden stand-in radios", async () => {
    draw(true);
    dropdownWay();
    expect(await driver().fill(entry, "No")).toEqual({ ok: true, result: 'picked "No"' });
    expect(choice).toBe("no");
    expect(await driver().readBack(entry)).toBe("No");
  });

  it("does the same with no stand-in radios, and reads back by its <label for>", async () => {
    draw(false);
    dropdownWay();
    expect(await driver().fill(entry, "Yes")).toEqual({ ok: true, result: 'picked "Yes"' });
    expect(choice).toBe("yes");
    expect(shownValue(REF)).toBe("Yes");
  });

  it("a choice no button words fails, saying why; a way before that worked, and a group of no buttons, are left as they were", async () => {
    draw(true);
    const custom = dropdownWay();
    const failed = await driver().fill(entry, "Maybe later");
    expect(failed).toMatchObject({ ok: false, reason: expect.stringContaining('no choice matching "Maybe later"') });
    expect(choice).toBe("");
    document.querySelector<HTMLButtonElement>("#r-yes")?.click();
    custom.mockResolvedValue({ ok: true, result: 'set to "Yes"' });
    expect(await driver().fill(entry, "Yes")).toEqual({ ok: true, result: 'set to "Yes"' });
    expect(choice).toBe("yes");
    draw(false, `<div role="radiogroup" data-ac-ref="acc0x201">Pick one</div>`);
    custom.mockResolvedValue({ ok: false, reason: 'No choice matching "No"' });
    expect(await driver().fill(entry, "No")).toEqual({ ok: false, reason: 'No choice matching "No"' });
  });
});
