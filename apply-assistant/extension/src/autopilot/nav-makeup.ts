/**
 * What a page is made of, read when readNavPage found nothing clickable on it though Claude saw
 * something to click in its screenshot (an "Apply Now" named by its words, since the outline gave
 * no ref). Each way a page hides its buttons from readNavPage leaves its own sign here: open
 * shadow roots holding them, custom elements with none open (a closed root), a canvas the size of
 * the window, clickables that are neither buttons nor links (a div with a handler), or frames past
 * those read. Runs inside the page, so it stays self-contained.
 */

/** clickable, handler, tabindex: it or what holds it is a button or link readNavPage reads, has onclick, a tabindex. */
export interface WordedElement {
  readonly tag: string;
  readonly role: string;
  readonly clickable: boolean;
  readonly pointer: boolean;
  readonly handler: boolean;
  readonly tabindex: boolean;
  /** Inside an open shadow root. */
  readonly shadow: boolean;
  readonly shown: boolean;
}

export interface PageMakeup {
  readonly elements: number;
  /** Buttons and links readNavPage reads in the document itself, and those on show; those on show in open shadow roots. */
  readonly clickables: number;
  readonly shownClickables: number;
  readonly openShadowRoots: number;
  readonly shadowClickables: number;
  /** Custom elements holding no open shadow root: a closed one, or not drawn yet. */
  readonly hostsWithoutRoot: number;
  /** Canvases on show covering at least a quarter of the window. */
  readonly canvases: number;
  readonly iframes: number;
  readonly textLength: number;
  /** Innermost elements worded like the words asked for (at most 5). */
  readonly worded: readonly WordedElement[];
}

export function readPageMakeup(words: string): PageMakeup {
  const CLICKABLE = "a[href], button, [role='button'], [role='link'], input[type='submit'], input[type='button']";
  const squash = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const roots: (Document | ShadowRoot)[] = [document];
  for (let i = 0; i < roots.length && roots.length < 200; i++)
    for (const el of roots[i]!.querySelectorAll("*")) if (el.shadowRoot) roots.push(el.shadowRoot);
  const every = roots.map((root) => ({ root, els: [...root.querySelectorAll<HTMLElement>("*")] }));
  const light = [...document.querySelectorAll<HTMLElement>(CLICKABLE)];
  const inShadow = roots.slice(1).flatMap((r) => [...r.querySelectorAll<HTMLElement>(CLICKABLE)]);
  const windowArea = Math.max(1, window.innerWidth * window.innerHeight);
  const wanted = squash(words).toLowerCase();
  const wordsOf = (el: HTMLElement) =>
    squash(el.textContent || el.getAttribute("aria-label") || (el as HTMLInputElement).value).toLowerCase();
  const worded: WordedElement[] = [];
  for (const { root, els } of every) {
    for (const el of els) {
      if (!wanted || worded.length >= 5 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/i.test(el.tagName)) continue;
      if (wordsOf(el) !== wanted || [...el.children].some((c) => wordsOf(c as HTMLElement) === wanted)) continue;
      worded.push({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") ?? "",
        clickable: el.closest(CLICKABLE) !== null,
        pointer: getComputedStyle(el).cursor === "pointer",
        handler: el.closest("[onclick]") !== null || typeof el.onclick === "function",
        tabindex: el.closest("[tabindex]") !== null,
        shadow: root !== document,
        shown: shown(el),
      });
    }
  }
  const all = every.flatMap(({ els }) => els);
  return {
    elements: all.length,
    clickables: light.length,
    shownClickables: light.filter(shown).length,
    openShadowRoots: roots.length - 1,
    shadowClickables: inShadow.filter(shown).length,
    hostsWithoutRoot: all.filter((el) => el.tagName.includes("-") && !el.shadowRoot).length,
    canvases: all.filter((el) => {
      if (el.tagName !== "CANVAS" || !shown(el)) return false;
      const box = el.getBoundingClientRect();
      return box.width * box.height >= windowArea / 4;
    }).length,
    iframes: all.filter((el) => el.tagName === "IFRAME").length,
    textLength: squash(document.body?.innerText ?? document.body?.textContent).length,
    worded,
  };
}
