import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { ClaudeDailyLimitError, dailyTokenCap } from "../src/claude/daily-cap.js";
import { scaledDailyLimit } from "../src/claude/daily-limit.js";
import { runAsUser } from "../src/store/owner.js";

const asOwner = <T>(work: () => Promise<T>) => runAsUser({ id: "u1", token: "t" }, work);

describe("scaledDailyLimit", () => {
  it("grows with the owner's Claude plans and doubles while their week is behind its pace", async () => {
    const room = vi.fn();
    let clock = 0;
    const limit = scaledDailyLimit(3_000_000, room, () => clock);
    room.mockResolvedValueOnce({ weight: 1, pace: { go: false } });
    expect(await asOwner(limit)).toBe(3_000_000);
    expect(await asOwner(limit)).toBe(3_000_000);
    expect(room).toHaveBeenCalledTimes(1);

    clock = 11 * 60 * 1000;
    room.mockResolvedValueOnce({ weight: 1.9, pace: { go: true } });
    expect(await asOwner(limit)).toBe(11_400_000);
  });

  it("is the setting when Job Ops can't say, or a plan list adds up to less than one", async () => {
    const limit = scaledDailyLimit(3_000_000, vi.fn().mockRejectedValue(new Error("down")));
    expect(await asOwner(limit)).toBe(3_000_000);
    const small = scaledDailyLimit(3_000_000, vi.fn().mockResolvedValue({ weight: 0.5 }));
    expect(await asOwner(small)).toBe(3_000_000);
  });
});

describe("dailyTokenCap with a scaled limit", () => {
  it("reads the limit on each call", async () => {
    const reply = { id: "r" } as Anthropic.Message;
    const api = { create: vi.fn().mockResolvedValue(reply) };
    const limit = vi.fn().mockResolvedValueOnce(2000).mockResolvedValueOnce(1000);
    const capped = dailyTokenCap(api, () => 1500, limit);
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    await expect(capped.create(plain)).resolves.toBe(reply);
    await expect(capped.create(plain)).rejects.toBeInstanceOf(ClaudeDailyLimitError);
  });
});
