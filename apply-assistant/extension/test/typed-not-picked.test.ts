// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

/**
 * Oracle's Pin Code: the list was drawn again as its entry was clicked, and the retry took the
 * typed "12345" for an answer already given. Next went on, and the site refused the whole
 * application at Submit: "The Pin Code field is required."
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).closest("[hidden]") ? null : document.body;
  },
});

/** A search list showing "12345", with its choices open or closed; counts what's picked. */
function pinCode(state: { expanded: boolean; invalid: boolean }) {
  document.body.innerHTML =
    `<form><label for="pin">Pin Code</label>` +
    `<input id="pin" role="combobox" aria-autocomplete="list" aria-expanded="${state.expanded}" aria-invalid="${state.invalid}" value="12345">` +
    `<div role="listbox" ${state.expanded ? "" : "hidden"}><div role="option" aria-selected="false">12345, SPRINGFIELD</div></div></form>`;
  const input = document.querySelector<HTMLInputElement>("#pin") as HTMLInputElement;
  const list = document.querySelector<HTMLElement>("[role=listbox]") as HTMLElement;
  const picks: string[] = [];
  const open = (on: boolean) => {
    list.hidden = !on;
    input.setAttribute("aria-expanded", String(on));
  };
  list.addEventListener("click", () => {
    picks.push("12345");
    input.value = "12345";
    input.setAttribute("aria-invalid", "false");
    open(false);
  });
  const handle = (el: Element) => ({
    evaluate: async (fn: (e: Element) => unknown) => fn(el),
    click: async () => (el as HTMLElement).click(),
  });
  const frame = {
    evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
    $: async () => handle(input),
    $$: async (css: string) => [...document.querySelectorAll(css)].map(handle),
    $$eval: async (css: string, fn: (els: Element[]) => unknown) => fn([...document.querySelectorAll(css)]),
    $eval: async (_: string, fn: (el: Element) => unknown) => fn(input),
  };
  const page = {
    keyboard: {
      press: async (key: string) => {
        if (key === "Backspace") input.value = input.value.slice(0, -1);
      },
      sendCharacter: async (text: string) => {
        input.value += text;
        open(true);
      },
    },
  };
  const driver = Object.assign(Object.create(GenericDriver.prototype), { frame, page });
  const fill = () => driver.combobox({ ref: "#pin", label: "Pin Code" }, ["12345"]);
  return { fill, picks, input };
}

it("text left in a list that's still open was never picked: it's picked now", async () => {
  const { fill, picks, input } = pinCode({ expanded: true, invalid: false });
  expect(await fill()).toEqual({ ok: true, result: 'set to "12345"' });
  expect([picks.length, input.value]).toEqual([1, "12345"]);
});

it("text the page marks as wrong is picked again", async () => {
  const { fill, picks } = pinCode({ expanded: false, invalid: true });
  expect((await fill()).ok).toBe(true);
  expect(picks).toHaveLength(1);
});

it("a closed list showing your answer, with no error, is left as it is", async () => {
  const { fill, picks } = pinCode({ expanded: false, invalid: false });
  expect(await fill()).toEqual({ ok: true, result: "already set" });
  expect(picks).toHaveLength(0);
});
