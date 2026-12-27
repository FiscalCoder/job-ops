// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A searchable dropdown whose own box shows its pick (a hosted careers site's select): filled again, your
 * answer was typed and found nothing, its search was cleared key by key, which emptied the box,
 * and the list's mark on the pick read as "already selected". Escape closed the list, the box
 * stayed empty, and the run was held: "Degree is empty again". The pick is now clicked again
 * when the box reads empty after that; a box that still shows it is left as it was.
 */

vi.mock("../src/fill/options", async (original) => ({
  ...(await original<typeof import("../src/fill/options")>()),
  OPTION_WAIT_MS: 300,
}));

const { GenericDriver } = await import("../src/fill/generic-driver");
type Driver = import("../src/fill/generic-driver").GenericDriver;
type Entry = import("../src/fill/supervisor").PlanEntry;

if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).isConnected ? document.body : null;
  },
});

const CHOICES = ["Associate of Engineering", "BS - Bachelor of Science", "MS - Master of Science", "PhD - Doctor of Philosophy"];
const PICKED = "MS - Master of Science";

/** The widget: its list drawn inside it while open, the pick marked; only a click on a choice picks. */
function mount(picked: string | null, escapeShowsPick: boolean) {
  document.body.innerHTML = `<form>
    <label for="deg">Degree</label>
    <div class="cx-select-container" id="box"><div class="input-field-container"><div class="input-field-container__left">
      <input id="deg" type="text" role="combobox" aria-autocomplete="list" aria-controls="deg-listbox" class="cx-select-input">
    </div></div></div>
    <label for="major">Major</label><input id="major" type="text">
  </form>`;
  const state = { picked, clicks: 0 };
  const input = document.querySelector<HTMLInputElement>("#deg")!;
  const box = document.querySelector<HTMLElement>("#box")!;
  input.value = picked ?? "";
  let list: HTMLElement | null = null;
  const close = () => {
    list?.remove();
    list = null;
  };
  const draw = () => {
    close();
    const query = input.value.trim().toLowerCase();
    const shown = query && input.value !== state.picked ? CHOICES.filter((c) => c.toLowerCase().includes(query)) : CHOICES;
    list = document.createElement("ul");
    list.id = "deg-listbox";
    list.setAttribute("role", "grid");
    if (!shown.length) list.innerHTML = `<li class="no-results">No results found</li>`;
    for (const choice of shown) {
      const row = document.createElement("li");
      row.setAttribute("role", "row");
      row.className = `cx-select__list-item${choice === state.picked ? " cx-select__list-item--selected" : ""}`;
      row.innerHTML = `<div role="gridcell">${choice}</div>`;
      row.addEventListener("click", () => {
        state.clicks++;
        state.picked = choice;
        input.value = choice;
        close();
      });
      list.append(row);
    }
    box.append(list);
  };
  input.addEventListener("click", draw);
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      close();
      if (escapeShowsPick) input.value = state.picked ?? "";
    }
    if (e.key === "ArrowDown" && !list) draw();
  });
  return { state, input };
}

const handle = (el: Element) => ({
  click: async () => {
    (el as HTMLElement).focus?.();
    (el as HTMLElement).click();
  },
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
const focused = () => document.activeElement as HTMLInputElement | null;
const keyboard = {
  press: async (key: string) => {
    const el = focused();
    if (!el) return;
    if (key === "Backspace") {
      el.value = el.value.slice(0, -1);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } else el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  },
  sendCharacter: async (text: string) => {
    const el = focused();
    if (!el) return;
    el.value += text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  },
  type: async () => undefined,
  down: async () => undefined,
  up: async () => undefined,
};

function driver() {
  const d = Object.create(GenericDriver.prototype) as Driver;
  Object.assign(d as object, {
    frame,
    page: { keyboard, url: () => "https://jobs.example.com/apply/section/2", mouse: { click: async () => undefined } },
    doneOnPage: new Set(),
    revealed: new Set(),
    chooser: null,
  });
  return d;
}
// The resume's degree, which the list words as a Master of Science (as picked by hand before).
const entry = { ref: "#deg", label: "Degree", type: "text", required: true } as unknown as Entry;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("a dropdown whose box shows its pick, filled again", () => {
  it("picks it again when clearing its search left the box empty", async () => {
    const { state, input } = mount(PICKED, false);
    const outcome = await driver().fill(entry, "PG Diploma");
    expect(outcome.ok).toBe(true);
    expect(input.value).toBe(PICKED);
    expect(await driver().readBack(entry)).toBe(PICKED);
    expect(state.picked).toBe(PICKED);
  }, 30_000);

  it("leaves a box that still shows the pick as it was, with no second click", async () => {
    const { state, input } = mount(PICKED, true);
    const outcome = await driver().fill(entry, "PG Diploma");
    expect(outcome).toEqual({ ok: true, result: `picked "${PICKED}"; already selected` });
    expect(input.value).toBe(PICKED);
    expect(state.clicks).toBe(0);
  }, 30_000);

  it("picks it the first time as before", async () => {
    const { state, input } = mount(null, false);
    const outcome = await driver().fill(entry, "PG Diploma");
    expect(outcome).toEqual({ ok: true, result: `picked "${PICKED}"` });
    expect(input.value).toBe(PICKED);
    expect(state.clicks).toBe(1);
  }, 30_000);
});
