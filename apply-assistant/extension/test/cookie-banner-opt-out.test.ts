// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refuseCookies } from "../src/fill/cookie-banner";

/**
 * A consent widget whose refuse button doesn't say Reject or Decline: the site words it
 * "Opt Out" (or its own phrase) and only the button's class marks it as the decline one. Left
 * up, the banner lies over the form's Next and takes the click meant for it.
 */

const FORM = `<form><label for="email">Email Address</label><input id="email" type="text">
  <button type="submit">Next</button></form>`;

function banner(buttons: string) {
  return `<div class="consent-modal" role="dialog" style="position: fixed; right: 0; bottom: 0">
    <p>This website uses cookies to personalize your experience. You may click "Opt Out" if
    you do not want us to use cookies.</p>${buttons}
    <a role="button" class="preferences">Manage Preferences</a></div>`;
}

function track(): string[] {
  const clicked: string[] = [];
  for (const el of document.querySelectorAll("button, [role='button']"))
    el.addEventListener("click", () => clicked.push((el.textContent ?? "").trim()));
  return clicked;
}

describe("refuseCookies with a banner whose refuse button says Opt Out", () => {
  beforeEach(() => {
    // jsdom lays nothing out: every element counts as shown.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("opts out of the cookies, never clicking Got it", () => {
    document.body.innerHTML = `${FORM}${banner(`
      <button type="button" class="consent__button button accept"><span>Got it</span></button>
      <button type="button" class="consent__button button decline"><span>Opt Out</span></button>`)}`;
    const clicked = track();
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["Opt Out"]);
  });

  it("clicks the button the widget marks as decline when the site words it its own way", () => {
    document.body.innerHTML = `${FORM}${banner(`
      <button type="button" class="consent__button accept">Sounds good</button>
      <button type="button" class="consent__button decline">No thanks</button>`)}`;
    const clicked = track();
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["No thanks"]);
  });

  it("a Reject button in the banner is still the one clicked", () => {
    document.body.innerHTML = `${FORM}${banner(`
      <button type="button" class="decline">Opt Out</button><button type="button">Reject all</button>`)}`;
    const clicked = track();
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["Reject all"]);
  });

  it("never clicks an accepting button, whatever its class, nor an Opt out outside a cookie banner", () => {
    document.body.innerHTML = `${FORM}${banner(`<button type="button" class="decline">Got it</button>`)}
      <div style="position: fixed; top: 0"><p>Our newsletter</p><button>Opt out</button></div>`;
    const clicked = track();
    expect(refuseCookies()).toBe(false);
    expect(clicked).toEqual([]);
  });
});
