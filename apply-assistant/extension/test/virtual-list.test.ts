// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { markPartlyDrawn } from "../src/fill/virtual-list";

const ROWS = "[role='option']";

/** jsdom has no layout: 10 rows of 20px drawn in a list 2,000px tall, 200px of it in view. */
function layout(): void {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
  for (const [name, size] of [["scrollHeight", 2_000], ["clientHeight", 200]] as const)
    vi.spyOn(Element.prototype, name, "get").mockImplementation(function (this: Element) {
      return this.id === "box" ? size : 100;
    });
}

it("only an open list that draws some of its rows, never a scrolling part of the form", () => {
  layout();
  const rows = '<div role="option">Germany</div>'.repeat(10);
  document.body.innerHTML = `<ul role="listbox" id="box">${rows}</ul>`;
  expect(markPartlyDrawn(ROWS)).toEqual({ total: 2_000, view: 200, top: 0 });
  // Options that aren't in a list, and a form section that scrolls around one.
  document.body.innerHTML = `<div id="box">${rows}</div>`;
  expect(markPartlyDrawn(ROWS)).toBe(null);
  document.body.innerHTML = `<div id="box"><input><input><ul role="listbox">${rows}</ul></div>`;
  expect(markPartlyDrawn(ROWS)).toBe(null);
  vi.restoreAllMocks();
});
