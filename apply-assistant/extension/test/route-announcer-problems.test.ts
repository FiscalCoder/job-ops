// @vitest-environment jsdom
import { expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

const problems = async (html: string, title = "") => {
  document.body.innerHTML = html;
  document.title = title;
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") };
  const driver = Object.create(GenericDriver.prototype);
  Object.defineProperty(driver, "frame", { value: { evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args) } });
  Object.defineProperty(driver, "errorSelector", { value: "[role='alert'], .error-message" });
  return (await driver.problems()) as string[];
};

const hidden =
  "border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;top:0;width:1px";
const form = `<form><label for="n">Name</label><input id="n" required value="Ada Example"><button type="button">Apply</button></form>`;

it("a router announcing the page it moved to (its title, heading or address) isn't a problem", async () => {
  history.pushState({}, "", "/jobs/example-role/apply?src=board");
  // Next.js's announcer: a hidden alert region holding the new page's title.
  const next = (text: string) =>
    `<next-route-announcer><p aria-live="assertive" id="__next-route-announcer__" role="alert" style="${hidden}">${text}</p></next-route-announcer>`;
  expect(await problems(form + next("Apply - Example Role"), "Apply - Example Role")).toEqual([]);
  // No title when it moved: it announces the address, even after the title is set.
  expect(await problems(form + next("/jobs/example-role/apply?src=board"), "Example Role")).toEqual([]);
  // Any router's alert region that only repeats the page's title, heading or address.
  expect(await problems(`<h1>Your application</h1>${form}<div role="alert">Your application</div>`)).toEqual([]);
  expect(await problems(`${form}<div role="alert">Navigated to Apply - Example Role</div>`, "Apply - Example Role")).toEqual([]);
  expect(await problems(`${form}<div role="alert">/jobs/example-role/apply</div>`)).toEqual([]);
});

it("the page's real messages still count beside a router's announcement", async () => {
  history.pushState({}, "", "/jobs/example-role/apply");
  expect(
    await problems(
      `${form}<p id="__next-route-announcer__" role="alert" style="${hidden}">Apply - Example Role</p><div role="alert">Email is required</div>`,
      "Apply - Example Role",
    ),
  ).toEqual(["Email is required"]);
  expect(await problems(`${form}<div role="alert">Apply - Example Role is closed</div>`, "Apply - Example Role")).toEqual([
    "Apply - Example Role is closed",
  ]);
});
