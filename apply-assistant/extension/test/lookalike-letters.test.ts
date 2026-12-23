import { describe, expect, it } from "vitest";
import {
  bestFound,
  bestOption,
  bestOptionAmong,
  selectionMatches,
} from "../src/fill/options";
import { showsValue } from "../src/fill/site-help";

/**
 * A capital I and a small l look the same in most fonts, so a list typed by hand can word your
 * answer with the other letter ("Linkedln" for "LinkedIn"). Seen on a Workday "How Did You Hear
 * About Us?" list: nothing picked it, and when Claude clicked it, the field showing it was taken
 * for a failure, twice, and the application was held.
 */
describe("a choice that differs from your answer only by I for l", () => {
  const list = ["Back", "Indeed", "Linkedln", "Naukri"];

  it("is picked from a list when nothing else is your answer", () => {
    expect(bestOption(list, "LinkedIn")).toBe(2);
    expect(bestOptionAmong(list, ["LinkedIn"])).toBe(2);
    expect(bestFound(list, "LinkedIn")).toBe("Linkedln");
  });

  it("shows your answer once picked (the field's read-back)", () => {
    expect(selectionMatches("Linkedln", "LinkedIn")).toBe(true);
    expect(showsValue("Linkedln", "LinkedIn")).toBe(true);
    expect(selectionMatches("LinkedIn", "Linkedln")).toBe(true);
  });

  it("never wins over a choice worded as your answer", () => {
    expect(bestOption(["Linkedln", "LinkedIn"], "LinkedIn")).toBe(1);
    expect(bestOptionAmong(["Linkedln", "Job Board", "LinkedIn"], ["LinkedIn"])).toBe(2);
  });

  it("is only that confusion: no other letter, no other word", () => {
    // A small i is never taken for an l ("Mail" isn't "Mall").
    expect(bestOption(["Mall"], "Mail")).toBeNull();
    expect(selectionMatches("Mall", "Mail")).toBe(false);
    expect(bestOption(["Linkedln Learning"], "LinkedIn")).toBeNull();
    expect(selectionMatches("Indeed", "LinkedIn")).toBe(false);
    expect(selectionMatches("", "LinkedIn")).toBe(false);
  });
});
