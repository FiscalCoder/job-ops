import { describe, expect, it } from "vitest";
import { bestCountryOption } from "../src/fill/countries";
import { bestOption } from "../src/fill/options";

/** A phone field's country list in the form's own language, rows showing a flag's title then the name. */
const GERMAN = ["DeutschlandDeutschland", "GhanaGhana", "IndienIndien", "IndonesienIndonesien", "NigerNiger"];

describe("a country list in another language", () => {
  it("picks the answer's country as the list words it", () => {
    expect(bestOption(GERMAN, "India")).toBe(2);
    expect(bestOption(["Allemagne", "Inde", "Indonésie"], "India")).toBe(1);
    expect(bestOption(["Deutschland", "Indien (+91)"], "IN")).toBe(1);
  });

  it("never a country whose name only starts the same, nor one that isn't the answer's", () => {
    expect(bestCountryOption(["NigeriaNigeria", "Ghana"], "Niger")).toBeNull();
    expect(bestCountryOption(["Indonesien", "Indiana"], "India")).toBeNull();
    expect(bestCountryOption(GERMAN, "Not a country")).toBeNull();
  });

  it("an English wording still wins over another language's", () => {
    expect(bestOption(["Indien", "India"], "India")).toBe(1);
    expect(bestCountryOption(["Indien", "IN +91"], "India")).toBe(1);
  });
});
