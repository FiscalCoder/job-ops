/**
 * A notice opened over the form, which only informs and asks nothing (a careers site's "Before
 * submitting" box with an OK and a close ×, drawn as a modal dialog when the last step is filled).
 * It covers the page's Next or Submit, so the button finder rightly found none and the run held.
 * Such a notice is found here and its OK (or its close) is marked data-ac-notice, for the run to
 * press as a person would. Anything else is left alone: a dialog with a field, a choice (Cancel,
 * Accept, Continue, Sign in…), words that undo or claim something, or more than one dialog open.
 * Runs inside the form's frame; self-contained. The rules' sources are given as arguments.
 */
export interface Notice {
  /** The words of the button marked to press. */
  readonly button: string;
  /** The notice's heading, or the start of its words. */
  readonly title: string;
}

export function readNotice(sensitive: string, undoes: string): Notice | null {
  const OK = /^(ok(ay)?|got it|i understand|understood)$/i;
  // A close icon's words: its label, or nothing at all (a bare ×).
  const CLOSE = /^(close|dismiss|x|)$/i;
  const NOT_A_NOTICE = /\bcookies?\b|captcha|robot|password|sign ?(in|up)|log ?in/i;
  for (const old of document.querySelectorAll("[data-ac-notice]")) old.removeAttribute("data-ac-notice");
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const squash = (t: string | null | undefined) =>
    (t ?? "").replace(/[^\p{L}\p{N}&\s]+/gu, " ").replace(/\s+/g, " ").trim();
  const name = (b: HTMLElement) =>
    squash(b.innerText || b.textContent || (b as HTMLInputElement).value) ||
    squash(b.getAttribute("aria-label") || b.getAttribute("title"));
  const modal = (d: Element) => {
    try {
      return d.matches(":modal");
    } catch {
      return false;
    }
  };
  const open = [
    ...document.querySelectorAll<HTMLElement>("[aria-modal='true'], [role='dialog'], [role='alertdialog'], dialog[open]"),
  ].filter((d) => shown(d) && (d.getAttribute("aria-modal") === "true" || modal(d)));
  // A native modal dialog is drawn over everything else, so when there is one it's the one in the way.
  const top = open.filter(modal);
  const outer = (top.length === 1 ? top : open).filter((d) => !open.some((o) => o !== d && o.contains(d)));
  const box = outer.length === 1 ? outer[0] : undefined;
  if (!box) return null;
  if (
    box.querySelector(
      "input:not([type='hidden']):not([type='submit']):not([type='button']), select, textarea, iframe, [contenteditable='true']",
    )
  )
    return null;
  const text = (box.innerText || box.textContent || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 2_000) return null;
  if (NOT_A_NOTICE.test(text) || new RegExp(sensitive, "i").test(text) || new RegExp(undoes, "i").test(text)) return null;
  const buttons = [
    ...box.querySelectorAll<HTMLElement>("button, [role='button'], input[type='submit'], input[type='button']"),
  ].filter(shown);
  // Every button only closes it: one asking for a choice makes it no notice.
  if (!buttons.length || buttons.some((b) => !OK.test(name(b)) && !CLOSE.test(name(b)))) return null;
  const press = buttons.find((b) => OK.test(name(b))) ?? buttons.find((b) => name(b) !== "");
  if (!press || (press as HTMLButtonElement).disabled) return null;
  press.setAttribute("data-ac-notice", "1");
  const heading = box.querySelector("h1, h2, h3, h4, [role='heading']");
  return { button: name(press), title: squash(heading?.textContent).slice(0, 80) || text.slice(0, 80) };
}
