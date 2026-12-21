import { describe, expect, it } from "vitest";
import { formatBankValue } from "../src/plan/bank-format.js";
import type { FormField } from "../src/plan/gh-schema.js";

const text = (label: string): FormField => ({
  ref: "question_1",
  label,
  type: "text",
  required: true,
  options: [],
  section: "main",
});

describe("notice period asked in days, in brackets", () => {
  // A numbers-only box labelled "(Days ...)" dropped "Immediate" to "": the field stayed empty.
  it("is a bare number of days, also 0 for an immediate start", () => {
    expect(
      formatBankValue("days", "0", text("Notice Period (Days required to Join)"), null),
    ).toEqual({ value: "0", alternatives: [] });
    expect(
      formatBankValue("days", "30", text("Notice Period (Days required to Join)"), null),
    ).toEqual({ value: "30", alternatives: [] });
    expect(formatBankValue("days", "0", text("Notice period (days)"), null)).toEqual({
      value: "0",
      alternatives: [],
    });
    expect(formatBankValue("days", "45", text("Notice period ( days )"), null)).toEqual({
      value: "45",
      alternatives: [],
    });
  });

  it("leaves questions that don't ask in days as they were", () => {
    expect(formatBankValue("days", "0", text("Notice period?"), null)).toEqual({
      value: "Immediate",
      alternatives: [],
    });
    expect(formatBankValue("days", "30", text("Notice period (weeks or days?)"), null)).toEqual({
      value: "30 days",
      alternatives: [],
    });
  });
});
