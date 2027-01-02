// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import { readGenericPage } from "../src/fill/generic-page";

/**
 * Oracle reads the resume into cards, and one can lack a field it requires ("Fields to fix: 1",
 * no Degree). Nobody opened it, and Submit was refused: "You have 1 issue" (Oracle, 2027-01-01).
 */
const card = (name: string, invalid: boolean) => `
  <li><div role="group" aria-label="${name}"${invalid ? ' data-profile-item-invalid="true"' : ""}>
    <div>${name}${invalid ? "<span>Fields to fix: 1</span>" : ""}</div>
    <div><button title="Edit" aria-label="Edit"></button><button title="Delete" aria-label="Delete"></button></div></div></li>`;

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
  Element.prototype.checkVisibility = () => true;
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 20 });
  HTMLElement.prototype.getBoundingClientRect = () => ({ width: 200, height: 50 }) as DOMRect;
  document.body.innerHTML = `<h2>Education</h2><ul>${card("Machine Learning Example Institute", true)}${card("Commerce Example College", false)}</ul>`;
});

it("opens the entry that isn't complete, and only that one", () => {
  expect(readGenericPage().revealers?.map((r) => [r.label, r.collapsed])).toEqual([
    ["Edit", true],
    ["Edit", false],
  ]);
});

it("opens one incomplete entry after the other, each once", async () => {
  const clicked: string[] = [];
  document.body.innerHTML = `<ul>${card("A", true)}${card("B", false)}${card("C", true)}</ul>`;
  for (const b of document.querySelectorAll("[aria-label=Edit]")) b.addEventListener("click", () => clicked.push(b.closest("[role=group]")?.getAttribute("aria-label") ?? ""));
  const handle = (el: Element): unknown => ({ evaluate: async (fn: (el: Element) => unknown) => fn(el), $: async (s: string) => (el.querySelector(s) ? handle(el.querySelector(s) as Element) : null) });
  const frame = { $$: async (s: string) => [...document.querySelectorAll(s)].map(handle) };
  const driver = Object.assign(Object.create(GenericDriver.prototype) as object, { frame, completed: new Set() }) as unknown as GenericDriver;
  expect([await driver.openIncomplete(), await driver.openIncomplete(), await driver.openIncomplete()]).toEqual([true, true, false]);
  expect(clicked).toEqual(["A", "C"]);
});

it("fields gone with their saved entry aren't empty again, others still are (TriNet)", async () => {
  const done = (ref: string, source: string) => ({ state: "done", value: "x", entry: { label: ref, ref, source, type: "text", value: "x" } });
  const driver = Object.assign(Object.create(GenericDriver.prototype) as object, { saveEntries: async () => ["Save"], onPage: async () => false, readBack: async () => "", openIncomplete: async () => false });
  const run = Object.assign(Object.create(RunController.prototype), {
    driver, pageStep: "p", entriesSaved: new Set(), savedAway: new Set(),
    trace: { event: () => undefined }, snapshot: async () => undefined,
    state: { steps: [done("#degree", "resume:education.0.degree"), done("#phone", "profile:phone")] },
  });
  expect(await run.saveEntries()).toBe(true);
  expect(await run.emptiedFields()).toEqual(["#phone is empty again: check it on the page"]);
});

it("a dropdown's arrow is no closed section (TriNet)", () => {
  document.body.insertAdjacentHTML("afterbegin", '<button aria-label="Open the drop-down list for Title." aria-expanded="false" aria-controls="title-16-listbox"></button>');
  expect(readGenericPage().revealers?.map((r) => r.label)).toEqual(["Edit", "Edit"]);
});

it("is a problem before Submit while it stays closed", async () => {
  const frame = { evaluate: async (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a) };
  const driver = Object.assign(Object.create(GenericDriver.prototype) as object, { frame, page: {}, errorSelector: ".error" }) as unknown as GenericDriver;
  expect(await driver.problems()).toEqual(['Required and still empty: a field of "Machine Learning Example Institute"']);
  document.querySelector("[data-profile-item-invalid]")?.removeAttribute("data-profile-item-invalid");
  expect(await driver.problems()).toEqual([]);
});

it("the account's email isn't opened for editing, and is cancelled when left open (Emerson)", async () => {
  document.body.innerHTML = '<button aria-label="Edit email address"></button><button aria-label="Edit">Edit</button><button aria-label="Cancel editing education"></button><button aria-label="Cancel editing email address"></button>';
  expect(readGenericPage().revealers?.map((r) => r.label)).toEqual(["Edit"]);
  const clicked: string[] = [];
  for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => { clicked.push(b.getAttribute("aria-label") ?? ""); b.remove(); });
  const frame = { $$: async (s: string) => [...document.querySelectorAll(s)].map((el) => ({ evaluate: async (fn: (el: Element) => unknown) => fn(el) })) };
  const driver = Object.assign(Object.create(GenericDriver.prototype) as object, { frame }) as unknown as GenericDriver;
  expect([await driver.cancelEmailEdit(), await driver.cancelEmailEdit()]).toEqual([true, false]);
  expect(clicked).toEqual(["Cancel editing email address"]);
});
