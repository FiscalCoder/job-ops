import { logger } from "@infra/logger";
import {
  accountScope,
  type SubscriptionAccount,
  windowOverCap,
} from "./subscription-auth/accounts";
import type { ClaudeUsage } from "./subscription-auth/claude-pace";
import { type CliAuthScope, runOnAccount } from "./subscription-auth/scope";
import type { SubscriptionProvider } from "./subscription-auth/status";
import {
  DEFAULT_USAGE_EXHAUSTED_MS,
  parseUsageResetAt,
} from "./subscription-auth/usage-backoff";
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
  /** The short wait before one more try, when a limit names no reset. */
  waitForBackoff: (key: string) => Promise<void>;
  now: () => number;
};

const RATE_LIMIT_STATUS = 429;
/** Failures that aren't limits: a request that fails this often won't work on any account. */
export const MAX_FAILED_CALLS = 3;

export function accountUsageKey(
  scope: CliAuthScope,
  provider: SubscriptionProvider,
): string {
  return `${scope.scopeKey}:${provider}`;
}

/** An account whose usage can't be read is asked again after this long. */
export const UNREADABLE_USAGE_PAUSE_MS = 5 * 60_000;

/** When this account's Claude is at a cap: its reset, else null. */
async function claudeCapReset(
  scope: CliAuthScope,
  account: SubscriptionAccount,
  deps: AccountChainDeps,
): Promise<{ reset: number | null; known: boolean }> {
  // At full caps the plan's own limit says when it's used up: no reading needed.
  if (account.fiveHourCap >= 100 && account.weeklyCap >= 100)
    return { reset: null, known: true };
  try {
    const over = windowOverCap(await deps.readClaudeUsage(scope), account);
    return { reset: over?.resetsAt ?? null, known: true };
  } catch {
    // Unknown usage could already be past the cap the owner set: not spent past.
    return { reset: deps.now() + UNREADABLE_USAGE_PAUSE_MS, known: false };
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

type ChainArgs<T> = {
  base: CliAuthScope;
  accounts: readonly SubscriptionAccount[];
  options: LlmRequestOptions<T>;
  call: (account: SubscriptionAccount) => Promise<LlmResponse<T>>;
  deps: AccountChainDeps;
};

/** Why an account can't take this call now: its pause end, "skip", or null when it can. */
async function unavailable<T>(
  account: SubscriptionAccount,
  scope: CliAuthScope,
  key: string,
  { options, deps }: ChainArgs<T>,
): Promise<number | "skip" | null> {
  if (options.skipProviders?.includes(account.provider)) return "skip";
  // The ChatGPT client only sends text.
  if (account.provider === "codex" && hasImageInput(options.messages)) {
    return "skip";
  }
  const paused = deps.getExhaustedUntil(key);
  if (paused !== null) return paused;
  if (!(await deps.isConnected(scope, account.provider))) return "skip";
  if (account.provider !== "claude_cli") return null;
  const { reset, known } = await claudeCapReset(scope, account, deps);
  // A failed reading isn't remembered as a pause: the next call reads again.
  if (reset !== null && known) deps.markExhausted(key, reset);
  return reset;
}

/**
 * One account's answer. A limit that names no reset is retried once after a
 * short wait when nobody is waiting (as before account lists); still limited,
 * the account rests five hours. With a person waiting it's left for the next.
 */
async function callAccount<T>(
  account: SubscriptionAccount,
  scope: CliAuthScope,
  key: string,
  { base, options, call, deps }: ChainArgs<T>,
): Promise<{ result: LlmResponse<T>; pausedUntil: number | null }> {
  const run = () =>
    runOnAccount(
      {
        scope: scope === base ? undefined : scope,
        caps: {
          fiveHourCap: account.fiveHourCap,
          weeklyCap: account.weeklyCap,
        },
      },
      () => call(account),
    );
  let result = await run();
  if (result.success || result.status !== RATE_LIMIT_STATUS) {
    return { result, pausedUntil: null };
  }
  let reset = parseUsageResetAt(result.error, deps.now());
  if (reset === null && options.interactive)
    return { result, pausedUntil: null };
  if (reset === null) {
    await deps.waitForBackoff(key);
    result = await run();
    if (result.success || result.status !== RATE_LIMIT_STATUS) {
      return { result, pausedUntil: null };
    }
    const now = deps.now();
    reset =
      parseUsageResetAt(result.error, now) ?? now + DEFAULT_USAGE_EXHAUSTED_MS;
  }
  deps.markExhausted(key, reset);
  return { result, pausedUntil: reset };
}

export async function callThroughAccounts<T>(
  args: ChainArgs<T>,
): Promise<LlmResponse<T>> {
  const { base, accounts, options } = args;
  let latest: LlmError | null = null;
  let soonest: number | null = null;
  let failed = 0;

  for (const account of accounts) {
    if (options.signal?.aborted) {
      return { success: false, error: "The call was cancelled." };
    }
    const scope = accountScope(base, account.id);
    const key = accountUsageKey(scope, account.provider);
    const blocked = await unavailable(account, scope, key, args);
    if (blocked === "skip") continue;
    if (blocked !== null) {
      soonest = earlier(soonest, blocked);
      continue;
    }

    const { result, pausedUntil } = await callAccount(
      account,
      scope,
      key,
      args,
    );
    if (result.success) return result;
    latest = result;
    if (pausedUntil !== null) soonest = earlier(soonest, pausedUntil);
    logger.warn("Subscription account failed — trying the next one", {
      jobId: options.jobId ?? "unknown",
      account: account.label,
      status: result.status ?? null,
    });
    if (result.status !== RATE_LIMIT_STATUS && ++failed >= MAX_FAILED_CALLS)
      break;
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
        "No subscription account can take this call. Connect one in Settings → AI → Models.",
    }
  );
}
