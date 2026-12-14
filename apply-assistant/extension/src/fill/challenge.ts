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
