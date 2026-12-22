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
  (button as HTMLElement | undefined)?.click();
  return button !== undefined;
}
