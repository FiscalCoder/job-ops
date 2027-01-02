import type { Frame, Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

/**
 * A new account's password asked for on the application form itself (Avature): its empty boxes,
 * marked data-ac-new-password. A form with one password is a sign-in unless the box says it's a
 * new one. Runs inside the form's frame; self-contained.
 */
function markNewPasswords(): number {
  for (const old of document.querySelectorAll("[data-ac-new-password]")) old.removeAttribute("data-ac-new-password");
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type='password']")].filter(
    (i) =>
      shown(i) && !i.disabled && i.value === "" &&
      (/new-password/i.test(i.autocomplete || i.getAttribute("autocomplete") || "") ||
        (i.form?.querySelectorAll("input[type='password']").length ?? 0) === 2),
  );
  for (const box of boxes) box.setAttribute("data-ac-new-password", "1");
  return boxes.length;
}

/** Types the site's own password (kept by the server) into them; how many there were. */
export async function fillNewPasswords(
  page: Page,
  frame: Frame,
  password: (host: string) => Promise<string>,
): Promise<number> {
  if (!(await frame.evaluate(markNewPasswords))) return 0;
  const value = await password(new URL(frame.url()).hostname);
  const boxes = await frame.$$("[data-ac-new-password]");
  for (const box of boxes) {
    await box.click();
    await page.keyboard.type(value);
  }
  return boxes.length;
}
