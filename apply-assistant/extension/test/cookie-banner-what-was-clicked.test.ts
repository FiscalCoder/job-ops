// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refusedControl, refuseCookies } from "../src/fill/cookie-banner";

/**
 * A page loaded anew about two seconds after its cookie banner was refused, twice, and the
 * resume attached in between was gone. The trace said only "Closed the site's cookie banner",
 * not whether a link, a form's button or a script's button was clicked. What was clicked is now
 * kept for the trace: its tag, words, link target without its query, and whether a form holds it.
 */

const FORM = `<form><label for="resume">Resume</label><input id="resume" type="file">
  <button type="submit">Continue</button></form>`;

const banner = (inner: string) =>
  `<div class="consent" style="position: fixed; bottom: 0">
    <p>This site uses cookies.</p>${inner}<button type="button">Accept all</button></div>`;

describe("refusedControl: what refuseCookies clicked", () => {
  beforeEach(() => {
    // jsdom lays nothing out: every element counts as shown.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    delete (window as unknown as { __acRefusedCookies?: unknown }).__acRefusedCookies;
  });

  it("a refuse link: its target without the query", () => {
    document.body.innerHTML = `${FORM}${banner(
      `<a href="https://jobs.example.com/consent/reject?back=%2Fapply%3Ftoken%3Dsecret">Reject all</a>`,
    )}`;
    for (const a of document.querySelectorAll("a")) a.addEventListener("click", (e) => e.preventDefault());
    expect(refuseCookies()).toBe(true);
    expect(refusedControl()).toEqual({
      tag: "a",
      text: "Reject all",
      href: "https://jobs.example.com/consent/reject",
      inForm: false,
    });
    expect(JSON.stringify(refusedControl())).not.toContain("secret");
  });

  it("a button inside the banner's own form: no link, held by a form", () => {
    document.body.innerHTML = `${FORM}${banner(
      `<form action="/consent" onsubmit="return false"><button type="submit">Only necessary cookies</button></form>`,
    )}`;
    expect(refuseCookies()).toBe(true);
    expect(refusedControl()).toEqual({ tag: "button", text: "Only necessary cookies", href: null, inForm: true });
  });

  it("a link whose address can't be read is still clicked, told without one", () => {
    // A port out of range: no address can be made of it.
    document.body.innerHTML = `${FORM}${banner(`<a href="https://jobs.example.com:99999/consent" role="button">Decline</a>`)}`;
    const clicked: string[] = [];
    for (const a of document.querySelectorAll("a"))
      a.addEventListener("click", (e) => {
        e.preventDefault();
        clicked.push("Decline");
      });
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["Decline"]);
    expect(refusedControl()).toEqual({ tag: "a", text: "Decline", href: null, inForm: false });
  });

  it("nothing refused: nothing told", () => {
    document.body.innerHTML = `${FORM}${banner("")}`;
    expect(refuseCookies()).toBe(false);
    expect(refusedControl()).toBeNull();
  });
});
