// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { stillShown } from "../src/fill/trusted";

const driverOn = () => {
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  const driver = Object.create(GenericDriver.prototype);
  Object.defineProperty(driver, "frame", { value: { evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args) } });
  Object.defineProperty(driver, "errorSelector", { value: "[role='alert'], .error-message" });
  return driver as GenericDriver;
};

const srOnly =
  "border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;width:1px";
const signature = (value: string, error: boolean) =>
  `<main><form><label for="sig">Example Signature</label><input id="sig" aria-required="true" value="${value}">` +
  (error ? `<p role="alert">The Example Signature field is required.</p>` : "") +
  `<button type="button">Submit</button></form></main>`;

beforeEach(() => {
  delete (window as { __acHeardAnnouncements?: string[] }).__acHeardAnnouncements;
});

it("a message the page takes back a moment after the field was typed doesn't hold the page", async () => {
  const driver = driverOn();
  // Read right after typing: the late check hasn't run, its old message is still under the field.
  document.body.innerHTML = signature("Ada Example", true);
  const said = await driver.problems();
  expect(said).toEqual(["The Example Signature field is required."]);
  // The check runs: the message goes, and with it the reason to hold.
  document.body.innerHTML = signature("Ada Example", false);
  expect(await stillShown(driver, said, 0)).toEqual([]);
});

it("a message still there, a required field still empty and a new hidden announcement still count", async () => {
  const driver = driverOn();
  document.body.innerHTML = signature("Ada Example", true);
  expect(await stillShown(driver, await driver.problems(), 0)).toEqual([
    "The Example Signature field is required.",
  ]);
  document.body.innerHTML = signature("", false);
  expect(await stillShown(driver, await driver.problems(), 0)).toEqual([
    "Required and still empty: Example Signature",
  ]);
  // Said for the first time in a screen-reader-only box: counted at review, also on the second look.
  document.body.innerHTML =
    signature("Ada Example", false) + `<div role="alert" style="${srOnly}">Example Field C is required.</div>`;
  expect(await stillShown(driver, await driver.problems(), 0)).toEqual(["Example Field C is required."]);
});

it("keeps every problem when the second look can't read the page", async () => {
  const broken = { problems: async () => Promise.reject(new Error("the page didn't answer")) };
  expect(await stillShown(broken, ["Example problem"], 0)).toEqual(["Example problem"]);
  expect(await stillShown(broken, [], 0)).toEqual([]);
});
