import { describe, expect, it, vi } from "vitest";
import { WorkdayDriver } from "../src/fill/workday-driver";

describe("Workday step read", () => {
  it("gives up on a page that never answers while it navigates", async () => {
    vi.useFakeTimers();
    try {
      const driver = Object.create(WorkdayDriver.prototype) as WorkdayDriver;
      (driver as unknown as { frame: unknown }).frame = {
        evaluate: () => new Promise(() => {}),
      };
      const read = driver.step();
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(read).resolves.toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
