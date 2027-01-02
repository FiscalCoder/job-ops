// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { readGenericPage } from "../src/fill/generic-driver";

/**
 * A required Yes/No question whose words sit in a <span> or <p> beside its choices (no legend,
 * no label for the group) was read as "Yes", not required: the plan left it out as optional and
 * the page refused Next ("Please enter all required fields"). Its question is the words before
 * its first choice; a group read well already (a legend) stays as it was.
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).hidden || (this as HTMLElement).style.display === "none" ? null : document.body;
  },
});

const read = (html: string) => {
  document.body.innerHTML = `<form>${html}</form>`;
  return readGenericPage().fields.map((f) => [f.label, f.required, f.options.join("/")]);
};

it("a Yes/No group's question beside its choices is its label, and its * makes it required", () => {
  const form =
    `<div class="form-group"><label for="email">Email Address*</label><input id="email" required></div>` +
    // Each choice in its own field wrapper, the question in a span before them.
    `<div class="form-group"><span class="question-text">Have you been employed by Example Corp in the past?<span>*</span></span>` +
    `<div class="radio-field"><input type="radio" id="a.true" name="a" value="true"><label for="a.true">Yes</label></div>` +
    `<div class="radio-field"><input type="radio" id="a.false" name="a" value="false"><label for="a.false">No</label></div>` +
    `<span class="error">This is a required field</span></div>` +
    // No wrappers: the question in a paragraph, help text after the choices.
    `<div class="form-group"><p>Have you ever been issued an Example Corp employee ID?*</p>` +
    `<input type="radio" id="b.true" name="b" value="true"><label for="b.true">Yes</label>` +
    `<input type="radio" id="b.false" name="b" value="false"><label for="b.false">No</label>` +
    `<p>This includes interns and contractors.</p></div>`;
  expect(read(form)).toEqual([
    ["Email Address", true, ""],
    ["Have you been employed by Example Corp in the past?", true, "Yes/No"],
    ["Have you ever been issued an Example Corp employee ID?", true, "Yes/No"],
  ]);
});

it("a group read well already, or with no words of its own, stays as it was", () => {
  const form =
    `<fieldset><legend>Are you over 18?</legend>` +
    `<label><input type="radio" name="adult" value="y">Yes</label><label><input type="radio" name="adult" value="n">No</label></fieldset>` +
    `<div><input type="text" id="city" aria-label="City">` +
    `<input type="radio" id="c.true" name="c" value="true"><label for="c.true">Yes</label>` +
    `<input type="radio" id="c.false" name="c" value="false"><label for="c.false">No</label></div>`;
  expect(read(form)).toEqual([
    ["Are you over 18?", false, "Yes/No"],
    ["City", false, ""],
    ["Yes", false, "Yes/No"],
  ]);
});

it("questions sharing one section are named by their own label, which points at the group (Pinpoint)", () => {
  // Infor: every one read as "3.Questions", the section's heading.
  const question = (n: number, words: string) =>
    `<div class="pad"><label class="external-form__label" for="answers_${n}_boolean"><span>${words}</span></label>` +
    ["true", "false"]
      .map(
        (v) =>
          `<div><div id="l-${n}-${v}">${words} ${v}</div><input type="radio" id="answers_${n}_boolean_${v}" name="answers[${n}]" value="${v}" ${v === "true" ? "required" : ""} aria-labelledby="l-${n}-${v}">` +
          `<label for="answers_${n}_boolean_${v}">${v === "true" ? "Yes" : "No"}</label></div>`,
      )
      .join("") +
    `</div>`;
  const form = `<fieldset><legend><span>3.</span>Questions</legend>${question(0, "Are you at least 18 years old?")}${question(1, "Do you have a non-compete?")}</fieldset>`;
  expect(read(form)).toEqual([
    ["Are you at least 18 years old?", true, "Yes/No"],
    ["Do you have a non-compete?", true, "Yes/No"],
  ]);
  // A label for a field that is there names that field, not the group.
  expect(read(`<fieldset><legend>Shift</legend><label for="s">Notes</label><input id="s"><input type="radio" id="s_a" name="s1" value="a"><label for="s_a">Day</label><input type="radio" id="s_b" name="s1" value="b"><label for="s_b">Night</label></fieldset>`)).toContainEqual(["Shift", false, "Day/Night"]);
});
