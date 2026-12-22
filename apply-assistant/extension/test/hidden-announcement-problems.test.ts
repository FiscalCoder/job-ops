// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

const problems = async (html: string) => {
  document.body.innerHTML = html;
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  const driver = Object.create(GenericDriver.prototype);
  Object.defineProperty(driver, "frame", { value: { evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args) } });
  Object.defineProperty(driver, "errorSelector", { value: "[role='alert'], .error-message" });
  return (await driver.problems()) as string[];
};

// What sites use to keep text for screen readers only: a box clipped to one pixel.
const srOnly =
  "border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;width:1px";
const notice = "Your details were read.Example Field A is required. Example Field B is required.";
const announcer = (text: string) => `<div role="alert" class="announcer" style="${srOnly}">${text}</div>`;
const step = (label: string, value = "Example") =>
  `<main><form><label for="f">${label}</label><input id="f" required value="${value}"><button type="button">Next</button></form></main>`;

beforeEach(() => {
  delete (window as { __acHeardAnnouncements?: string[] }).__acHeardAnnouncements;
});

it("an old screen-reader-only announcement the site never clears isn't a problem on later reads", async () => {
  // Read once when it appears (a resume import), as before.
  expect(await problems(step("Example Field A") + announcer(notice))).toEqual([notice]);
  // The same words still there at review, on the next step and before Submit: nothing new.
  expect(await problems(step("Example Field A") + announcer(notice))).toEqual([]);
  expect(await problems(step("Example Field B") + announcer(notice))).toEqual([]);
  expect(await problems(step("Example Field C") + announcer(` ${notice}\n`))).toEqual([]);
});

it("what the hidden box says new, visible messages and empty required fields still count every time", async () => {
  expect(await problems(step("Example Field A") + announcer(notice))).toEqual([notice]);
  // Something new in the hidden box (the site refusing the click): counted.
  expect(await problems(step("Example Field B") + announcer("Example Field C is required."))).toEqual([
    "Example Field C is required.",
  ]);
  // The same words shown where a person sees them: counted at every read.
  const visible = `<div role="alert">${notice}</div>`;
  expect(await problems(step("Example Field A") + visible)).toEqual([notice]);
  expect(await problems(step("Example Field A") + visible)).toEqual([notice]);
  // A required field left empty: counted beside an old announcement.
  expect(await problems(step("Example Field B", "") + announcer(notice))).toEqual([
    "Required and still empty: Example Field B",
  ]);
});
