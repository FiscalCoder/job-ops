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
  Object.defineProperty(driver, "errorSelector", { value: "[role='alert']" });
  return (await driver.problems()) as string[];
};

// Oracle's own markup (Emerson): the offer to fill the form from a resume, failed, above the form.
const NOTICE = "We couldn't import your profile. Try again or complete your job application manually. Import Profile Again";
const offer = (said = NOTICE) => `<div role="alert"><p>${said}</p></div>`;
const attached = (style = "") =>
  `<div class="attachment-upload-button__filled" style="${style}"><button type="button">Resume_Emerson.pdf</button><button type="button">Remove Resume</button></div>`;

beforeEach(() => {
  delete (window as { __acHeardAnnouncements?: string[] }).__acHeardAnnouncements;
});

it("an import that failed isn't a problem while the resume itself is attached", async () => {
  expect(await problems(offer() + attached())).toEqual([]);
  expect(await problems(offer("We couldn’t import your profile. Try again.") + attached())).toEqual([]);
});

it("it still is when no resume shows on the page", async () => {
  expect(await problems(offer())).toEqual([NOTICE]);
  expect(await problems(offer() + attached("display:none"))).toEqual([NOTICE]);
  expect(await problems(`${offer()}<a href="/poster.pdf">poster.pdf</a>`)).toEqual([NOTICE]);
});

it("other messages, and a field named in the same notice, still count", async () => {
  const both = "We couldn't import your profile. The Country field is required.";
  expect(await problems(offer(both) + attached())).toEqual([both]);
  expect(await problems(`${offer()}${attached()}<div role="alert">Enter a phone number</div>`)).toEqual(["Enter a phone number"]);
});
