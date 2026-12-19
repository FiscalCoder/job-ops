import { logger } from "@infra/logger";
import * as settingsRepo from "@server/repositories/settings";
import {
  DEFAULT_CLAUDE_CLI_SCORING_MODEL,
  settingsRegistry,
} from "@shared/settings-registry";
import { type AccountChainDeps, callThroughAccounts } from "./account-chain";
import { LlmService } from "./service";
import {
  readAccounts,
  type SubscriptionAccount,
} from "./subscription-auth/accounts";
import { readClaudeUsage } from "./subscription-auth/claude-usage";
import { type CliAuthScope, getCliAuthScope } from "./subscription-auth/scope";
import {
  isSubscriptionConnected,
  isSubscriptionProvider,
  type SubscriptionProvider,
} from "./subscription-auth/status";
import {
  DEFAULT_USAGE_EXHAUSTED_MS,
  getUsageExhaustedUntil,
  markUsageExhausted,
  parseUsageResetAt,
  waitForUsageBackoff,
} from "./subscription-auth/usage-backoff";
import {
  hasImageInput,
  type LlmRequestOptions,
  type LlmResponse,
} from "./types";

/**
 * Fork: recovery for calls made through a user's subscription CLI.
 *  1. Usage limit (429): wait out a shared per-user backoff, retry once
 *     (skipped when the limit states its reset, or a person is waiting).
 *  2. Any failure that's left (limit, login, a model the plan dropped, a bad
 *     reply): if the user enabled `subscriptionFallback` and has the OTHER
 *     subscription connected, retry the call through it, once. Only the same
 *     user's scope is ever used.
 */
type JsonCaller = {
  callJson: <T>(options: LlmRequestOptions<T>) => Promise<LlmResponse<T>>;
};
export type PrimaryService = JsonCaller & { getProvider?: () => string };

export type SubscriptionRecoveryDeps = {
  resolveScope: () => CliAuthScope;
  isConnected: (
    scope: CliAuthScope,
    provider: SubscriptionProvider,
  ) => Promise<boolean>;
  isFallbackEnabled: () => Promise<boolean>;
  createService: (provider: SubscriptionProvider) => JsonCaller;
  waitForBackoff: (key: string) => Promise<void>;
  /** Reset time while this user + provider is out of usage, else null. */
  getExhaustedUntil: (key: string) => number | null;
  markExhausted: (key: string, untilMs: number) => void;
  now: () => number;
  /** The user's saved account order; without one, the two-step recovery below. */
  readAccounts?: (scope: CliAuthScope) => Promise<SubscriptionAccount[] | null>;
  readClaudeUsage?: AccountChainDeps["readClaudeUsage"];
};

const RATE_LIMIT_STATUS = 429;

async function readSubscriptionFallbackSetting(): Promise<boolean> {
  try {
    const raw = await settingsRepo.getSetting("subscriptionFallback");
    return (
      settingsRegistry.subscriptionFallback.parse(raw ?? undefined) ??
      settingsRegistry.subscriptionFallback.default()
    );
  } catch {
    return settingsRegistry.subscriptionFallback.default();
  }
}

const defaultDeps: SubscriptionRecoveryDeps = {
  resolveScope: getCliAuthScope,
  isConnected: (scope, provider) => isSubscriptionConnected(scope, provider),
  isFallbackEnabled: readSubscriptionFallbackSetting,
  createService: (provider) =>
    new LlmService({ provider, allowCliProviders: true }),
  waitForBackoff: (key) => waitForUsageBackoff(key),
  getExhaustedUntil: (key) => getUsageExhaustedUntil(key),
  markExhausted: markUsageExhausted,
  now: Date.now,
  readAccounts,
  readClaudeUsage: (scope) => readClaudeUsage(scope),
};

function exhaustedResponse<T>(untilMs: number): LlmResponse<T> {
  return {
    success: false,
    status: RATE_LIMIT_STATUS,
    error: `Subscription usage limit reached — paused until ${new Date(untilMs).toISOString()}`,
  };
}

function otherSubscription(
  provider: SubscriptionProvider,
): SubscriptionProvider {
  return provider === "claude_cli" ? "codex" : "claude_cli";
}

function fallbackModelFor(provider: SubscriptionProvider): string {
  return provider === "claude_cli"
    ? DEFAULT_CLAUDE_CLI_SCORING_MODEL
    : // The account's own default: which models a ChatGPT plan allows varies.
      "";
}

async function readAccountsSafely(
  scope: CliAuthScope,
  deps: SubscriptionRecoveryDeps,
): Promise<SubscriptionAccount[] | null> {
  try {
    return (await deps.readAccounts?.(scope)) ?? null;
  } catch (error) {
    logger.warn(
      "Subscription accounts list can't be read; using the defaults",
      {
        message: error instanceof Error ? error.message : String(error),
      },
    );
    return null;
  }
}

export async function callJsonWithSubscriptionRecovery<T>(
  primary: PrimaryService,
  options: LlmRequestOptions<T>,
  deps: SubscriptionRecoveryDeps = defaultDeps,
): Promise<LlmResponse<T>> {
  const provider = primary.getProvider?.();
  if (!isSubscriptionProvider(provider)) return primary.callJson<T>(options);

  let scope: CliAuthScope | null = null;
  try {
    scope = deps.resolveScope();
  } catch {
    scope = null;
  }
  const accounts =
    scope && deps.readAccounts ? await readAccountsSafely(scope, deps) : null;
  if (scope && accounts) {
    return await callThroughAccounts<T>({
      base: scope,
      accounts,
      options,
      call: (account) =>
        account.provider === provider
          ? primary.callJson<T>(options)
          : deps.createService(account.provider).callJson<T>({
              ...options,
              model: fallbackModelFor(account.provider),
            }),
      deps: {
        isConnected: deps.isConnected,
        readClaudeUsage:
          deps.readClaudeUsage ??
          (() => Promise.reject(new Error("no usage reader"))),
        getExhaustedUntil: deps.getExhaustedUntil,
        markExhausted: deps.markExhausted,
        waitForBackoff: deps.waitForBackoff,
        now: deps.now,
      },
    });
  }

  const usageKey = scope ? `${scope.scopeKey}:${provider}` : null;
  const pausedUntil = usageKey ? deps.getExhaustedUntil(usageKey) : null;

  // Out of usage until its reset: don't spend a call (and a backoff) on it.
  const first =
    pausedUntil !== null
      ? exhaustedResponse<T>(pausedUntil)
      : await primary.callJson<T>(options);
  if (first.success || !scope || !usageKey || options.signal?.aborted) {
    return first;
  }

  let latest: LlmResponse<T> = first;
  if (
    pausedUntil === null &&
    !first.success &&
    first.status === RATE_LIMIT_STATUS
  ) {
    let resetAt = parseUsageResetAt(first.error, deps.now());
    if (resetAt === null && !options.interactive) {
      logger.warn("Subscription usage limit hit — backing off before retry", {
        jobId: options.jobId ?? "unknown",
        provider,
      });
      await deps.waitForBackoff(usageKey);
      latest = await primary.callJson<T>(options);
      if (latest.success) return latest;
      if (latest.status === RATE_LIMIT_STATUS) {
        const now = deps.now();
        resetAt =
          parseUsageResetAt(latest.error, now) ??
          now + DEFAULT_USAGE_EXHAUSTED_MS;
      }
    }
    if (resetAt !== null) {
      deps.markExhausted(usageKey, resetAt);
      logger.warn("Subscription out of usage — skipping it until reset", {
        provider,
        resetAt: new Date(resetAt).toISOString(),
      });
    }
  }

  const fallbackProvider = otherSubscription(provider);
  // The Codex client only sends text.
  if (fallbackProvider === "codex" && hasImageInput(options.messages)) {
    return latest;
  }
  const [enabled, connected] = await Promise.all([
    deps.isFallbackEnabled(),
    deps.isConnected(scope, fallbackProvider),
  ]);
  if (!enabled || !connected) return latest;

  logger.warn(
    "Subscription call failed — retrying via the user's other subscription",
    {
      jobId: options.jobId ?? "unknown",
      fromProvider: provider,
      toProvider: fallbackProvider,
    },
  );
  const fallbackResult = await deps
    .createService(fallbackProvider)
    .callJson<T>({ ...options, model: fallbackModelFor(fallbackProvider) });
  if (fallbackResult.success) {
    logger.info("Subscription fallback succeeded", {
      jobId: options.jobId ?? "unknown",
      fromProvider: provider,
      toProvider: fallbackProvider,
    });
    return fallbackResult;
  }
  logger.warn("Subscription fallback also failed", {
    jobId: options.jobId ?? "unknown",
    fromProvider: provider,
    toProvider: fallbackProvider,
    error: fallbackResult.error,
  });
  return latest;
}
