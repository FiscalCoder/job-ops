// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refuseCookies } from "../src/fill/cookie-banner";

/**
 * A consent manager that draws its cookie wall inside a web component (an open shadow root):
 * a fixed overlay over the whole page and a dialog with Reject / Accept. Until it's closed it
 * takes the clicks and keystrokes meant for the form under it.
 */

const FORM = `<form><label for="email">Email</label><input id="email" type="text"></form>`;

function shadowWall(host: Element, clicked: string[]) {
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<div class="layer" style="position: fixed; inset: 0">
    <div role="dialog" aria-modal="true"><h1>We value your privacy</h1>
      <p>By clicking "Accept All Cookies" you agree to cookies on your device.</p>
      <button role="button" id="deny">Reject Cookies</button>
      <button role="button" id="accept">Accept All Cookies</button></div></div>`;
  for (const button of root.querySelectorAll("button"))
    button.addEventListener("click", () => clicked.push(button.textContent ?? ""));
  return root;
}

describe("refuseCookies with a cookie wall inside a web component", () => {
  beforeEach(() => {
    // jsdom lays nothing out: every element counts as shown.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("refuses the cookies in a wall drawn inside an open shadow root", () => {
    document.body.innerHTML = `${FORM}<div id="consent-root"></div>`;
    const clicked: string[] = [];
    shadowWall(document.getElementById("consent-root") as Element, clicked);
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["Reject Cookies"]);
  });

  it("finds it inside a component nested in another one", () => {
    document.body.innerHTML = `${FORM}<div id="outer"></div>`;
    const outer = (document.getElementById("outer") as Element).attachShadow({ mode: "open" });
    outer.innerHTML = `<div id="inner"></div>`;
    const clicked: string[] = [];
    shadowWall(outer.getElementById("inner") as Element, clicked);
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["Reject Cookies"]);
  });

  it("a banner on the page itself is still refused first, and nothing is ever accepted", () => {
    document.body.innerHTML = `${FORM}<div style="position: fixed">We use cookies.
      <button id="plain">Decline</button><button>Accept</button></div><div id="consent-root"></div>`;
    const clicked: string[] = [];
    document.getElementById("plain")?.addEventListener("click", () => clicked.push("plain"));
    shadowWall(document.getElementById("consent-root") as Element, clicked);
    expect(refuseCookies()).toBe(true);
    expect(clicked).toEqual(["plain"]);
  });

  it("leaves a component's Reject button alone when it isn't in a cookie banner", () => {
    document.body.innerHTML = `<div id="widget"></div>`;
    const root = (document.getElementById("widget") as Element).attachShadow({ mode: "open" });
    root.innerHTML = `<div style="position: fixed"><p>Review the offer</p><button>Decline</button></div>`;
    const clicked: string[] = [];
    root.querySelector("button")?.addEventListener("click", () => clicked.push("decline"));
    expect(refuseCookies()).toBe(false);
    expect(clicked).toEqual([]);
  });
});
