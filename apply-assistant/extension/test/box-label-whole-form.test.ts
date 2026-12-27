// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { readGenericPage } from "../src/fill/generic-driver";

/**
 * A form whose fields all sit in one wrapper with "fields" in its class, each field's label in
 * a plain box not tied to its input by `for`: every such field was read with the wrapper's first
 * label, the opening Yes/No question. Given Name(s) was planned as that question, its saved
 * first name was refused as "no answer to a yes/no question", and the application was held. A
 * field's own label, the nearest before it with no other field between, names it instead; a box
 * whose first label is the field's own (a fieldset's legend, a label for its dial code) stays.
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).hidden || (this as HTMLElement).style.display === "none" ? null : document.body;
  },
});

const read = (html: string) => {
  document.body.innerHTML = html;
  return readGenericPage().fields.map((f) => [f.key, f.label, f.required]);
};

it("a field in a form-wide wrapper is named by its own label, not the form's first question", () => {
  const form =
    `<form><div class="application-fields">` +
    `<div class="form-group"><label class="control-label">Have you ever worked for Example Corp? <span>*</span></label>` +
    `<label><input type="radio" name="worked_here" value="Yes"> Yes</label>` +
    `<label><input type="radio" name="worked_here" value="No"> No</label></div>` +
    `<div class="form-group"><label class="control-label">Resume <span class="label-mark">*</span></label><input type="file" id="resume" name="resume"></div>` +
    // Its `for` names no element on the page.
    `<div class="form-group"><label class="control-label" for="firstname">Given Name(s) <span>*</span></label><input type="text" id="first" name="first"></div>` +
    `<div class="form-group"><label class="control-label">Family Name</label><input type="text" id="last" name="last"></div>` +
    `<div class="form-group"><span class="field-label">Email address <span>*</span></span><input type="text" id="email" name="email"></div>` +
    `</div></form>`;
  expect(read(form)).toEqual([
    ["worked_here", "Have you ever worked for Example Corp?", true],
    ["resume", "Resume", true],
    ["first", "Given Name(s)", true],
    ["last", "Family Name", false],
    ["email", "Email address", true],
  ]);
});

it("a box whose first label is the field's own, or names its group, reads as before", () => {
  const form =
    `<form>` +
    `<div class="field"><label for="city">City</label><input type="text" id="city" name="city"></div>` +
    `<div class="field"><label>Website</label><span class="hint">Your own page</span><input type="text" name="site"></div>` +
    `<fieldset><legend>Date of birth</legend><select name="dob_day"><option>1</option><option>2</option></select>` +
    `<select name="dob_month"><option>Jan</option><option>Feb</option></select></fieldset>` +
    // The only label is the dial code's: the number has none of its own and keeps the box's.
    `<div class="field"><label for="dial">Phone</label><select id="dial" name="dial"><option>+1</option><option>+44</option></select>` +
    `<input type="text" name="phone_number"></div>` +
    `</form>`;
  expect(read(form)).toEqual([
    ["city", "City", false],
    ["site", "Website", false],
    ["dob_day", "Date of birth", false],
    ["dob_month", "Date of birth", false],
    ["dial", "Phone", false],
    ["phone_number", "Phone", false],
  ]);
});
