// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAccountHost, readAgreement, readWall } from "../src/unattended/page-parts";

/**
 * A sign-up that wants more than email and password: SuccessFactors (ExxonMobil, Eastman, Standard
 * Chartered: refused since 2026-12-14) and SAP's newer one (Atlas Copco). Cut down from their pages.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const read = (html: string) => {
  document.body.innerHTML = html;
  return readWall();
};
const marks = () =>
  Object.fromEntries([...document.querySelectorAll("[data-ac-wall]")].filter((e) => e.getAttribute("data-ac-wall") !== "password").map((e) => [e.getAttribute("data-ac-wall"), e.id]));

const SF = (dpcs = "") => `<p>Already a registered user? <a href="/career">Please sign in</a></p>
  <label for="user">Email Address:</label><input id="user" aria-required="true">
  <label for="again">Retype Email Address:</label><input id="again" aria-required="true">
  <label for="pwd">Choose Password:</label><input id="pwd" type="password"><label for="pwd2">Retype Password:</label><input id="pwd2" type="password">
  <label for="first">First Name:</label><input id="first"><label for="last">Last Name:</label><input id="last">
  <label for="itu">Country/Region Code:</label><select id="itu"><option>- Select -</option><option>Albania (+355)</option><option>India (+91)</option></select>
  <label for="tel">Phone Number:</label><input id="tel" aria-required="true">
  <label for="home">Country/Region of Residence:</label><select id="home"><option>- Select -</option><option>Albania</option><option>India</option></select>
  <label><input type="checkbox" id="news">Receive new job posting notifications</label>
  <div><input type="radio" name="pref" id="any"><label for="any">Any company recruiter worldwide</label><input type="radio" name="pref" id="mine"><label for="mine">Only recruiters managing jobs I apply to</label></div>
  <a id="dp" role="button" aria-haspopup="dialog" aria-label="Terms of Use Read and accept the data privacy statement. Required">Read and accept the data privacy statement.</a>
  <input type="hidden" name="fbclc_dpcsId" value="${dpcs}"><button id="go">Create Account</button>`;

describe("a sign-up that asks for more", () => {
  it("SuccessFactors: every field it needs, and its privacy statement", () => {
    expect(read(SF())).toMatchObject({ kind: "signup", submit: true });
    expect(marks()).toEqual({ email: "user", "email-again": "again", "first-name": "first", "last-name": "last", dial: "itu", phone: "tel", country: "home", choice: "any", agreement: "dp", submit: "go" });
  });
  it("an accepted privacy statement isn't opened again, a phone that isn't required isn't given", () => {
    read(SF("77").replace('id="tel" aria-required="true"', 'id="tel"'));
    expect(marks()).not.toHaveProperty("agreement");
    expect(marks()).not.toHaveProperty("phone");
  });
  it("SAP's newer sign-in: a sign-in though its button says Submit, and its way to the sign-up", () => {
    expect(read(`<input aria-label="Email"><input type="password"><a role="button" id="f">Forgot your password?</a><input type="submit" id="s" value="Submit"><a role="button" id="up">Don't have an account yet?</a>`)).toMatchObject({ kind: "signin", toSignup: true });
    expect(marks()).toMatchObject({ "to-signup": "up", submit: "s", "to-reset": "f" });
  });
  it("a plain sign-up is read as before", () => {
    read(`<label>Email <input type="email" id="e"></label><input type="password"><input type="password"><button id="g">Create Account</button>`);
    expect(marks()).toEqual({ email: "e", submit: "g" });
  });
  it("companies that share SuccessFactors' host have accounts of their own; another site's account stays its host's", () => {
    document.body.innerHTML = `<input type="hidden" name="career_company" value="acmeP">`;
    expect(readAccountHost("career4.successfactors.com")).toBe("acmep.career4.successfactors.com");
    expect(readAccountHost("careers.acme.example")).toBe("careers.acme.example");
    document.body.innerHTML = "";
    expect(readAccountHost("career4.successfactors.com")).toBe("career4.successfactors.com");
  });
  it("the passcode SuccessFactors emails first is a code to enter", () => {
    expect(read(`<h1>Verify Email Address</h1><p>We sent a one-time password to your email.</p><div id="otpContainer"><label for="passcode">Passcode</label><input id="passcode" type="text"><button id="c">Continue</button></div>`)).toMatchObject({ kind: "code", submit: true });
  });
  it("the statement's own window: its Accept, never the page's button behind it", () => {
    document.body.innerHTML = `<button>Accept</button><div role="dialog"><p>Statement</p><button>Cancel</button><button id="ok">Accept</button></div>`;
    expect(readAgreement()).toBe(true);
    expect(document.querySelector("[data-ac-wall=accept]")?.id).toBe("ok");
    document.body.innerHTML = `<button>Accept</button><div role="dialog" hidden><button>Accept</button></div>`;
    expect(readAgreement()).toBe(false);
  });
});
