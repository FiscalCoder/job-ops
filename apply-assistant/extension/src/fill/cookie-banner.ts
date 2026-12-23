/**
 * Closes a cookie banner by refusing the cookies that aren't needed, as you would: lying over the
 * form, it takes the clicks meant for what's under it (a Country list, 2026-12-14).
 * A banner with no such button stays; nothing is ever accepted. Runs inside the page (the tab's
 * own, not the form's frame). True when one was closed.
 */
export function refuseCookies(): boolean {
  const REFUSE =
    /^((reject|decline|refuse|deny)( all| optional| non-?essential)?( cookies)?|(use |accept |allow )?(only )?(strictly )?(necessary|essential)( cookies)?( only)?)$/i;
  const shows = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
  // Up through a web component's boundary too: an element at a shadow root's top, its host.
  const up = (at: Element) => at.parentElement ?? ((at.getRootNode() as ShadowRoot).host ?? null);
  const inBanner = (el: Element) => {
    for (let at: Element | null = el; at && at !== document.body; at = up(at))
      if (/fixed|sticky/.test(getComputedStyle(at).position))
        return /\bcookies?\b/i.test(`${at.textContent ?? ""} ${at.shadowRoot?.textContent ?? ""}`) && !at.querySelector("textarea, select, [type=email], [type=file]");
    return false;
  };
  const fits = (el: Element) =>
    REFUSE.test((el.textContent ?? "").replace(/\s+/g, " ").trim()) && shows(el) && inBanner(el);
  let button = [...document.querySelectorAll("button, [role='button'], a")].find(fits);
  // Not on the page itself: a consent wall drawn inside a web component (an open shadow root,
  // nested ones too), whose overlay takes every click and keystroke meant for the form.
  if (!button) {
    const roots: ShadowRoot[] = [];
    const visit = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll("*"))
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          visit(el.shadowRoot);
        }
    };
    visit(document);
    for (const root of roots) {
      button = [...root.querySelectorAll("button, [role='button'], a")].find(fits);
      if (button) break;
    }
  }
  // Still none: a banner that words its refuse button "Opt Out", or the site's own words on a
  // button the consent widget marks as its decline one by class (left up, it lay over Next and
  // took its click, 2026-12-22). A button that says it accepts is never clicked.
  if (!button) {
    const OPT_OUT = /^opt[- ]?out( of)?( all| optional| non-?essential)?( cookies)?$/i;
    const MARKED = /(^|[\s_-])(decline|reject|refuse|deny)([\s_-]|$)/i;
    const ACCEPTS = /accept|allow|agree|got it|okay|^ok\b|consent|continue/i;
    const optsOut = (el: Element) => {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      const marked = MARKED.test(el.getAttribute("class") ?? "") && text !== "" && !ACCEPTS.test(text);
      return (OPT_OUT.test(text) || marked) && shows(el) && inBanner(el);
    };
    button = [...document.querySelectorAll("button, [role='button'], a")].find(optsOut);
  }
  // What was clicked, kept for the run's trace (refusedControl): a refusal followed by the page
  // loading anew lost an attached resume, and the trace couldn't say if a link or a script did it.
  // Never in the way of the click: an address that can't be read is told as none.
  if (button) {
    const link = button.closest("a[href]") as HTMLAnchorElement | null;
    let href: string | null = null;
    try {
      const at = link ? new URL(link.href, location.href) : null;
      if (at && /^https?:$/.test(at.protocol)) href = `${at.origin}${at.pathname}${at.hash ? "#" : ""}`;
    } catch {}
    (window as unknown as { __acRefusedCookies?: RefusedControl }).__acRefusedCookies = {
      tag: button.tagName.toLowerCase(),
      text: (button.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
      href,
      inForm: !!button.closest("form"),
    };
  }
  (button as HTMLElement | undefined)?.click();
  return button !== undefined;
}

/** The control refuseCookies clicked: its tag, words, link target (no query) and whether a form holds it. */
export type RefusedControl = { tag: string; text: string; href: string | null; inForm: boolean };

/** Runs inside the page right after refuseCookies: what it clicked, or null. */
export function refusedControl(): RefusedControl | null {
  return (window as unknown as { __acRefusedCookies?: RefusedControl }).__acRefusedCookies ?? null;
}
