// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { readGenericPage } from "../src/fill/generic-page";
import type { PlanEntry } from "../src/fill/supervisor";

/**
 * Oracle's Yes / No questions are two buttons (role=radio) and no input. The reader didn't see
 * them, nothing said they were empty, and Submit was refused: "You have 4 issues that need to be
 * fixed" (Emerson, 2027-01-01).
 */
const question = (words: string, required = true, checked = "") => `
  <div class="input-row input-row--has-picker"><label class="input-row__label${required ? " input-row__label--required" : ""}"><span>${words}</span></label>
    <div><ul role="radiogroup" aria-label="${words}">${["Yes", "No"]
      .map((o) => `<li role="presentation"><button type="button" role="radio" aria-checked="${o === checked}"><span> ${o}</span></button></li>`)
      .join("")}</ul></div></div>`;
const PAGE = `<form><div><label for="n">Full Name</label><input id="n" value="Ada Example"></div>
  ${question("Are you able to communicate in English?")}${question("Do you have relatives here?", false)}${question("Have you worked here?", true, "No")}</form>`;

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  document.body.innerHTML = PAGE;
});

const driver = () => {
  const handle = (el: Element) => ({
    click: async () => (el as HTMLElement).click(),
    evaluate: async (fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => fn(el, ...a),
  });
  const frame = {
    $: async (s: string) => (document.querySelector(s) ? handle(document.querySelector(s) as Element) : null),
    $$: async (s: string) => [...document.querySelectorAll(s)].map(handle),
    $eval: async (s: string, fn: (el: Element) => unknown) => fn(document.querySelector(s) as Element),
    evaluate: async (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a),
  };
  return Object.assign(Object.create(GenericDriver.prototype) as object, { frame, page: {}, doneOnPage: new Set(), errorSelector: ".error" }) as unknown as GenericDriver;
};

it("reads them as questions with their choices, in the page's order", () => {
  expect(readGenericPage().fields.map((f) => [f.label, f.kind, f.required, f.options, f.value])).toEqual([
    ["Full Name", "text", false, [], "Ada Example"],
    ["Are you able to communicate in English?", "radio", true, ["Yes", "No"], undefined],
    ["Do you have relatives here?", "radio", false, ["Yes", "No"], undefined],
    ["Have you worked here?", "radio", true, ["Yes", "No"], "No"],
  ]);
});

it("a required one left empty is a problem before Submit, an optional or answered one isn't", async () => {
  expect(await driver().problems()).toEqual(["Required and still empty: Are you able to communicate in English?"]);
});

it("clicks the answer's own button, never the group", async () => {
  const list = vi.spyOn(GenericDriver.prototype as unknown as { custom: () => Promise<unknown> }, "custom");
  const field = readGenericPage().fields[1];
  document.querySelectorAll("[role=radio]")[0]?.addEventListener("click", (e) => (e.currentTarget as Element).setAttribute("aria-checked", "true"));
  const entry = { ref: field?.ref, label: field?.label, type: "select", required: true } as unknown as PlanEntry;
  expect(await driver().fill(entry, "Yes")).toEqual({ ok: true, result: 'picked "Yes"' });
  expect(list).not.toHaveBeenCalled();
  expect(await driver().problems()).toEqual([]);
});
