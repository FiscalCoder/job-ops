// @vitest-environment jsdom
import { expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

const problems = async (html: string) => {
  document.body.innerHTML = html;
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  const driver = Object.create(GenericDriver.prototype);
  Object.defineProperty(driver, "frame", { value: { evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args) } });
  Object.defineProperty(driver, "errorSelector", { value: ".error" });
  return (await driver.problems()) as string[];
};

const application = (email: string, send = "") => `
  <form id="apply">
    <label for="name">Name</label><input id="name" required value="Ada Example">
    <label for="mail">Email address</label><input id="mail" type="email" required value="${email}">
    <button type="button" ${send}>Apply</button>
  </form>`;
const newsletter = `
  <footer><form>
    <input type="email" name="newsletter" required placeholder="Enter your email" value="">
    <button type="button">Subscribe</button>
  </form></footer>`;

it("a required field in an untouched form of its own (a newsletter sign-up) isn't the application's", async () => {
  expect(await problems(application("ada@example.com") + newsletter)).toEqual([]);
  expect(await problems(application("ada@example.com", "data-ac-send=\"1\"") + newsletter)).toEqual([]);
});

it("the application's own required fields still count, and a form with nothing filled anywhere too", async () => {
  expect(await problems(application("") + newsletter)).toEqual(["Required and still empty: Email address"]);
  expect(await problems(newsletter)).toEqual(["Required and still empty: Enter your email"]);
  // The form whose button sends the page is always the application's, even with nothing typed in it.
  expect(
    await problems(`<input value="typed"><form><input required placeholder="Code"><button data-ac-send="1">Submit</button></form>`),
  ).toEqual(["Required and still empty: Code"]);
});
