import { describe, expect, it } from "vitest";
import { pickOption } from "../src/plan/options.js";
import { bestRange } from "../src/plan/ranges.js";

const YEARS = ["0–2 years", "3–4 years", "5–7 years", "8–10 years", "10+ years"];
const LPA = ["Less than 10 LPA", "10 - 20 LPA", "20 - 30 LPA", "30 - 40 LPA", "Above 40 LPA"];
const of = (labels: readonly string[], wanted: string) => {
  const index = bestRange(labels, wanted);
  return index === null ? null : labels[index];
};

describe("bestRange", () => {
  it("your number in the range that holds it", () => {
    expect(of(YEARS, "6")).toBe("5–7 years");
    expect(of(YEARS, "6 years")).toBe("5–7 years");
    expect(of(YEARS, "15")).toBe("10+ years");
    expect(of(LPA, "3000000")).toBe("30 - 40 LPA");
    expect(of(LPA, "3000000 INR per year")).toBe(null);
    expect(of(LPA, "40,00,000")).toBe("30 - 40 LPA");
    expect(of(LPA, "500000")).toBe("Less than 10 LPA");
    expect(of(["300,000 - 400,000", "400,001 - 500,000"], "450000")).toBe("400,001 - 500,000");
  });

  it("nothing when it isn't clear: another unit, currency or scale, gaps, dates, notice edges", () => {
    expect(of(YEARS, "6 months")).toBe(null);
    expect(of(["15-30 days", "30-60 days"], "30 days")).toBe(null);
    expect(of(["1-2 months", "2-3 months"], "2")).toBe(null);
    expect(of(["$10,000 - $50,000", "$50,001 - $100,000"], "30000")).toBe(null);
    expect(of(["10k-20k", "20k-30k"], "15000")).toBe(null);
    expect(of(["0-2 years", "5-7 years"], "3")).toBe(null);
    expect(of(YEARS, "6/2020")).toBe(null);
    expect(of(["Yes", "No"], "6")).toBe(null);
    expect(of(["5-7 years"], "6")).toBe(null);
  });

  it("pickOption uses it only after the answer itself matched nothing", () => {
    const options = (labels: readonly string[]) =>
      labels.map((label) => ({ label, value: label }));
    expect(pickOption(options(YEARS), "6")?.label).toBe("5–7 years");
    expect(pickOption(options(["6", "5-7", "8-9"]), "6")?.label).toBe("6");
  });
});
