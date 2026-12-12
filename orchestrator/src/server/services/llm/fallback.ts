import { logger } from "@infra/logger";
import { resolveLlmFallbackRuntimeSettings } from "@server/services/modelSelection";
import { decideApiFallback } from "./api-fallback-policy";
import { LlmService } from "./service";
import { isSubscriptionProvider } from "./subscription-auth/status";
import {
  callJsonWithSubscriptionRecovery,
  type PrimaryService,
} from "./subscription-fallback";
import type { LlmRequestOptions, LlmResponse } from "./types";

const RATE_LIMIT_STATUS = 429;

/**
 * Calls the primary LLM service. If it fails with a 429 (quota/rate-limit
 * exhausted) and a fallback provider is configured, retries once through the
 * fallback provider instead. Any other failure (bad request, capability
 * error, misconfigured credentials) is returned as-is — fallback only exists
 * for "primary is out of quota right now", not to mask real errors.
 */
export async function callJsonWithFallback<T>(
  primary: PrimaryService,
  options: LlmRequestOptions<T>,
): Promise<LlmResponse<T>> {
  // Fork: subscription CLIs first back off / switch to the user's other
  // subscription; only what that cannot recover reaches the logic below.
  const primaryResult = await callJsonWithSubscriptionRecovery<T>(
    primary,
    options,
  );
  if (primaryResult.success) return primaryResult;
  // Fork: after a subscription, any failure goes on to the API; an API primary
  // keeps the quota-only rule above.
  const limited = primaryResult.status === RATE_LIMIT_STATUS;
  if (
    !limited &&
    (options.signal?.aborted ||
      !isSubscriptionProvider(primary.getProvider?.()))
  ) {
    return primaryResult;
  }

  const fallbackRuntime = await resolveLlmFallbackRuntimeSettings();
  if (!fallbackRuntime) return primaryResult;
  // Fork: never fall back onto server credentials after a subscription call.
  const policy = await decideApiFallback(
    primary.getProvider?.(),
    fallbackRuntime.apiKey,
  );
  if (!policy.allowed) {
    logger.info("Skipping API fallback: no tenant-owned fallback key", {
      jobId: options.jobId ?? "unknown",
    });
    return primaryResult;
  }

  logger.warn(
    "Primary LLM provider rate-limited — retrying via fallback provider",
    {
      jobId: options.jobId ?? "unknown",
      fallbackProvider: fallbackRuntime.provider,
    },
  );

  const fallbackService = new LlmService({
    provider: fallbackRuntime.provider,
    baseUrl: fallbackRuntime.baseUrl,
    apiKey: fallbackRuntime.apiKey,
    ...(policy.allowEnvironmentCredentials
      ? {}
      : { allowEnvironmentCredentials: false }),
  });

  const fallbackResult = await fallbackService.callJson<T>({
    ...options,
    model: fallbackRuntime.model,
  });

  if (fallbackResult.success) {
    logger.info("Fallback LLM provider succeeded after primary rate limit", {
      jobId: options.jobId ?? "unknown",
      fallbackProvider: fallbackRuntime.provider,
    });
  } else {
    logger.warn("Fallback LLM provider also failed", {
      jobId: options.jobId ?? "unknown",
      fallbackProvider: fallbackRuntime.provider,
      error: fallbackResult.error,
    });
  }

  // Fork: one job's failure stays that: the last resort's own error (a rejected
  // key) would read as "AI isn't set up" and pause the whole run.
  return fallbackResult.success || limited ? fallbackResult : primaryResult;
}
