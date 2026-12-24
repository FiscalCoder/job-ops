/**
 * Why the button marked to take the page on (`data-ac-send`) took no click. Puppeteer's click
 * threw "Node is either not clickable or not an Element" on a Submit the page read as shown: the
 * same throw comes from a button hidden or drawn again since it was read, one in a part of the
 * page that can't be scrolled to it (a fixed or clipped panel, the page's scrolling turned off),
 * and the job page's own Apply behind a form opened over it, and the trace couldn't tell which.
 * Runs inside the form's frame; self-contained. Only the page's own words, never a field's value.
 */
export interface Unclickable {
  readonly text: string;
  readonly boxes: number; // none: hidden or drawn away since it was read
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly window: { readonly width: number; readonly height: number };
  readonly inWindow: boolean;
  readonly pageLocked: boolean; // the page's own scrolling is off (as when a panel is open over it)
  readonly inFixed: boolean; // in a part fixed to the window, which no scroll moves
  readonly clipped: boolean; // cut off by a part around it that hides what overflows
  readonly inForm: boolean; // in a form that has fields
  readonly covered: string | null; // what a click at its middle reaches instead, when in the window
  /** What lies over the window's middle and holds fields but not the button: a form opened over the page. */
  readonly panel: { readonly fields: number; readonly buttons: readonly string[] } | null;
}

export function readUnclickable(): Unclickable | null {
  const button = document.querySelector<HTMLElement>("[data-ac-send]");
  if (!button) return null;
  const squash = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  const words = (el: Element) =>
    squash((el as HTMLElement).innerText || el.textContent || (el as HTMLInputElement).value || el.getAttribute("aria-label"));
  const FIELDS =
    "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='search']), select, textarea";
  const shown = (el: Element) => {
    const b = el.getBoundingClientRect();
    return b.width > 1 && b.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const root = document.documentElement;
  const width = root.clientWidth || window.innerWidth;
  const height = root.clientHeight || window.innerHeight;
  const boxes = button.getClientRects().length;
  const r = button.getBoundingClientRect();
  const box = boxes
    ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
    : null;
  const inWindow = box !== null && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height;
  let inFixed = false;
  let clipped = false;
  for (let at = button.parentElement; at && at !== document.body && at !== root; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.position === "fixed") inFixed = true;
    if (/hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) {
      const b = at.getBoundingClientRect();
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.left < b.left - 1 || r.right > b.right + 1)
        clipped = true;
    }
  }
  const body = document.body ? getComputedStyle(document.body) : null;
  const pageLocked =
    body !== null &&
    (body.position === "fixed" || /hidden|clip/.test(body.overflowY) || /hidden|clip/.test(getComputedStyle(root).overflowY));
  const form = button.closest("form");
  const at = (x: number, y: number) =>
    typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  let covered: string | null = null;
  if (inWindow) {
    const x = Math.min(Math.max(r.left + r.width / 2, 0), width - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), height - 1);
    const hit = at(x, y);
    if (hit && !button.contains(hit)) covered = `${hit.tagName.toLowerCase()}${words(hit) ? ` "${words(hit)}"` : ""}`;
  }
  let panel: Unclickable["panel"] = null;
  const middle = at(width / 2, height / 2);
  if (middle && middle !== document.body && middle !== root && !middle.contains(button)) {
    let top: Element = middle;
    while (top.parentElement && top.parentElement !== document.body && top.parentElement !== root && !top.parentElement.contains(button))
      top = top.parentElement;
    const fields = [...top.querySelectorAll(FIELDS)].filter((f) => shown(f) || (f as HTMLInputElement).type === "file");
    const buttons = [...top.querySelectorAll("button, [role='button'], input[type='submit']")].filter(shown);
    if (fields.length) panel = { fields: fields.length, buttons: buttons.map(words).filter(Boolean).slice(0, 5) };
  }
  const inForm = form?.querySelector(FIELDS) != null;
  return { text: words(button), boxes, box, window: { width, height }, inWindow, pageLocked, inFixed, clipped, inForm, covered, panel };
}

/** One line for the trace: what about the button kept the click from it. */
export function describeUnclickable(seen: Unclickable | null, text: string): string {
  if (!seen) return `"${text}" took no click and is no longer marked on the page (drawn again)`;
  const parts: string[] = [];
  if (!seen.boxes) parts.push("it has no box on the page now (hidden or drawn again since it was read)");
  else if (!seen.inWindow) {
    const where = `it lies outside the window (at ${seen.box?.x ?? 0},${seen.box?.y ?? 0}; the window is ${seen.window.width}x${seen.window.height})`;
    const why = [
      seen.pageLocked ? "the page's scrolling is turned off" : "",
      seen.clipped ? "a part around it hides what overflows" : seen.inFixed ? "it's in a part fixed to the window" : "",
    ].filter(Boolean);
    parts.push(why.length ? `${where}: ${why.join(", ")}` : where);
  }
  if (seen.covered) parts.push(`a click at its middle reaches ${seen.covered}`);
  if (seen.panel)
    parts.push(
      `over the page lies a part with ${seen.panel.fields} field(s) and its own button(s) ${seen.panel.buttons.map((b) => `"${b}"`).join(", ") || "none"}, which this button is outside of`,
    );
  parts.push(seen.inForm ? "it's in a form with fields" : "it's in no form with fields");
  return `"${seen.text || text}" took no click: ${parts.join("; ")}`;
}
