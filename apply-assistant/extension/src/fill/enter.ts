import type {
  Frame,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

/**
 * Runs inside the page: until it's let go, Enter can't send the form. A search list with nothing
 * to pick (Greenhouse's School) lets Enter through to the form, which the browser then submits.
 */
export function holdSubmit(on: boolean): void {
  const page = window as unknown as { __acLetGo?: () => void };
  page.__acLetGo?.();
  page.__acLetGo = undefined;
  if (!on) return;
  const stop = (event: Event) => {
    if (event.type === "click") {
      // What the browser does for Enter: clicks the form's submit button for you (no mouse).
      const button = (event.target as Element | null)?.closest?.("button, input");
      const { form, type } = (button ?? {}) as Partial<HTMLButtonElement>;
      if (!form || type !== "submit" || !event.isTrusted) return;
      if ((event as MouseEvent).detail !== 0) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  addEventListener("click", stop, true);
  addEventListener("submit", stop, true);
  page.__acLetGo = () => {
    removeEventListener("click", stop, true);
    removeEventListener("submit", stop, true);
  };
}

/** Enter in a field, to search, pick or add: never to send the application. */
export async function pressEnter(page: Page, frame: Frame): Promise<void> {
  await frame.evaluate(holdSubmit, true);
  try {
    await page.keyboard.press("Enter");
  } finally {
    // The page may have moved on with that key: then there's nothing to let go of.
    await frame.evaluate(holdSubmit, false).catch(() => undefined);
  }
}
