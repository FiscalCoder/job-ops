/**
 * Why no button was found to take the page on. A filled form was held on "No Next or Submit button
 * found" on every run of one careers site, and the trace couldn't tell whether its send button had
 * words the finder doesn't know, sat in a header or nav, was no button element, wasn't shown, or was
 * behind an open dialog. What the page's buttons are like is told before the hold, the ones most
 * likely to send the form first (in a form with fields, a submit button, past a filled field, last).
 * Runs inside the form's frame; self-contained. Only the page's own words, never a field's value.
 */
export interface NoOnwardButton {
  readonly text: string;
  readonly tag: string;
  readonly type: string; // a button's or input's type, a link's role
  readonly shown: boolean;
  readonly disabled: boolean;
  readonly inForm: boolean; // in a form that has fields
  readonly inChrome: string; // "header", "nav" or "footer" when it sits in one, else ""
  readonly afterFilled: boolean; // past a field already filled on the page
}

export interface NoOnward {
  readonly buttons: readonly NoOnwardButton[];
  readonly total: number; // every button and link on the page, before the cut
  readonly forms: number; // forms with fields
  readonly dialogs: number; // dialogs shown over the page
  readonly frames: number;
}

const LIMIT = 12;

export function readNoOnward(): NoOnward {
  const LIMIT_IN = 12;
  const squash = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  const words = (el: Element) =>
    squash(
      (el as HTMLElement).innerText ||
        el.textContent ||
        (el as HTMLInputElement).value ||
        el.getAttribute("aria-label") ||
        el.getAttribute("title"),
    );
  const FIELDS =
    "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='search']), select, textarea";
  const shown = (el: Element) => {
    const b = el.getBoundingClientRect();
    return b.width > 1 && b.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const filled = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='search']), textarea",
    ),
  ].filter((i) => {
    if (i instanceof HTMLInputElement && (i.type === "checkbox" || i.type === "radio")) return i.checked;
    if (i instanceof HTMLInputElement && i.type === "file") return (i.files?.length ?? 0) > 0;
    return i.value.trim() !== "";
  });
  const all = [
    ...document.querySelectorAll<HTMLElement>(
      "button, [role='button'], input[type='submit'], input[type='button'], input[type='image'], a[href], [role='link']",
    ),
  ];
  const seen = all.map((el, at) => {
    const form = el.closest("form");
    const chrome = el.closest("header, nav, footer");
    const button: NoOnwardButton = {
      text: words(el),
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute("type") ?? el.getAttribute("role") ?? "",
      shown: shown(el),
      disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true",
      inForm: form?.querySelector(FIELDS) != null,
      inChrome: chrome ? chrome.tagName.toLowerCase() : "",
      afterFilled: filled.some((f) => (f.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
    };
    const link = button.tag === "a" || button.type === "link";
    const score =
      (button.inForm ? 8 : 0) + (button.type === "submit" ? 4 : 0) + (button.afterFilled ? 2 : 0) + (link ? 0 : 1);
    return { button, score, at };
  });
  // The likeliest first; among equals, the one further down the page.
  seen.sort((a, b) => b.score - a.score || b.at - a.at);
  const forms = [...document.querySelectorAll("form")].filter((f) => f.querySelector(FIELDS) != null).length;
  const dialogs = [
    ...document.querySelectorAll("[aria-modal='true'], [role='dialog'], [role='alertdialog'], dialog[open]"),
  ].filter(shown).length;
  return {
    buttons: seen.slice(0, LIMIT_IN).map((s) => s.button),
    total: all.length,
    forms,
    dialogs,
    frames: document.querySelectorAll("iframe, frame").length,
  };
}

/** One line for the trace: the page's buttons as the finder saw them. */
export function describeNoOnward(seen: NoOnward): string {
  const one = (b: NoOnwardButton) => {
    const parts = [
      b.tag + (b.type ? ` ${b.type}` : ""),
      b.shown ? "" : "not shown",
      b.disabled ? "disabled" : "",
      b.inForm ? "in a form with fields" : "",
      b.inChrome ? `in the ${b.inChrome}` : "",
      b.afterFilled ? "past a filled field" : "",
    ].filter(Boolean);
    return `"${b.text}" (${parts.join(", ")})`;
  };
  const list = seen.buttons.slice(0, LIMIT).map(one).join(", ") || "none";
  const more = seen.total > seen.buttons.length ? ` and ${seen.total - seen.buttons.length} more` : "";
  return `No Next or Submit known on the page: its buttons ${list}${more}; ${seen.forms} form(s) with fields, ${seen.dialogs} dialog(s) shown, ${seen.frames} frame(s)`;
}
