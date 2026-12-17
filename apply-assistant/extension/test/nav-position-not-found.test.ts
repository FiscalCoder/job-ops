// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED, MISSING, readNavPage } from "../src/autopilot/nav-page";

/**
 * A hosted careers page whose posting was removed says "Position not found..." and links to the
 * company's main page. The plain-code reader calls that closed (in the page's own words, so it
 * expires like any closed posting) instead of leaving it to Claude, whose verdict is only held.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("a removed posting's own words", () => {
  it("a page saying Position Not found... is closed", () => {
    document.title = "Careers | Acme";
    document.body.innerHTML = `<header><a href="https://acme.example/">Acme</a></header>
      <main><h2>Position Not found...</h2><p>Go to <a href="https://acme.example/careers">Acme main page</a></p></main>`;
    const page = readNavPage();
    expect(page.closed).toMatch(/position not found/i);
    expect(page.form).toBe(false);
  });

  it("the existing closed wording still comes first", () => {
    document.title = "Careers";
    document.body.innerHTML = `<h1>Sorry, this job is no longer available</h1><p>Position not found</p>`;
    expect(readNavPage().closed).toBe("job is no longer available");
  });

  it("only near the top, like the other closed wording", () => {
    document.title = "Backend Developer | Acme";
    document.body.innerHTML = `<h1>Backend Developer</h1><p>${"We build things. ".repeat(100)}</p><p>Position not found? See all jobs.</p>`;
    expect(readNavPage().closed).toBeNull();
  });

  it("wording", () => {
    for (const text of [
      "Position Not found...",
      "Posting not found",
      "The opening could not be found",
      "Requisition was not found",
    ])
      expect(MISSING.test(text), text).toBe(true);
    for (const text of [
      "Positions found: 12",
      "No positions found for your search",
      "Remote position, apply now",
      "Not found what you need? Contact us",
    ])
      expect(MISSING.test(text), text).toBe(false);
    // Not already known: this is the fallback for what the existing wording misses.
    expect(CLOSED.test("Position Not found...")).toBe(false);
  });
});
