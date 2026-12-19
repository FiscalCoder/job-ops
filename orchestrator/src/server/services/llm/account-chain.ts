import { logger } from "@infra/logger";
import {
  accountScope,
  type SubscriptionAccount,
  windowOverCap,
} from "./subscription-auth/accounts";
import type { ClaudeUsage } from "./subscription-auth/claude-pace";
import { type CliAuthScope, runOnAccount } from "./subscription-auth/scope";
import type { SubscriptionProvider } from "./subscription-auth/status";
import { parseUsageResetAt } from "./subscription-auth/usage-backoff";
import {
  hasImageInput,
  type LlmError,
  type LlmRequestOptions,
  type LlmResponse,
} from "./types";

/**
 * Fork: one call through the user's subscription accounts in their order.
 * An account is skipped while signed out, out of usage, or at one of its caps;
 * a failed call moves on to the next. Every account is the same user's.
 */
export type AccountChainDeps = {
  isConnected: (
    scope: CliAuthScope,
    provider: SubscriptionProvider,
  ) => Promise<boolean>;
  readClaudeUsage: (scope: CliAuthScope) => Promise<ClaudeUsage>;
  getExhaustedUntil: (key: string) => number | null;
  markExhausted: (key: string, untilMs: number) => void;
  now: () => number;
};

const RATE_LIMIT_STATUS = 429;
/** A limit that names no reset is often brief: look again soon, not in 5 hours. */
const UNSTATED_RESET_MS = 15 * 60_000;

export function accountUsageKey(
  scope: CliAuthScope,
  provider: SubscriptionProvider,
): string {
  return `${scope.scopeKey}:${provider}`;
}

/** When this account's Claude is at a cap: its reset, else null. */
async function claudeCapReset(
  scope: CliAuthScope,
  account: SubscriptionAccount,
  deps: AccountChainDeps,
): Promise<number | null> {
  // At full caps the plan's own limit says when it's used up: no reading needed.
  if (account.fiveHourCap >= 100 && account.weeklyCap >= 100) return null;
  try {
    return (
      windowOverCap(await deps.readClaudeUsage(scope), account)?.resetsAt ??
      null
    );
  } catch {
    // Unknown usage: try the call; the plan's own limit still applies.
    return null;
  }
}

const earlier = (a: number | null, b: number): number =>
  a === null ? b : Math.min(a, b);

function noRoom(untilMs: number): LlmError {
  return {
    success: false,
    status: RATE_LIMIT_STATUS,
    error: `Every subscription account is at its limit — paused until ${new Date(untilMs).toISOString()}`,
  };
}

export async function callThroughAccounts<T>(args: {
  base: CliAuthScope;
  accounts: readonly SubscriptionAccount[];
  options: LlmRequestOptions<T>;
  call: (account: SubscriptionAccount) => Promise<LlmResponse<T>>;
  deps: AccountChainDeps;
}): Promise<LlmResponse<T>> {
  const { base, accounts, options, call, deps } = args;
  let latest: LlmError | null = null;
  let soonest: number | null = null;

  for (const account of accounts) {
    if (options.signal?.aborted) break;
    // The ChatGPT client only sends text.
    if (account.provider === "codex" && hasImageInput(options.messages)) {
      continue;
    }
    const scope = accountScope(base, account.id);
    const key = accountUsageKey(scope, account.provider);
    const paused = deps.getExhaustedUntil(key);
    if (paused !== null) {
      soonest = earlier(soonest, paused);
      continue;
    }
    if (!(await deps.isConnected(scope, account.provider))) continue;
    if (account.provider === "claude_cli") {
      const reset = await claudeCapReset(scope, account, deps);
      if (reset !== null) {
        deps.markExhausted(key, reset);
        soonest = earlier(soonest, reset);
        continue;
      }
    }

    const result = await runOnAccount(
      {
        scope: scope === base ? undefined : scope,
        caps: {
          fiveHourCap: account.fiveHourCap,
          weeklyCap: account.weeklyCap,
        },
      },
      () => call(account),
    );
    if (result.success) return result;
    latest = result;
    if (result.status === RATE_LIMIT_STATUS) {
      const now = deps.now();
      const reset =
        parseUsageResetAt(result.error, now) ?? now + UNSTATED_RESET_MS;
      deps.markExhausted(key, reset);
      soonest = earlier(soonest, reset);
    }
    logger.warn("Subscription account failed — trying the next one", {
      jobId: options.jobId ?? "unknown",
      account: account.label,
      status: result.status ?? null,
    });
  }

  if (
    soonest !== null &&
    (latest === null || latest.status === RATE_LIMIT_STATUS)
  ) {
    return noRoom(soonest);
  }
  return (
    latest ?? {
      success: false,
      error:
        "No subscription account is signed in. Connect one in Settings → AI → Models.",
    }
  );
}
