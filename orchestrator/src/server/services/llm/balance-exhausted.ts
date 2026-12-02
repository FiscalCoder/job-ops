import { getTenantId } from "@infra/request-context";
import type { LlmResponse } from "./types";

/**
 * Fork: an API provider that is out of credit (HTTP 402, "insufficient balance") fails
 * every call the same way. Scoring reads this to stop cleanly and schedule a catch-up,
 * instead of failing three jobs and pausing the run with "check your LLM configuration".
 */
const RETRY_AFTER_MS = 60 * 60 * 1000;
const BALANCE_MESSAGE =
  /insufficient[ _](balance|quota|credits?|funds)|credit balance is too low|payment required|LLM API error: 402\b/i;

const exhaustedUntil = new Map<string, number>();

const tenantKey = () => getTenantId()?.trim() || "default";

export function isBalanceExhausted(status: number | undefined, error = "") {
  return status === 402 || BALANCE_MESSAGE.test(error);
}

/** Records an out-of-credit failure, or clears it once a call succeeds. */
export function noteLlmBalance<T>(
  result: LlmResponse<T>,
  now = Date.now(),
): void {
  if (result.success) {
    exhaustedUntil.delete(tenantKey());
  } else if (isBalanceExhausted(result.status, result.error)) {
    exhaustedUntil.set(tenantKey(), now + RETRY_AFTER_MS);
  }
}

/** When this tenant's provider is out of credit, the time to retry; otherwise null. */
export function getBalanceExhaustedUntil(now = Date.now()): number | null {
  const until = exhaustedUntil.get(tenantKey());
  if (until === undefined) return null;
  if (until > now) return until;
  exhaustedUntil.delete(tenantKey());
  return null;
}
