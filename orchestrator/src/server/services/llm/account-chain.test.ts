import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AccountChainDeps, callThroughAccounts } from "./account-chain";
import type { SubscriptionAccount } from "./subscription-auth/accounts";
import type { ClaudeUsage } from "./subscription-auth/claude-pace";
import {
  type CliAuthScope,
  currentAccountCaps,
  resolveCliAuthScopePaths,
} from "./subscription-auth/scope";
import type { LlmRequestOptions, LlmResponse } from "./types";

const NOW = 1_000_000;
const HOUR = 3_600_000;
const account = (
  id: string,
  provider: SubscriptionAccount["provider"],
  fiveHourCap = 100,
  weeklyCap = 100,
): SubscriptionAccount => ({ id, provider, label: id, fiveHourCap, weeklyCap });
const usage = (fiveHour: number, weekly: number): ClaudeUsage => ({
  fiveHour: { usedPercent: fiveHour, resetsAt: NOW + HOUR },
  weekly: { usedPercent: weekly, resetsAt: NOW + 48 * HOUR },
});
const text: LlmRequestOptions<string> = {
  model: "m",
  messages: [{ role: "user", content: "hi" }],
  jsonSchema: {
    name: "x",
    schema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as unknown as LlmRequestOptions<string>;
const ok = (by: string): LlmResponse<string> => ({ success: true, data: by });

describe("callThroughAccounts", () => {
  let dataDir: string;
  let base: CliAuthScope;
  let paused: Map<string, number>;
  let deps: AccountChainDeps;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "llm-chain-"));
    vi.stubEnv("DATA_DIR", dataDir);
    base = resolveCliAuthScopePaths("tenant-a", "user-1");
    paused = new Map();
    deps = {
      isConnected: async () => true,
      readClaudeUsage: async () => usage(10, 10),
      getExhaustedUntil: (key) => paused.get(key) ?? null,
      markExhausted: (key, until) => paused.set(key, until),
      now: () => NOW,
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const run = (
    accounts: SubscriptionAccount[],
    call: (a: SubscriptionAccount) => Promise<LlmResponse<string>>,
    options = text,
  ) => callThroughAccounts({ base, accounts, options, call, deps });

  it("uses the first account and stops there", async () => {
    const call = vi.fn(async (a: SubscriptionAccount) => ok(a.id));
    const result = await run(
      [account("claude", "claude_cli"), account("codex", "codex")],
      call,
    );
    expect(result).toEqual(ok("claude"));
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("skips signed-out accounts and Claude accounts at a cap, pausing those until the reset", async () => {
    deps.isConnected = async (scope) =>
      scope.scopeKey !== `${base.scopeKey}.acc-aaaaaaaa`;
    deps.readClaudeUsage = async () => usage(85, 10);
    const result = await run(
      [
        account("acc-aaaaaaaa", "claude_cli"),
        account("claude", "claude_cli", 80, 100),
        account("acc-bbbbbbbb", "claude_cli", 90, 90),
      ],
      async (a) => ok(a.id),
    );
    expect(result).toEqual(ok("acc-bbbbbbbb"));
    expect(paused.get(`${base.scopeKey}:claude_cli`)).toBe(NOW + HOUR);
  });

  it("doesn't read usage for an account at full caps", async () => {
    const readClaudeUsage = vi.fn(async () => usage(99, 99));
    deps.readClaudeUsage = readClaudeUsage;
    await run([account("claude", "claude_cli")], async () => ok("claude"));
    expect(readClaudeUsage).not.toHaveBeenCalled();
  });

  it("moves on after a usage limit and pauses that account until its stated reset", async () => {
    const result = await run(
      [account("claude", "claude_cli"), account("codex", "codex")],
      async (a) =>
        a.id === "claude"
          ? {
              success: false,
              status: 429,
              error: "limit reached, try again in 2h 0m",
            }
          : ok("codex"),
    );
    expect(result).toEqual(ok("codex"));
    expect(paused.get(`${base.scopeKey}:claude_cli`)).toBe(NOW + 2 * HOUR);
  });

  it("when every account is paused, says until when without calling any", async () => {
    paused.set(`${base.scopeKey}:claude_cli`, NOW + 3 * HOUR);
    paused.set(`${base.scopeKey}:codex`, NOW + HOUR);
    const call = vi.fn(async () => ok("x"));
    const result = await run(
      [account("claude", "claude_cli"), account("codex", "codex")],
      call,
    );
    expect(call).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, status: 429 });
    expect(result.success ? "" : result.error).toContain(
      new Date(NOW + HOUR).toISOString(),
    );
  });

  it("keeps a failure that isn't a limit, after trying the rest", async () => {
    const result = await run(
      [account("claude", "claude_cli"), account("codex", "codex")],
      async () => ({ success: false, error: "bad reply" }),
    );
    expect(result).toEqual({ success: false, error: "bad reply" });
  });

  it("sends images only to Claude accounts", async () => {
    const withImage = {
      ...text,
      messages: [
        {
          role: "user",
          content: [{ type: "image", image: "data:image/png;base64,AA==" }],
        },
      ],
    } as unknown as LlmRequestOptions<string>;
    const call = vi.fn(async (a: SubscriptionAccount) => ok(a.id));
    const result = await run(
      [account("codex", "codex"), account("claude", "claude_cli")],
      call,
      withImage,
    );
    expect(result).toEqual(ok("claude"));
  });

  it("runs each call with that account's caps", async () => {
    const seen: unknown[] = [];
    await run([account("codex", "codex", 40, 70)], async () => {
      seen.push(currentAccountCaps());
      return ok("codex");
    });
    expect(seen).toEqual([{ fiveHourCap: 40, weeklyCap: 70 }]);
  });
});
