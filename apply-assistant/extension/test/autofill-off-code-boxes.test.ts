// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { readGenericPage } from "../src/fill/generic-driver";

/**
 * Some forms mark every box autocomplete="one-time-code" only to keep the browser's autofill
 * out. Picking a country there shows a required "Given Name(s)" and "Family Name" marked so:
 * they were never read, stayed empty and held the application. A box whose label names an
 * applicant's detail is read; a real code box is still never read.
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).hidden || (this as HTMLElement).style.display === "none" ? null : document.body;
  },
});

const box = (id: string, label: string, extra = "") =>
  `<div class="field"><label id="${id}_label" for="${id}"><span>${label}</span></label>` +
  `<input id="${id}" autocomplete="one-time-code" ${extra}></div>`;
const labels = (html: string) => {
  document.body.innerHTML = `<form>${html}</form>`;
  return readGenericPage().fields.map((f) => [f.label, f.required]);
};

it("boxes marked one-time-code only to stop autofill are read when their label names a detail", () => {
  const form =
    `<div class="field"><label for="fn">First Name</label><input id="fn" autocomplete="given-name" aria-required="true"></div>` +
    box("given", "Given Name(s)", 'aria-required="true"') +
    box("family", "Family Name (Please enter full last name)", 'aria-required="true"') +
    box("city", "City") +
    box("zip", "Postal Code", 'name="postal_code"') +
    box("tel", "Phone Number", 'aria-required="true"');
  expect(labels(form)).toEqual([
    ["First Name", true],
    ["Given Name(s)", true],
    ["Family Name (Please enter full last name)", true],
    ["City", false],
    ["Postal Code", false],
    ["Phone Number", true],
  ]);
});

it("a real one-time code box is still never read", () => {
  const form =
    `<div class="field"><label for="em">Email</label><input id="em" type="email"></div>` +
    box("otp", "Verification code") +
    box("sec", "Enter the code we emailed you") +
    box("pin", "Phone PIN") +
    box("name-otp", "Name", 'name="otp"') +
    box("d1", "Name digit 1", 'maxlength="1"') +
    box("plain", "Code");
  expect(labels(form)).toEqual([["Email", false]]);
});
