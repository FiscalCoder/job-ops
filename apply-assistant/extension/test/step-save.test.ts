// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { readOnward } from "../src/unattended/page-parts";

/**
 * Signed in, Avature (Tesco) words its form's only button "Save" on "step 2 of 4": the run found no
 * Next, and had pressed it before the review already, as if it saved one entry.
 */

beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = () => ({ width: 90, height: 30 }) as DOMRect;
});

/** `step`: how far along the page says it is, as Avature marks it for screen readers only. */
const page = (step: number | null, buttons: string) => {
  const marked = step && `<progress aria-current="step" aria-valuemin="1" aria-valuemax="4" aria-valuenow="${step}"></progress>`;
  document.body.innerHTML = `${marked ?? ""}<form><label>Employer <input value="Acme"></label><label>Job title <input value="Engineer"></label>
    <div><button type="reset">Cancel</button>${buttons}</div></form><input aria-label="Language">`;
};
const SAVE = `<button type="submit" id="save">Save</button>`;

describe("a step's only button, worded Save", () => {
  it("goes on to the next step, and on the last one is the Submit", () => {
    page(2, SAVE);
    expect(readOnward()).toMatchObject({ kind: "next", text: "Save" });
    page(4, SAVE);
    expect(readOnward()).toMatchObject({ kind: "submit", text: "Save" });
  });

  it("is no way on beside a real one, off a numbered step, or when several are", () => {
    page(2, `${SAVE}<button type="button">Next</button>`);
    expect(readOnward()).toMatchObject({ kind: "next", text: "Next" });
    page(null, SAVE);
    expect(readOnward()).toBeNull();
    page(2, SAVE + SAVE);
    expect(readOnward()).toBeNull();
  });

  it("is left alone when entries are saved; an entry's own Save isn't", async () => {
    const clicked: string[] = [];
    const handle = (el: Element | null) => el && { click: async () => void clicked.push(el.id), evaluate: async (fn: (e: Element) => unknown) => fn(el), asElement: () => handle(el) };
    const frame = {
      evaluate: async (fn: unknown, ...args: unknown[]) => (typeof fn === "string" ? (0, eval)(fn) : (fn as (...a: unknown[]) => unknown)(...args)),
      evaluateHandle: async (fn: (...a: unknown[]) => Element | null, ...args: unknown[]) => handle(fn(...args)),
      $: async (css: string) => handle(document.querySelector(css)),
    };
    const driver = Object.assign(Object.create(GenericDriver.prototype), { frame, onPage: async () => false });
    page(2, SAVE);
    expect(await driver.saveEntries()).toEqual([]);
    page(2, `${SAVE}<button type="button">Next</button>`);
    expect(await driver.saveEntries()).toEqual(["Save"]);
    expect(clicked).toEqual(["save"]);
  });
});
