// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { readGenericPage } from "../src/fill/generic-driver";

/**
 * Some forms name a checkbox by its choice's whole words (a long consent sentence) or give a
 * control a very long id. Its ref ("input[name=…]") came out over the 300 characters the server
 * takes for a page, and the whole page was refused ("fields.10.ref"): the run never started.
 * Such a control is marked like any field without an id or name; every other ref stays as it was.
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).hidden || (this as HTMLElement).style.display === "none" ? null : document.body;
  },
});

const sentence =
  "I confirm that I have read the candidate privacy notice of Example Corp and agree that my " +
  "personal data may be stored and processed for this and future recruitment processes, " +
  "including sharing it with the hiring team and the interviewers taking part, for up to " +
  "twenty four months after the end of the process, as the notice describes in its terms.";
const longId = `q-${"a1b2c3d4-".repeat(36)}end`;

const form =
  `<label for="email">Email</label><input id="email" name="email">` +
  `<fieldset><legend>Privacy</legend><label><input type="checkbox" name="${sentence}">${sentence}</label></fieldset>` +
  `<fieldset><legend>Agree?</legend>` +
  `<label><input type="radio" name="${sentence} (choice)" value="y">Yes</label>` +
  `<label><input type="radio" name="${sentence} (choice)" value="n">No</label></fieldset>` +
  `<label for="${longId}">Why us?</label><textarea id="${longId}"></textarea>` +
  `<fieldset><legend>Pick</legend><label><input type="checkbox" name="Option one">Option one</label></fieldset>`;

it("a control whose id or name would make too long a ref is marked, and found by it", () => {
  document.body.innerHTML = `<form>${form}</form>`;
  const { fields } = readGenericPage();
  expect(sentence.length).toBeGreaterThan(300);
  expect(fields.map((f) => f.label)).toEqual(["Email", "Privacy", "Agree?", "Why us?", "Pick"]);
  for (const f of fields) {
    expect(f.ref.length).toBeLessThanOrEqual(300);
    expect(f.key.length).toBeLessThanOrEqual(200);
    expect(document.querySelectorAll(f.ref).length).toBeGreaterThan(0);
  }
  // Short refs stay as they were.
  expect(fields[0]?.ref).toBe("#email");
  expect(fields[4]?.ref).toBe('input[name="Option one"]');
  // A group's choices all carry its mark: both are still offered.
  expect(fields[2]?.ref).toMatch(/^\[data-ac-ref="ac\d+"\]$/);
  expect(document.querySelectorAll(fields[2]?.ref ?? "").length).toBe(2);
  expect(fields[2]?.options).toEqual(["Yes", "No"]);
  expect(fields[3]?.ref).toMatch(/^\[data-ac-ref="ac\d+"\]$/);
  expect(fields[3]?.key).toBe(longId.slice(0, 200));
});

it("the page read again gives the same refs", () => {
  document.body.innerHTML = `<form>${form}</form>`;
  const first = readGenericPage().fields.map((f) => f.ref);
  expect(readGenericPage().fields.map((f) => f.ref)).toEqual(first);
});
