// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { readGenericPage } from "../src/fill/generic-driver";

/**
 * A page that offers two ways in: "Already registered?" with a sign-in form (Email, Password,
 * Log In) beside "First time here?" with the application's own upload and Continue. The sign-in
 * form is only for people with an account: its email, once filled, made the page ask for its
 * password and held the application. It isn't read as a field to fill; the application's are.
 */

vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).hidden || (this as HTMLElement).style.display === "none" ? null : document.body;
  },
});

const SIGN_IN = `
  <article><h3>Already registered?</h3>
    <form><fieldset><legend>Login: user and password</legend>
      <label for="user">Email *</label><input id="user" type="text" name="username" required>
      <label for="pass">Password *</label><input id="pass" type="password" name="password" required>
      <a href="/reset">Forgot your password?</a>
      <button type="submit">Log In</button>
    </fieldset></form>
  </article>`;
const UPLOAD = `
  <article><h3>First time here?</h3>
    <form id="methods">
      <label for="resume">From Device *</label><input id="resume" type="file" name="resumeFile" aria-required="true">
      <button type="submit">Continue</button>
    </form>
  </article>`;
const labels = (html: string) => {
  document.body.innerHTML = html;
  return readGenericPage().fields.map((f) => [f.label, f.kind]);
};

it("a sign-in form beside the application's own fields isn't read: only the application's are", () => {
  expect(labels(SIGN_IN + UPLOAD)).toEqual([["From Device", "file"]]);
  expect(labels(UPLOAD + SIGN_IN)).toEqual([["From Device", "file"]]);
});

it("a sign-in form written without spaces between its tags is found too", () => {
  const tight = `<form><fieldset><label for="u">Email</label><input id="u" name="username" required><label for="p">Password</label><input id="p" type="password" required><button type="submit">Log in</button><a href="/reset">Forgot your password?</a></fieldset></form>`;
  expect(labels(tight + UPLOAD)).toEqual([["From Device", "file"]]);
});

it("a page with only a sign-in form is still read as before", () => {
  expect(labels(SIGN_IN)).toEqual([["Email", "text"]]);
  // A closed cookie settings panel's tick box beside it isn't an application.
  expect(labels(`<div><input type="checkbox" id="c1" style="display:none"><label for="c1">Performance</label></div>${SIGN_IN}`)).toEqual([
    ["Email", "text"],
  ]);
});

it("an application form with its own new password, beside another form, is still read whole", () => {
  const apply = `
    <form>
      <label for="fn">First name</label><input id="fn" name="first">
      <label for="em">Email</label><input id="em" type="email" name="email">
      <label for="pw">Create a password</label><input id="pw" type="password" name="pw">
      <p>Already have an account? <a href="/login">Sign in</a></p>
      <button type="submit">Submit application</button>
    </form>
    <form><label for="q">Job alerts for</label><input id="q" name="alerts"></form>`;
  expect(labels(apply)).toEqual([
    ["First name", "text"],
    ["Email", "text"],
    ["Job alerts for", "text"],
  ]);
});
