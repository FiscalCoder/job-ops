import * as settingsRepo from "@server/repositories/settings";
import { settingsRegistry } from "@shared/settings-registry";
import { currentAccountCaps } from "../subscription-auth/scope";
import { CodexCliError } from "./errors";

/**
 * Fork: a ChatGPT login can be shared with someone else, so `chatgptUsageCap`
 * stops our calls once the account's own live usage (theirs and ours) reaches
 * that percentage of any of its windows (5-hour, weekly or 30-day).
 */
const RATE_LIMITS_METHOD = "account/rateLimits/read";
const RATE_LIMITS_TIMEOUT_MS = 10_000;
/** Ask again after this long even when the reset is weeks away. */
const MAX_PAUSE_MS = 5 * 3_600_000;

type UsageWindow = {
  usedPercent: number;
  resetsAt?: number | null;
  windowDurationMins?: number | null;
};
/** Windows up to this long count against an account's 5-hour cap. */
const SHORT_WINDOW_MINS = 300;
type Snapshot = { primary?: unknown; secondary?: unknown } | null | undefined;

type RateLimitSession = {
  request: (
    method: string,
    params: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<unknown>;
};

function isUsageWindow(value: unknown): value is UsageWindow {
  return (
    typeof value === "object" &&
    value !== null &&
    Number.isFinite((value as { usedPercent?: unknown }).usedPercent)
  );
}

function usageWindows(raw: unknown): UsageWindow[] {
  const reply = (raw ?? {}) as {
    rateLimits?: Snapshot;
    rateLimitsByLimitId?: Record<string, Snapshot> | null;
  };
  return [reply.rateLimits, ...Object.values(reply.rateLimitsByLimitId ?? {})]
    .flatMap((snapshot) => [snapshot?.primary, snapshot?.secondary])
    .filter(isUsageWindow);
}

function pauseText(window: UsageWindow, now: number): string {
  const untilReset = window.resetsAt ? window.resetsAt * 1000 - now : 0;
  const pauseMs =
    untilReset > 0 ? Math.min(untilReset, MAX_PAUSE_MS) : MAX_PAUSE_MS;
  const minutes = Math.ceil(pauseMs / 60_000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

async function readUsageCap(): Promise<number> {
  const { parse, default: fallback } = settingsRegistry.chatgptUsageCap;
  const raw = await settingsRepo.getSetting("chatgptUsageCap");
  return parse(raw ?? undefined) ?? fallback();
}

/**
 * Throws when this user's ChatGPT has used its share, or when a cap is set and
 * the usage can't be read: an unknown percentage must not be spent past.
 */
export async function assertWithinUsageCap(
  session: RateLimitSession,
  signal?: AbortSignal,
  now: number = Date.now(),
): Promise<void> {
  // With an accounts list, each window has the account's own cap.
  const account = currentAccountCaps();
  const shared = account ? null : await readUsageCap();
  const capOf = (window: UsageWindow): number => {
    if (shared !== null) return shared;
    const minutes = window.windowDurationMins ?? Number.POSITIVE_INFINITY;
    return minutes <= SHORT_WINDOW_MINS
      ? (account?.fiveHourCap ?? 100)
      : (account?.weeklyCap ?? 100);
  };
  const lowest = account
    ? Math.min(account.fiveHourCap, account.weeklyCap)
    : (shared ?? 100);
  if (lowest >= 100) return;

  const windows = usageWindows(
    await session.request(RATE_LIMITS_METHOD, undefined, {
      signal,
      timeoutMs: RATE_LIMITS_TIMEOUT_MS,
    }),
  );
  if (windows.length === 0) {
    throw new CodexCliError("ChatGPT didn't report its usage; not using it.");
  }
  // The window nearest its cap decides.
  const fullest = windows.reduce((a, b) =>
    b.usedPercent - capOf(b) > a.usedPercent - capOf(a) ? b : a,
  );
  const cap = capOf(fullest);
  if (fullest.usedPercent < cap) return;
  // "try again in" is what the usage backoff reads the pause from.
  throw new CodexCliError(
    `ChatGPT is ${fullest.usedPercent}% used and your limit for it is ${cap}%; try again in ${pauseText(fullest, now)}`,
    429,
  );
}
