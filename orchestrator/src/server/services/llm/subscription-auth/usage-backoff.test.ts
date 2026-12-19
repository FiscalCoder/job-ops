import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetUsageBackoffForTests,
  __usageBackoffSizeForTests,
  getUsageBackoffMs,
  waitForUsageBackoff,
} from "./usage-backoff";

describe("usage limit backoff", () => {
  afterEach(() => {
    __resetUsageBackoffForTests();
    vi.unstubAllEnvs();
  });

  it("defaults to 60 seconds and reads the env override", () => {
    expect(getUsageBackoffMs()).toBe(60_000);
    vi.stubEnv("JOBOPS_CLI_USAGE_LIMIT_BACKOFF_MS", "1500");
    expect(getUsageBackoffMs()).toBe(1500);
    vi.stubEnv("JOBOPS_CLI_USAGE_LIMIT_BACKOFF_MS", "nope");
    expect(getUsageBackoffMs()).toBe(60_000);
  });

  it("shares one backoff window between concurrent calls for the same key", async () => {
    let now = 1_000;
    const sleep = vi.fn(async (ms: number) => {
      now += ms;
    });
    const deps = { now: () => now, sleep, backoffMs: 60_000 };

    const first = waitForUsageBackoff("user-a:claude_cli", deps);
    const second = waitForUsageBackoff("user-a:claude_cli", deps);
    await Promise.all([first, second]);

    expect(sleep).toHaveBeenNthCalledWith(1, 60_000);
    // The second caller only waits for whatever is left of the same window.
    expect(sleep.mock.calls[1]?.[0]).toBeLessThanOrEqual(60_000);
  });

  it("keeps keys independent", async () => {
    const sleep = vi.fn(async () => undefined);
    const deps = { now: () => 0, sleep, backoffMs: 10 };
    await waitForUsageBackoff("user-a:claude_cli", deps);
    await waitForUsageBackoff("user-b:claude_cli", deps);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(2, 10);
  });

  it("starts a new window once the old one has passed", async () => {
    let now = 0;
    const sleep = vi.fn(async (ms: number) => {
      now += ms;
    });
    const deps = { now: () => now, sleep, backoffMs: 100 };
    await waitForUsageBackoff("k", deps);
    now += 1_000;
    await waitForUsageBackoff("k", deps);
    expect(sleep).toHaveBeenNthCalledWith(2, 100);
  });

  it("prunes windows that have already passed", async () => {
    let now = 0;
    const sleep = vi.fn(async () => undefined);
    const deps = { now: () => now, sleep, backoffMs: 100 };
    await waitForUsageBackoff("old-a", deps);
    await waitForUsageBackoff("old-b", deps);
    now = 10_000;
    await waitForUsageBackoff("fresh", deps);
    expect(__usageBackoffSizeForTests()).toBe(1);
  });
});

describe("clearUsageExhausted", () => {
  it("lifts one user's pauses, their extra accounts' too, and nobody else's", async () => {
    const { clearUsageExhausted, getUsageExhaustedUntil, markUsageExhausted } =
      await import("./usage-backoff");
    const later = Date.now() + 3_600_000;
    for (const key of [
      "me:claude_cli",
      "me.acc-aaaaaaaa:codex",
      "meow:claude_cli",
    ]) {
      markUsageExhausted(key, later);
    }
    clearUsageExhausted("me");
    expect(getUsageExhaustedUntil("me:claude_cli")).toBeNull();
    expect(getUsageExhaustedUntil("me.acc-aaaaaaaa:codex")).toBeNull();
    expect(getUsageExhaustedUntil("meow:claude_cli")).toBe(later);
    clearUsageExhausted("meow");
  });
});

describe("readClaudeUsage", () => {
  it("shares one reading between callers that ask at once", async () => {
    const { readClaudeUsage } = await import("./claude-usage");
    const line = JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: {
        unifiedWindows: {
          five_hour: { utilization: 0.2, resetsAt: 2_000_000_000 },
          seven_day: { utilization: 0.4, resetsAt: 2_000_000_000 },
        },
      },
    });
    const probe = vi.fn(async () => line);
    const scope = { scopeKey: `shared-${Date.now()}` } as Parameters<
      typeof readClaudeUsage
    >[0];
    const [a, b] = await Promise.all([
      readClaudeUsage(scope, probe),
      readClaudeUsage(scope, probe),
    ]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a.weekly.usedPercent).toBe(40);
  });
});
