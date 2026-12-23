import type { Frame, Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { readWall } from "../unattended/page-parts";
import { READ_MS, within } from "./trusted";

/**
 * The emailed code's page as it is when the run holds on it, for the trace: how many of its
 * boxes hold something, its button, and whether a click on that button's middle reaches it (on
 * the frame's own page, and through the company's page around an embedded form). Never what is
 * typed in the boxes. A code typed and sent that leaves the page as it was can then be told
 * apart: typing that didn't land, a button greyed out, or a button under something else.
 */

export interface CodeBoxes {
  readonly boxes: number;
  /** Boxes with something typed in. */
  readonly filled: number;
  readonly button: string | null;
  readonly disabled: boolean;
  /** At the button's middle: "button", "outside" (off the frame's view) or what is on top. */
  readonly hit: string;
  /** The button's middle, in the frame's view. */
  readonly x: number;
  readonly y: number;
  readonly focused: boolean;
  readonly visibility: string;
  readonly message: string;
}

export interface CodePage extends CodeBoxes {
  readonly host: string;
  /** In a frame of another page (a company's page embedding the form). */
  readonly embedded: boolean;
  /** For an embedded form, at the button's middle on the page around it: "frame", "outside" or what covers it. */
  readonly around: string | null;
}

/** Runs in the frame, right after `readWall` marked the code's boxes and button. */
export function codeBoxes(): CodeBoxes {
  const name = (el: Element | null) =>
    el
      ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${
          typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : ""
        }`.slice(0, 80)
      : "nothing";
  const boxes = [...document.querySelectorAll<HTMLInputElement>("[data-ac-wall='code']")];
  const button = document.querySelector<HTMLElement>("[data-ac-wall='submit']");
  const rect = button?.getBoundingClientRect();
  const x = rect ? Math.round(rect.left + rect.width / 2) : 0;
  const y = rect ? Math.round(rect.top + rect.height / 2) : 0;
  let hit = "no button";
  if (button && rect) {
    const top = x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ? null : document.elementFromPoint(x, y);
    hit = x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ? "outside" : top && (top === button || button.contains(top)) ? "button" : name(top);
  }
  const alerts = [...document.querySelectorAll<HTMLElement>("[role='alert'], [aria-live='assertive'], [class*='error' i]")]
    .filter((e) => e.getBoundingClientRect().height > 1)
    .map((e) => (e.innerText ?? e.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return {
    boxes: boxes.length,
    filled: boxes.filter((b) => b.value !== "").length,
    button: button ? (button.innerText || button.textContent || (button as HTMLInputElement).value || "").replace(/\s+/g, " ").trim().slice(0, 60) : null,
    disabled: !!button && ((button as HTMLButtonElement).disabled || button.getAttribute("aria-disabled") === "true"),
    hit,
    x,
    y,
    focused: document.hasFocus(),
    visibility: document.visibilityState,
    message: alerts.join(" · ").slice(0, 200),
  };
}

/** Runs on the frame's element in the page around it: what a click at (x, y) of the frame lands on. */
export function clickAround(frame: Element, x: number, y: number): string {
  const rect = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const left = rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0) + x;
  const top = rect.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0) + y;
  if (left < rect.left || top < rect.top || left >= rect.right || top >= rect.bottom) return "outside";
  if (left < 0 || top < 0 || left >= innerWidth || top >= innerHeight) return "outside";
  const on = document.elementFromPoint(left, top);
  if (on === frame) return "frame";
  return on
    ? `${on.tagName.toLowerCase()}${on.id ? `#${on.id}` : ""}${
        typeof on.className === "string" && on.className.trim() ? `.${on.className.trim().split(/\s+/)[0]}` : ""
      }`.slice(0, 80)
    : "nothing";
}

/** The code page showing now, read in the first frame that has one; null when none does. */
export async function readCodePage(page: Page): Promise<CodePage | null> {
  const main = page.mainFrame();
  for (const frame of [main, ...main.childFrames()].slice(0, 6) as Frame[]) {
    const wall = await within(() => frame.evaluate(readWall), READ_MS).catch(() => null);
    if (wall?.kind !== "code") continue;
    const boxes = await within(() => frame.evaluate(codeBoxes), READ_MS).catch(() => null);
    if (!boxes) return null;
    const embedded = frame !== main;
    let around: string | null = null;
    if (embedded && boxes.hit === "button") {
      const element = await frame.frameElement().catch(() => null);
      around = element
        ? await within(() => element.evaluate(clickAround, boxes.x, boxes.y), READ_MS).catch(() => null)
        : null;
    }
    let host = "";
    try {
      host = new URL(frame.url()).hostname;
    } catch {
      // A frame without an address of its own.
    }
    return { ...boxes, message: boxes.message || wall.message, host, embedded, around };
  }
  return null;
}

/**
 * The page as the wall's look sees it from the form's own frame on: that look reads the page and
 * its first five frames only, so a form in a frame inside a frame, after the page's other frames,
 * or under a company page with a sign-in box of its own, wasn't read there. Everything else is
 * the page's own (its keyboard, its address).
 */
export function fromFrame(page: Page, frame: Frame): Page {
  return new Proxy(page, {
    get(target, key) {
      if (key === "mainFrame") return () => frame;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Where the form's frame sits, for the trace: frames above it, and whether the wall's look reads it. */
export function frameSpot(page: Page, frame: Frame): { depth: number; siblings: number; read: boolean } {
  let depth = 0;
  for (let up = frame.parentFrame(); up; up = up.parentFrame()) depth++;
  const main = page.mainFrame();
  const children = main.childFrames();
  return { depth, siblings: children.length, read: [main, ...children].slice(0, 6).includes(frame) };
}

/** One line for the trace. */
export function describeCodePage(state: CodePage): string {
  const where = state.embedded ? `a form embedded in the page, from ${state.host}` : state.host;
  const button = state.button === null ? "no button to send it" : `"${state.button}"${state.disabled ? " greyed out" : ""}`;
  const lands =
    state.button === null
      ? ""
      : state.hit === "outside"
        ? ", out of the form's view"
        : state.hit !== "button"
          ? `, covered by ${state.hit} on the form`
          : state.around === "outside"
            ? ", out of view on the page around the form"
            : state.around && state.around !== "frame"
              ? `, covered by ${state.around} on the page around the form`
              : ", a click on it reaches it";
  return `Code page still showing on ${where}: ${state.filled} of ${state.boxes} box(es) typed in; ${button}${lands}${
    state.message ? `; it says "${state.message}"` : ""
  }${state.focused ? "" : "; the form doesn't have the focus"}`;
}
