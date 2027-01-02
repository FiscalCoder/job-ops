import { expect, it } from "vitest";
import { bestOption, bestOptionAmong } from "../src/fill/options";

/**
 * A saved "Asian" was taken as "Of other Asian descent (not Indian)" on Uber's form and as
 * "East Asian (…)" on another: the list asks for more than the answer says, so Claude picks.
 */

it("a plain Asian never picks a narrower group by itself", () => {
  for (const labels of [
    ["White", "Of Indian descent", "Of other Asian descent (not Indian)"],
    ["East Asian (including Chinese, Japanese, Korean)", "South Asian (including Indian)", "Southeast Asian"],
    ["Asian - Chinese", "Asian - Indian", "Asian - Japanese", "White"],
  ]) {
    expect(bestOption(labels, "Asian")).toBeNull();
    expect(bestOptionAmong(labels, ["Asian"])).toBeNull();
  }
});

it("the whole group is still picked, and a narrower answer its own choice", () => {
  expect(bestOption(["White", "Asian (Not Hispanic or Latino)"], "Asian")).toBe(1);
  expect(bestOption(["South Asian", "East Asian", "Asian"], "Asian")).toBe(2);
  expect(bestOption(["White", "Asian: Indian, Pakistani, Bangladeshi"], "Asian")).toBe(1);
  expect(bestOption(["White", "Asian or Pacific Islander"], "Asian")).toBe(1);
  const origins = "Asian (Not Hispanic or Latino) - origins in the Far East, Southeast Asia, or the Indian Subcontinent";
  expect(bestOption(["White", origins], "Asian")).toBe(1);
  expect(bestOption(["East Asian", "South Asian"], "South Asian")).toBe(1);
  expect(bestOption(["Asian - Chinese", "Asian - Indian"], "Asian - Indian")).toBe(1);
});
