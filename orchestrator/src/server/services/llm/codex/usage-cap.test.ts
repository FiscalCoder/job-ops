import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseUsageResetAt } from "../subscription-auth/usage-backoff";

const getSetting = vi.hoisted(() => vi.fn());
vi.mock("@server/repositories/settings", () => ({ getSetting }));

import { runOnAccount } from "../subscription-auth/scope";
import { assertWithinUsageCap } from "./usage-cap";

const NOW = Date.UTC(2026, 11, 13);
const HOUR = 3_600_000;
const at = (usedPercent: number, resetsInHours = 720) => ({
  usedPercent,
  windowDurationMins: 43_200,
  resetsAt: (NOW + resetsInHours * HOUR) / 1000,
});
const session = (reply: unknown) => ({
  request: vi.fn().mockResolvedValue(reply),
});
const check = (reply: unknown) =>
  assertWithinUsageCap(session(reply), undefined, NOW);

describe("assertWithinUsageCap", () => {
  beforeEach(() => getSetting.mockResolvedValue("50"));

  it("allows ChatGPT below the cap and refuses it at the cap", async () => {
    await expect(
      check({ rateLimits: { primary: at(49), secondary: null } }),
    ).resolves.toBeUndefined();
    await expect(
      check({ rateLimits: { primary: at(50), secondary: null } }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it.each([
    [{ rateLimits: { primary: at(5), secondary: at(51) } }],
    [
      {
        rateLimits: { primary: at(5) },
        rateLimitsByLimitId: {
          codex: { primary: at(5) },
          x: { primary: at(90) },
        },
      },
    ],
  ])("refuses when any one window is past the cap %#", async (reply) => {
    await expect(check(reply)).rejects.toMatchObject({ status: 429 });
  });

  it("pauses until the reset, but never for more than five hours", async () => {
    const pausedUntil = async (resetsInHours: number) => {
      const error = await check({
        rateLimits: { primary: at(60, resetsInHours) },
      }).catch((e: Error) => e);
      return parseUsageResetAt((error as Error).message, NOW);
    };
    expect(await pausedUntil(2)).toBe(NOW + 2 * HOUR);
    expect(await pausedUntil(720)).toBe(NOW + 5 * HOUR);
  });

  it("refuses when the usage can't be read", async () => {
    await expect(check({ rateLimits: null })).rejects.toThrow("usage");
    await expect(
      assertWithinUsageCap({
        request: vi.fn().mockRejectedValue(new Error("timeout")),
      }),
    ).rejects.toThrow("timeout");
  });

  it("with an accounts list, uses the account's 5-hour and weekly caps, not the setting", async () => {
    const short = {
      usedPercent: 60,
      windowDurationMins: 300,
      resetsAt: (NOW + HOUR) / 1000,
    };
    const long = {
      usedPercent: 60,
      windowDurationMins: 10_080,
      resetsAt: (NOW + 48 * HOUR) / 1000,
    };
    const reply = { rateLimits: { primary: short, secondary: long } };
    getSetting.mockClear();
    const onAccount = (fiveHourCap: number, weeklyCap: number) =>
      runOnAccount({ caps: { fiveHourCap, weeklyCap } }, () => check(reply));
    await expect(onAccount(70, 70)).resolves.toBeUndefined();
    await expect(onAccount(60, 90)).rejects.toThrow("try again in 1h 0m");
    await expect(onAccount(90, 60)).rejects.toThrow("try again in 5h 0m");
    expect(getSetting).not.toHaveBeenCalled();
  });

  it("doesn't ask for an account at full caps", async () => {
    const s = session({});
    await runOnAccount({ caps: { fiveHourCap: 100, weeklyCap: 100 } }, () =>
      assertWithinUsageCap(s),
    );
    expect(s.request).not.toHaveBeenCalled();
  });

  it("doesn't ask without a cap", async () => {
    getSetting.mockResolvedValue(null);
    const s = session({});
    await assertWithinUsageCap(s);
    expect(s.request).not.toHaveBeenCalled();
  });
});
