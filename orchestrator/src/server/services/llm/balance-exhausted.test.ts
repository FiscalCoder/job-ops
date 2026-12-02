import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@infra/request-context", () => ({
  getTenantId: vi.fn(() => "tenant-a"),
}));

import { getTenantId } from "@infra/request-context";
import {
  getBalanceExhaustedUntil,
  isBalanceExhausted,
  noteLlmBalance,
} from "./balance-exhausted";

const NOW = 1_000_000;
const HOUR = 60 * 60 * 1000;

describe("balance-exhausted", () => {
  afterEach(() => {
    noteLlmBalance({ success: true, data: null });
    vi.mocked(getTenantId).mockReturnValue("tenant-a");
  });

  it("recognises 402s and out-of-credit messages, not other failures", () => {
    expect(isBalanceExhausted(402)).toBe(true);
    expect(isBalanceExhausted(400, "Insufficient Balance")).toBe(true);
    expect(isBalanceExhausted(undefined, "insufficient_quota")).toBe(true);
    expect(isBalanceExhausted(undefined, "LLM API error: 402")).toBe(true);
    expect(isBalanceExhausted(400, "Your credit balance is too low")).toBe(
      true,
    );
    expect(isBalanceExhausted(429, "rate limited")).toBe(false);
    expect(isBalanceExhausted(500, "LLM API error: 500 job 402 failed")).toBe(
      false,
    );
    expect(isBalanceExhausted(401, "LLM API error: 401")).toBe(false);
  });

  it("stops for an hour after an out-of-credit failure, and clears on success", () => {
    noteLlmBalance({ success: false, error: "x", status: 402 }, NOW);
    expect(getBalanceExhaustedUntil(NOW + 1)).toBe(NOW + HOUR);
    noteLlmBalance({ success: true, data: {} });
    expect(getBalanceExhaustedUntil(NOW + 1)).toBeNull();
  });

  it("ignores other failures and expires on its own", () => {
    noteLlmBalance({ success: false, error: "timeout", status: 504 }, NOW);
    expect(getBalanceExhaustedUntil(NOW)).toBeNull();
    noteLlmBalance({ success: false, error: "Insufficient Balance" }, NOW);
    expect(getBalanceExhaustedUntil(NOW + HOUR)).toBeNull();
  });

  it("keeps tenants apart", () => {
    noteLlmBalance({ success: false, error: "x", status: 402 }, NOW);
    vi.mocked(getTenantId).mockReturnValue("tenant-b");
    expect(getBalanceExhaustedUntil(NOW)).toBeNull();
  });
});
