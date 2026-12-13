import { describe, expect, it, vi } from "vitest";
import { decideClaudePace } from "./claude-pace";
import { parseClaudeUsage, readClaudeUsage } from "./claude-usage";
import type { CliAuthScope } from "./scope";

const NOW = Date.UTC(2026, 11, 14);
const HOUR = 3_600_000;
const pace = (hoursLeft: number, weekly: number, fiveHour: number) =>
  decideClaudePace(
    {
      fiveHour: { usedPercent: fiveHour, resetsAt: NOW + HOUR },
      weekly: { usedPercent: weekly, resetsAt: NOW + hoursLeft * HOUR },
    },
    NOW,
  );

describe("decideClaudePace", () => {
  it("holds while the week is on pace and works when it has fallen behind", () => {
    expect(pace(84, 50, 0)).toMatchObject({ go: false, weeklyTarget: 50 });
    expect(pace(84, 40, 0).go).toBe(true);
  });

  it("keeps half of the 5-hour window free in a normal week", () => {
    expect(pace(100, 30, 49).go).toBe(true);
    expect(pace(100, 30, 50)).toMatchObject({ go: false, fiveHourCap: 50 });
  });

  it("takes more of each window early when the rest of the week couldn't be used otherwise", () => {
    expect(pace(30, 40, 60)).toMatchObject({ go: true, fiveHourCap: 75 });
  });

  it("uses more and more through the last day, and nearly all in the last three hours", () => {
    const caps = [24, 18, 12, 6, 3].map((h) => pace(h, 90, 0).fiveHourCap);
    expect(caps).toEqual([...caps].sort((a, b) => a - b));
    expect(caps[0]).toBe(50);
    expect(caps.at(-1)).toBe(95);
    expect(pace(2, 97, 94).go).toBe(true);
    expect(pace(2, 98, 0).go).toBe(false);
  });
});

const EVENT = JSON.stringify({
  type: "rate_limit_event",
  rate_limit_info: {
    unifiedWindows: {
      five_hour: { utilization: 0.31, resetsAt: 1797127800 },
      seven_day: { utilization: 0.55, resetsAt: 1797274800 },
    },
  },
});

describe("readClaudeUsage", () => {
  const scope = { scopeKey: "a" } as CliAuthScope;

  it("reads both windows from the CLI's own event", () => {
    expect(parseClaudeUsage(`{"type":"system"}\nnoise\n${EVENT}`)).toEqual({
      fiveHour: { usedPercent: 31, resetsAt: 1797127800_000 },
      weekly: { usedPercent: 55, resetsAt: 1797274800_000 },
    });
  });

  it("asks once per few minutes, and fails when the usage isn't stated", async () => {
    const probe = vi.fn().mockResolvedValue(EVENT);
    await readClaudeUsage(scope, probe, () => NOW);
    await readClaudeUsage(scope, probe, () => NOW + 60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await readClaudeUsage(scope, probe, () => NOW + 600_000);
    expect(probe).toHaveBeenCalledTimes(2);
    await expect(
      readClaudeUsage({ ...scope, scopeKey: "b" }, async () => "{}"),
    ).rejects.toThrow("usage");
  });
});
