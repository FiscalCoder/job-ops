import type { Frame } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { bestOption, sleep } from "./options";
import { OPEN_CHOICES, pickOpenChoice } from "./site-help";

/**
 * A long list that draws only the rows in view (Recruitee's phone countries: Germany to Ghana
 * while Germany is picked, so "India" isn't there to click): scrolled through to find your answer.
 */

const MAX_SCROLLS = 80;
const DRAW_MS = 60;
const PICK_MS = 600;

interface Row {
  readonly label: string;
  /** Where the list was scrolled to when the row showed. */
  readonly top: number;
}

/**
 * Marks the open list that draws only some of its rows, with its height, the part in view and
 * where it's scrolled to; null when there's none (every row is drawn). Runs inside the page.
 */
export function markPartlyDrawn(selector: string): { total: number; view: number; top: number } | null {
  for (const old of document.querySelectorAll("[data-ac-scroll]"))
    old.removeAttribute("data-ac-scroll");
  const rows = [...document.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => el.offsetParent !== null && el.closest("[role='listbox']") !== null,
  );
  let box = rows[0]?.parentElement ?? null;
  for (let hops = 0; box && hops < 4 && box.scrollHeight <= box.clientHeight + 5; hops++)
    box = box.parentElement;
  if (!box || box === document.body || box === document.documentElement) return null;
  if (box.scrollHeight <= box.clientHeight + 5) return null;
  // A scrolling part of the form itself isn't a list (a popup may hold its own search box).
  if (box.querySelectorAll("input, select, textarea").length > 1) return null;
  const list = box;
  const drawn = rows
    .filter((el) => list.contains(el))
    .reduce((sum, el) => sum + el.offsetHeight, 0);
  // All rows are drawn: scrolling shows nothing new.
  if (drawn >= list.scrollHeight * 0.8) return null;
  list.setAttribute("data-ac-scroll", "1");
  return { total: list.scrollHeight, view: list.clientHeight, top: list.scrollTop };
}

/** Scrolls the marked list, as a page in a background tab wouldn't report by itself. */
function scrollMarked(top: number): void {
  const list = document.querySelector("[data-ac-scroll]");
  if (!list) return;
  list.scrollTop = top;
  list.dispatchEvent(new Event("scroll"));
}

const drawnRows = (selector: string): string[] =>
  [...(document.querySelector("[data-ac-scroll]")?.querySelectorAll<HTMLElement>(selector) ?? [])]
    .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

/** Where the marked list is scrolled to show that row in its middle (rows are drawn past its edge). */
function centred(selector: string, label: string): number | null {
  const list = document.querySelector("[data-ac-scroll]");
  const row = [...(list?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
    (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim() === label,
  );
  if (!list || !row) return null;
  const below = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return Math.max(0, list.scrollTop + below - list.clientHeight / 2);
}

async function scrollTo(frame: Frame, top: number): Promise<void> {
  await frame.evaluate(scrollMarked, top);
  await sleep(DRAW_MS);
}

/** Picks your answer from an open list that draws only the rows in view; null when it can't. */
export async function pickScrolled(frame: Frame, wanted: string): Promise<string | null> {
  try {
    const size = await frame.evaluate(markPartlyDrawn, OPEN_CHOICES);
    if (!size) return null;
    const step = Math.max(20, Math.floor(size.view * 0.8));
    const rows: Row[] = [];
    for (let i = 0; i < MAX_SCROLLS && i * step < size.total; i++) {
      const top = i * step;
      await scrollTo(frame, top);
      for (const label of await frame.evaluate(drawnRows, OPEN_CHOICES))
        if (!rows.some((r) => r.label === label)) rows.push({ label, top });
    }
    const index = bestOption(
      rows.map((r) => r.label),
      wanted,
    );
    const row = index === null ? undefined : rows[index];
    if (!row) {
      // Left as it was for the ways after this one.
      await scrollTo(frame, size.top);
      return null;
    }
    await scrollTo(frame, row.top);
    const middle = await frame.evaluate(centred, OPEN_CHOICES, row.label);
    if (middle !== null) await scrollTo(frame, middle);
    return await pickOpenChoice(frame, row.label, PICK_MS);
  } catch {
    // The list closed or the page moved on: the ways after this one are tried.
    return null;
  }
}
