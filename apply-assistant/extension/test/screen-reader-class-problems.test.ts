// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

const problems = async (html: string) => {
  document.body.innerHTML = html;
  Element.prototype.checkVisibility = function (this: Element) {
    return !this.closest("[style*='display:none']");
  };
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  const driver = Object.create(GenericDriver.prototype);
  Object.defineProperty(driver, "frame", { value: { evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args) } });
  Object.defineProperty(driver, "errorSelector", { value: "[role='alert'], [class*='errorMessage' i]" });
  return (await driver.problems()) as string[];
};

// An upload part whose screen-reader alert always carries the field's message, moved off the page
// rather than clipped; the same message for people sits beside the field, hidden until it applies.
const offPage = "position:absolute;left:-10000px;top:auto";
const upload = (srClass: string, said = "This field is required") =>
  `<main><form><fieldset>
   <div class="${srClass}" role="alert" style="${offPage}">${said}</div>
   <label for="cv">Upload your resume *</label><input id="cv" type="file" aria-required="true">
   <span class="errorMessage" role="alert" style="display:none">(!) This field is required</span>
   <button type="submit">Continue</button></fieldset></form></main>`;

beforeEach(() => {
  delete (window as { __acHeardAnnouncements?: string[] }).__acHeardAnnouncements;
});

it("a screen-reader alert named so by its class, hidden off the page, isn't a problem on later reads", async () => {
  // Read once (right after the file went in), as before.
  expect(await problems(upload("screenReaderVisibility"))).toEqual(["This field is required"]);
  // The same words at review and before the click: nothing new.
  expect(await problems(upload("screenReaderVisibility"))).toEqual([]);
  expect(await problems(upload("screenReaderVisibility"))).toEqual([]);
});

it("other screen-reader class names count the same way", async () => {
  for (const name of ["sr-only", "visually-hidden", "screen-reader-text"]) {
    delete (window as { __acHeardAnnouncements?: string[] }).__acHeardAnnouncements;
    expect(await problems(upload(name))).toEqual(["This field is required"]);
    expect(await problems(upload(name))).toEqual([]);
  }
});

it("what that box says new, and the same words where a person sees them, still count", async () => {
  expect(await problems(upload("screenReaderVisibility"))).toEqual(["This field is required"]);
  expect(await problems(upload("screenReaderVisibility", "Example file type is not allowed"))).toEqual([
    "Example file type is not allowed",
  ]);
  // Off the page with no screen-reader class: counted every time, as before.
  expect(await problems(upload("notice"))).toEqual(["This field is required"]);
  expect(await problems(upload("notice"))).toEqual(["This field is required"]);
  // A visible alert with the same words: counted every time.
  const visible = `<div role="alert">This field is required</div>`;
  expect(await problems(visible)).toEqual(["This field is required"]);
  expect(await problems(visible)).toEqual(["This field is required"]);
});
