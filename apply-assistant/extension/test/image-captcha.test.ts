// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { emptyImageCaptcha, imageCaptchaShowing } from "../src/fill/challenge";

/**
 * A captcha drawn as a picture of text, typed into a plain box that isn't marked required: the
 * run holds before Submit instead of sending a page the site refuses.
 */

// Its box has no name, id, label or "required"; only its picture says what it is.
const PICTURE = `<form><div><label>Full name</label><input name="name" value="Ada Example"></div>
  <section aria-label="Verification"><h2>Verification</h2>
    <div><label><span>Verification</span><span aria-hidden="true">*</span></label>
      <div><x-check><div class="check"><x-box><div><input id="answer" type="text" value="" autocomplete="off"></div></x-box>
        <div class="picture"><img alt="CAPTCHA" src="/check/image?t=1"><button type="button" aria-label="Load another"></button></div>
      </div></x-check></div></div>
  </section><button type="submit">Submit Application</button></form>`;

describe("a captcha drawn as a picture of text", () => {
  it("is seen by its picture beside an empty box, and no longer once its text is typed", () => {
    document.body.innerHTML = PICTURE;
    expect(emptyImageCaptcha()).toBe(true);
    document.querySelector<HTMLInputElement>("#answer")!.value = "x7k2p";
    expect(emptyImageCaptcha()).toBe(false);
  });

  it("is seen by a box worded as a captcha or as the picture's text", () => {
    document.body.innerHTML = `<form><label for="c">Captcha</label><input id="c" name="c"><button>Apply</button></form>`;
    expect(emptyImageCaptcha()).toBe(true);
    document.body.innerHTML = `<form><input name="answer" placeholder="Type the characters shown in the image"></form>`;
    expect(emptyImageCaptcha()).toBe(true);
  });

  it("isn't a page with no such box: a logo by an empty field, a hidden box, a token, a box closed off", () => {
    document.body.innerHTML = `<form><div><img alt="Example Corp logo" src="/logo.png"><input name="city"></div>
      <input type="hidden" name="captcha_token" value=""><textarea name="g-recaptcha-response"></textarea>
      <div hidden><input name="captcha"><img alt="captcha" src="/c.png"></div>
      <input name="code" disabled placeholder="Captcha"><button>Submit</button></form>`;
    expect(emptyImageCaptcha()).toBe(false);
  });

  it("its picture doesn't mark the other boxes of a part of the form it shares", () => {
    document.body.innerHTML = `<form><div><div><input name="first"><input name="last"></div>
      <div><img alt="captcha" src="/c.png"><input name="answer" value="x7k2p"></div></div></form>`;
    expect(emptyImageCaptcha()).toBe(false);
  });

  it("is found in any frame, and a frame that doesn't answer doesn't stop the look", async () => {
    const frame = (read: () => Promise<boolean>) => ({ evaluate: read, childFrames: () => [] });
    const stuck = frame(() => Promise.reject(new Error("the page didn't answer; it may have reloaded")));
    const check = frame(async () => emptyImageCaptcha());
    const page = (main: ReturnType<typeof frame>, ...children: ReturnType<typeof frame>[]) =>
      ({ mainFrame: () => ({ ...main, childFrames: () => children }) }) as never;
    document.body.innerHTML = PICTURE;
    expect(await imageCaptchaShowing(page(stuck, check))).toBe(true);
    document.body.innerHTML = `<form><input name="name" value="Ada Example"><button>Submit</button></form>`;
    expect(await imageCaptchaShowing(page(stuck, check))).toBe(false);
  });
});
