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
  const inBanner = (el: Element) => {
    for (let at: Element | null = el; at && at !== document.body; at = at.parentElement)
      if (/fixed|sticky/.test(getComputedStyle(at).position))
        return /\bcookies?\b/i.test(at.textContent ?? "") && !at.querySelector("textarea, select, [type=email], [type=file]");
    return false;
  };
  const button = [...document.querySelectorAll("button, [role='button'], a")].find(
    (el) => REFUSE.test((el.textContent ?? "").replace(/\s+/g, " ").trim()) && shows(el) && inBanner(el),
  );
  (button as HTMLElement | undefined)?.click();
  return button !== undefined;
}
