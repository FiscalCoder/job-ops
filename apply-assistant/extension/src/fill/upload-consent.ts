/**
 * The question a site asks before it takes a file ("Data Privacy Agreement … I have read the
 * Privacy Statement": Cancel / I Agree, Eightfold's): left open, the resume was never in and
 * Submit was refused. Its agree button is marked data-ac-consent, for the run to press. Only a
 * modal dialog about privacy, with nothing to fill in, no marketing, and only ways to agree or
 * leave. Runs inside the form's frame; self-contained.
 */
export function readUploadConsent(): string | null {
  for (const old of document.querySelectorAll("[data-ac-consent]")) old.removeAttribute("data-ac-consent");
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const name = (b: Element) => (b.textContent || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  const AGREE = /^(i |yes,? i )?(agree|accept|acknowledge)$/i;
  const LEAVE = /^(cancel|close|decline|i (do not|don't) (agree|accept)|disagree|×|)$/i;
  for (const box of document.querySelectorAll("[role='dialog'][aria-modal='true'], dialog[open]")) {
    if (!shown(box) || box.querySelector("input:not([type='hidden']), select, textarea, iframe")) continue;
    const text = (box.textContent ?? "").replace(/\s+/g, " ");
    if (!/privacy|personal (data|information)/i.test(text) || /\bcookies?\b|marketing|newsletter|job alerts?|promotion/i.test(text)) continue;
    const buttons = [...box.querySelectorAll("button, [role='button']")].filter(shown);
    // "Confirm" only where the words ask to agree (Applied Materials).
    const asks = /\bagree to\b.{0,80}\b(privacy|personal)/i.test(text);
    const agree = buttons.filter((b) => AGREE.test(name(b)) || (asks && /^confirm$/i.test(name(b))));
    if (agree.length !== 1 || buttons.some((b) => b !== agree[0] && !LEAVE.test(name(b)))) continue;
    agree[0]?.setAttribute("data-ac-consent", "1");
    return name(agree[0] as Element);
  }
  return null;
}
