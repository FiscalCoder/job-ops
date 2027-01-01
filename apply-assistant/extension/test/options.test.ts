import { describe, expect, it } from "vitest";
import { bestFound, bestOption, sameWords, selectionMatches } from "../src/fill/options";

describe("number ranges and doubled names", () => {
  it("your number's range, only when no choice words your answer", () => {
    expect(bestOption(["0–2 years", "3–4 years", "5–7 years"], "6")).toBe(2);
    expect(bestOption(["20 - 30 LPA", "30 - 40 LPA"], "3000000")).toBe(1);
    expect(bestOption(["5-7", "6"], "6")).toBe(1);
  });

  it('"IndiaIndia" shows India; "India" never shows "IndiaGermany"', () => {
    expect(selectionMatches("IndiaIndia", "India")).toBe(true);
    expect(selectionMatches("IndiaGermany", "India")).toBe(false);
  });
});

describe("sameWords", () => {
  it("the same words in any order, plurals and small words aside", () => {
    expect(
      sameWords("Management Information Systems", "Information System Management"),
    ).toBe(true);
    expect(sameWords("Science, Computer", "Computer Science")).toBe(true);
    expect(sameWords("Bachelor of Science", "Bachelors Science")).toBe(true);
  });

  it("a word more or less is a different thing", () => {
    expect(
      sameWords(
        "Artificial Intelligence and Robotics",
        "Artificial Intelligence and Machine Learning",
      ),
    ).toBe(false);
    expect(sameWords("Computer Science", "Computer Science Engineering")).toBe(false);
    expect(sameWords("", "Computer Science")).toBe(false);
  });
});

describe("bestFound", () => {
  const found = [
    "Machine Learning",
    "Artificial Intelligence and Robotics",
    "Management Information Systems",
    "Computer Science",
  ];

  it("your answer as the list words it, else the same words in another order", () => {
    expect(bestFound(found, "Computer Science")).toBe("Computer Science");
    expect(bestFound(found, "Information System Management")).toBe(
      "Management Information Systems",
    );
  });

  it("nothing that is your answer: none (Claude picks then)", () => {
    expect(bestFound(found, "Artificial Intelligence and Machine Learning")).toBeNull();
    expect(bestFound([], "Computer Science")).toBeNull();
  });
});

it("a PG diploma is never the high school one (Oracle)", () => {
  const list = ["Bachelor's Degree", "High School Diploma", "Master's Degree"];
  expect(bestFound(["High School Diploma", "High School Diploma/GED"], "Diploma")).toBeNull();
  expect(bestFound(list, "PG Diploma")).toBe("Master's Degree");
  expect(bestFound([...list, "Diploma"], "Diploma")).toBe("Diploma");
  expect(bestFound(list, "High School Diploma")).toBe("High School Diploma");
});

describe("a school listed under another kind", () => {
  const listed = ["Academy College", "Saint Example Mission University", "Mission College"];

  it("is found when every distinctive word of its name is the same", () => {
    expect(bestFound(listed, "Saint Example Mission College")).toBe(
      "Saint Example Mission University",
    );
  });

  it("is never a different school that shares a word or two, or another kind of institute", () => {
    expect(bestFound(["Loyola University"], "Loyola College")).toBeNull();
    expect(bestFound(["St. Xavier's University"], "Xavier College")).toBeNull();
    expect(
      bestFound(["Indian Institute of Technology"], "Indian Institute of Information Technology"),
    ).toBeNull();
  });
});

describe("sameMonth", () => {
  it("a planned month matches a date the field shows in that month", async () => {
    const { sameMonth } = await import("../src/fill/options");
    expect(sameMonth("09/01/2025", "09/2025")).toBe(true);
    expect(sameMonth("9/30/2025", "09/2025")).toBe(true);
    expect(sameMonth("2025-09-01", "09/2025")).toBe(true);
    expect(sameMonth("Sep 2025", "2025-09")).toBe(true);
    expect(sameMonth("September 2025", "09/2025")).toBe(true);
  });

  it("not another month or year, a day-first date, or text that isn't a date", async () => {
    const { sameMonth } = await import("../src/fill/options");
    expect(sameMonth("10/01/2025", "09/2025")).toBe(false);
    expect(sameMonth("09/01/2024", "09/2025")).toBe(false);
    expect(sameMonth("01/09/2025", "09/2025")).toBe(false);
    expect(sameMonth("Computer Science", "09/2025")).toBe(false);
    expect(sameMonth("09/01/2025", "Computer Science")).toBe(false);
  });
});
