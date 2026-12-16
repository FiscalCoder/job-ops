import type { Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { within } from "./trusted";

const FRAME_READ_MS = 5_000;

/**
 * A security check a site shows instead of its answer to Submit (a refused POST): its box sits in
 * a closed shadow root and its answer outside any form, so only an empty answer box tells.
 */
export function emptyCaptchaAnswer(): boolean {
  const answers = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "[name='g-recaptcha-response'], [name='h-captcha-response'], [name='cf-turnstile-response']",
    ),
  ];
  return answers.length > 0 && answers.every((a) => !a.value);
}

/**
 * A captcha drawn as a picture of text, its answer typed into a plain box: no frame or token
 * shows it, and its box often isn't marked required, so nothing else holds the page before
 * Submit and the site refuses it after. Seen by a shown, empty box worded as a captcha, or one
 * that sits alone beside a captcha's picture.
 */
export function emptyImageCaptcha(): boolean {
  const CAPTCHA = /captcha/i;
  const PICTURE_TEXT =
    /\b(image|picture) (text|code|characters)\b|\b(text|characters|code|letters)( shown)? (in|from|on|below|above) the (image|picture)\b/i;
  const shown = (el: Element) =>
    !el.closest("[hidden]") &&
    (typeof el.checkVisibility !== "function" ||
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  const typable = (el: Element): el is HTMLInputElement =>
    el instanceof HTMLInputElement &&
    /^(text|tel|number)$/.test(el.type) &&
    !el.disabled &&
    !el.readOnly &&
    shown(el);
  const wordsOf = (box: HTMLInputElement) =>
    [
      ...[...(box.labels ?? [])].map((l) => l.textContent),
      box.getAttribute("aria-label"),
      ...(box.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => (id ? document.getElementById(id)?.textContent : "")),
      box.placeholder,
      box.name,
      box.id,
      box.title,
    ].join(" ");
  const captchaPicture = (img: HTMLImageElement) =>
    shown(img) &&
    CAPTCHA.test(
      [img.alt, img.getAttribute("src"), img.getAttribute("data-src"), img.id, img.getAttribute("class"), img.title].join(" "),
    );
  for (const box of [...document.querySelectorAll("input")].filter(typable)) {
    if (box.value.trim()) continue;
    const words = wordsOf(box);
    if (CAPTCHA.test(words) || PICTURE_TEXT.test(words)) return true;
    // Its picture a few levels up, with no other box to type in between them.
    let around = box.parentElement;
    for (let level = 0; around && level < 4; level++, around = around.parentElement) {
      if ([...around.querySelectorAll("input")].filter(typable).length > 1) break;
      if ([...around.querySelectorAll("img")].some(captchaPicture)) return true;
    }
  }
  return false;
}

/** A captcha's picture of text, in any frame of the page, whose box is still empty. */
export async function imageCaptchaShowing(page: Page): Promise<boolean> {
  const main = page.mainFrame();
  const found = await Promise.all(
    [main, ...main.childFrames()].map((f) =>
      within(() => f.evaluate(emptyImageCaptcha), FRAME_READ_MS).catch(() => false),
    ),
  );
  return found.some(Boolean);
}

/** The page after Submit, in any of its frames, is such a check, still unsolved. */
export async function challengeAfterSubmit(page: Page): Promise<boolean> {
  const main = page.mainFrame();
  const found = await Promise.all(
    [main, ...main.childFrames()].map((f) =>
      within(() => f.evaluate(emptyCaptchaAnswer), FRAME_READ_MS).catch(() => false),
    ),
  );
  return found.some(Boolean);
}
