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
const boxes = (ticked: number) =>
  ["Cuba", "Russia", "None of the above"]
    .map((label, i) => `<label><input type="checkbox" name="q[]" required ${i === ticked ? "checked" : ""}>${label}</label>`)
    .join("");

it("one ticked box answers a required \"select all that apply\"", async () => {
  expect(await problems(boxes(2))).toEqual([]);
  expect(await problems(boxes(-1))).toEqual(["Required and still empty: Cuba"]);
  expect(await problems('<label><input type="checkbox" name="a" required checked>A</label><label><input type="checkbox" name="b" required>B</label>')).toEqual(["Required and still empty: B"]);
});
