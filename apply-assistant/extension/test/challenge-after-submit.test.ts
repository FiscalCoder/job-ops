// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { challengeAfterSubmit, emptyCaptchaAnswer } from "../src/fill/challenge";

/** A security check shown instead of the site's answer to Submit is named, not just "no confirmation". */

// The check page: its box inside a closed shadow root, its answer box outside any form.
const CHECK = `<main><h1>Quick security check</h1><p>We're confirming you're a real person.</p>
  <div><div><div id="box"></div><input type="hidden" name="cf-turnstile-response" value=""></div></div></main>`;

describe("a security check after Submit", () => {
  it("is seen by its empty answer, also outside a form; not once it's answered, nor on a page without one", () => {
    document.body.innerHTML = CHECK;
    document.getElementById("box")?.attachShadow({ mode: "closed" }).appendChild(document.createElement("iframe"));
    expect(emptyCaptchaAnswer()).toBe(true);
    document.querySelector<HTMLInputElement>("[name='cf-turnstile-response']")!.value = "token";
    expect(emptyCaptchaAnswer()).toBe(false);
    document.body.innerHTML = `<main><h1>Thanks for applying</h1></main>`;
    expect(emptyCaptchaAnswer()).toBe(false);
  });

  it("is found in any frame, and a frame that doesn't answer doesn't stop the look", async () => {
    document.body.innerHTML = CHECK;
    const frame = (read: () => Promise<boolean>) => ({ evaluate: read, childFrames: () => [] });
    const stuck = frame(() => Promise.reject(new Error("the page didn't answer; it may have reloaded")));
    const check = frame(async () => emptyCaptchaAnswer());
    const page = (main: ReturnType<typeof frame>, ...children: ReturnType<typeof frame>[]) =>
      ({ mainFrame: () => ({ ...main, childFrames: () => children }) }) as never;
    expect(await challengeAfterSubmit(page(stuck, check))).toBe(true);
    document.body.innerHTML = `<main><h1>Thanks for applying</h1></main>`;
    expect(await challengeAfterSubmit(page(stuck, check))).toBe(false);
  });
});
