// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * Rails' check_box writes a hidden input with the box's name just before the box, so an unticked
 * box still sends "0". The plan's ref for the box was by that name (input[name="…"]), which finds
 * the hidden input first: the fill threw "Node is either not clickable or not an Element", and
 * the field read "0" even after the box was ticked, so the run was held. The box beside it is
 * now ticked, and read, instead.
 */

if (!globalThis.CSS?.escape)
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLInputElement).type === "hidden" ? null : document.body;
  },
});

const FORM = `<form>
  <h3>3. Send your application</h3>
  <input name="application[consent]" type="hidden" value="0">
  <input type="checkbox" value="1" name="application[consent]" id="application_consent" required>
  <label for="application_consent">(Required) Allow us to process your personal information.</label>
</form>`;
const REF = 'input[name="application[consent]"]';
const WANTED = ["(Required) Allow us to process your personal information."];

// Like Puppeteer: a hidden input has no box to click.
const handle = (el: Element) => ({
  click: async () => {
    if ((el as HTMLInputElement).type === "hidden")
      throw new Error("Node is either not clickable or not an Element");
    (el as HTMLElement).click();
  },
  focus: async () => (el as HTMLElement).focus(),
  evaluate: async (fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => fn(el, ...a),
});
const frame = {
  $: async (s: string) => {
    const el = document.querySelector(s.replace(/^pierce\//, ""));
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
const keyboard = { type: async () => undefined, press: async () => undefined, down: async () => undefined, up: async () => undefined, sendCharacter: async () => undefined };

function driver(): GenericDriver {
  const d = Object.create(GenericDriver.prototype) as GenericDriver;
  Object.assign(d as object, { frame, page: { keyboard, mouse: { click: async () => undefined } }, doneOnPage: new Set() });
  return d;
}
const entry = { ref: REF, label: "3. Send your application", type: "multiselect", required: true } as unknown as PlanEntry;
const box = () => document.querySelector<HTMLInputElement>("#application_consent");

beforeEach(() => {
  document.body.innerHTML = FORM;
});

describe("a checkbox with a hidden input of its name before it (Rails)", () => {
  it("reads what the box shows, not the hidden input's 0", async () => {
    expect(await driver().readBack(entry)).toBe("");
    box()?.click();
    expect(await driver().readBack(entry)).toBe(WANTED[0]);
  });

  it("ticks the box when the ref finds the hidden input first", async () => {
    const outcome = await driver().fill(entry, WANTED);
    expect(box()?.checked).toBe(true);
    expect(outcome.ok).toBe(true);
    expect(await driver().readBack(entry)).toBe(WANTED[0]);
  });

  it("a hidden input alone still reads its own value", async () => {
    document.body.innerHTML = `<input type="hidden" name="token" value="abc">`;
    expect(await driver().readBack({ ...entry, ref: 'input[name="token"]' } as PlanEntry)).toBe("abc");
  });
});

describe("a lone checkbox with no words of its own (Avature)", () => {
  // Its question is in a description beside it: ticked, it read back as its value, "1".
  const lone = { ...entry, ref: "#ack", label: "Tick the box above to confirm you have read the notice" } as PlanEntry;
  const form = (boxes: string) => {
    document.body.innerHTML = `<form><p>Tick the box above to confirm you have read the notice</p>${boxes}</form>`;
  };

  it("reads as its question once ticked, and as nothing before", async () => {
    form(`<input type="checkbox" id="ack" value="1"><label for="ack"></label>`);
    expect(await driver().readBack(lone)).toBe("");
    document.querySelector<HTMLInputElement>("#ack")?.click();
    expect(await driver().readBack(lone)).toBe(lone.label);
  });

  it("one with words, or one of several, still reads what it says", async () => {
    form(`<input type="checkbox" id="ack" value="1" checked><label for="ack">I agree</label>`);
    expect(await driver().readBack(lone)).toBe("I agree");
    form(`<input type="checkbox" name="n" value="1" checked><input type="checkbox" name="n" value="2">`);
    expect(await driver().readBack({ ...lone, ref: 'input[name="n"]' } as PlanEntry)).toBe("1");
  });
});
