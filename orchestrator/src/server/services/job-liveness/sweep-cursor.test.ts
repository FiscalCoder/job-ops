import { describe, expect, it, vi } from "vitest";
import { fromCursor } from "./sweep-cursor";

vi.mock("@server/services/automation/automation-settings", () => ({
  readPrivateSetting: vi.fn(),
  writePrivateSetting: vi.fn(),
}));

const jobs = ["c", "a", "b"].map((id, i) => ({
  id,
  discoveredAt: `2026-11-0${[3, 1, 2][i]}T00:00:00Z`,
}));
const order = (cursor: string | null) =>
  fromCursor(jobs, cursor).map((job) => job.id);

describe("fromCursor", () => {
  it("starts with the oldest, goes on after the cursor, and wraps round", () => {
    expect(order(null)).toEqual(["a", "b", "c"]);
    expect(order("2026-11-01T00:00:00Z|a")).toEqual(["b", "c", "a"]);
    expect(order("2026-11-03T00:00:00Z|c")).toEqual(["a", "b", "c"]);
    // The job it stopped at is gone since.
    expect(order("2026-11-01T12:00:00Z|gone")).toEqual(["b", "c", "a"]);
  });

  it("reaches every job in successive checks of two", () => {
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let check = 0; check < 2; check++) {
      const batch = fromCursor(jobs, cursor).slice(0, 2);
      for (const job of batch) seen.add(job.id);
      const last = batch.at(-1);
      cursor = last ? `${last.discoveredAt}|${last.id}` : null;
    }
    expect([...seen].sort()).toEqual(["a", "b", "c"]);
  });
});
