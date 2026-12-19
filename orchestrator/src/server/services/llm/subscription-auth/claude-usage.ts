import { execFile } from "node:child_process";
import { logger } from "@infra/logger";
import { DEFAULT_CLAUDE_CLI_SCORING_MODEL } from "@shared/settings-registry";
import { z } from "zod";
import type { ClaudeUsage } from "./claude-pace";
import { resolveClaudeCliRuntimeForScope } from "./claude-runtime";
import type { CliAuthScope } from "./scope";

/**
 * Fork: live usage of the user's Claude plan. The CLI only states it on a real
 * call (`rate_limit_event`), so this makes the smallest one and keeps the
 * answer for a few minutes.
 */
const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 45_000;
const PROBE_ARGS = [
  "-p",
  "--model",
  DEFAULT_CLAUDE_CLI_SCORING_MODEL,
  "--effort",
  "low",
  "--output-format",
  "stream-json",
  "--verbose",
  "--tools",
  "",
  "--setting-sources",
  "project",
  "--strict-mcp-config",
  "--no-session-persistence",
  "--system-prompt",
  "Reply with: ok",
];

const usageWindow = z
  .object({ utilization: z.number(), resetsAt: z.number() })
  .transform((w) => ({
    usedPercent: Math.round(w.utilization * 100),
    resetsAt: w.resetsAt * 1000,
  }));
const rateLimitEvent = z.object({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.object({
    unifiedWindows: z.object({
      five_hour: usageWindow,
      seven_day: usageWindow,
    }),
  }),
});

const cache = new Map<string, { at: number; usage: ClaudeUsage }>();
/** One reading at a time per account: concurrent callers share it. */
const reading = new Map<string, Promise<ClaudeUsage>>();

export function parseClaudeUsage(stdout: string): ClaudeUsage | null {
  for (const line of stdout.split("\n")) {
    if (!line.includes("rate_limit_event")) continue;
    try {
      const event = rateLimitEvent.safeParse(JSON.parse(line));
      if (!event.success) continue;
      const windows = event.data.rate_limit_info.unifiedWindows;
      return { fiveHour: windows.five_hour, weekly: windows.seven_day };
    } catch {
      // Not a JSON line: keep looking.
    }
  }
  return null;
}

async function runProbe(scope: CliAuthScope): Promise<string> {
  const { env, cwd } = await resolveClaudeCliRuntimeForScope(scope);
  const bin = process.env.CLAUDE_CLI_BIN?.trim() || "claude";
  return await new Promise((resolve) => {
    // A used-up plan exits with an error but still states its windows.
    const child = execFile(
      bin,
      PROBE_ARGS,
      { env: { ...env }, cwd, timeout: TIMEOUT_MS, windowsHide: true },
      (_error, stdout) => resolve(stdout),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end("ok");
  });
}

export async function readClaudeUsage(
  scope: CliAuthScope,
  probe: (scope: CliAuthScope) => Promise<string> = runProbe,
  now: () => number = Date.now,
): Promise<ClaudeUsage> {
  const known = cache.get(scope.scopeKey);
  if (known && now() - known.at < CACHE_MS) return known.usage;
  const inFlight = reading.get(scope.scopeKey);
  if (inFlight) return await inFlight;
  const fresh = (async () => {
    const usage = parseClaudeUsage(await probe(scope));
    if (!usage) throw new Error("Claude didn't report its usage.");
    cache.set(scope.scopeKey, { at: now(), usage });
    logger.info("Claude plan usage", {
      fiveHourPercent: usage.fiveHour.usedPercent,
      weeklyPercent: usage.weekly.usedPercent,
    });
    return usage;
  })();
  reading.set(scope.scopeKey, fresh);
  try {
    return await fresh;
  } finally {
    reading.delete(scope.scopeKey);
  }
}
