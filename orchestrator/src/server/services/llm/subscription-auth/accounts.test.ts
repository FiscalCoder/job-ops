import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWithRequestContext } from "@infra/request-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountScope,
  accountsSchema,
  defaultAccounts,
  pickClaudeAccount,
  readAccounts,
  type SubscriptionAccount,
  usageWithinCaps,
  windowOverCap,
  writeAccounts,
} from "./accounts";
import type { ClaudeUsage } from "./claude-pace";
import {
  type CliAuthScope,
  getCliAuthScope,
  resolveCliAuthScopePaths,
  runOnAccount,
} from "./scope";

const account = (
  id: string,
  provider: SubscriptionAccount["provider"],
  fiveHourCap = 100,
  weeklyCap = 100,
): SubscriptionAccount => ({ id, provider, label: id, fiveHourCap, weeklyCap });
const usage = (fiveHour: number, weekly: number): ClaudeUsage => ({
  fiveHour: { usedPercent: fiveHour, resetsAt: 1_000 },
  weekly: { usedPercent: weekly, resetsAt: 2_000 },
});

describe("subscription accounts", () => {
  let dataDir: string;
  let base: CliAuthScope;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "llm-accounts-"));
    vi.stubEnv("DATA_DIR", dataDir);
    base = resolveCliAuthScopePaths("tenant-a", "user-1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("accepts the main logins and extra ids, nothing else, each once", () => {
    const ok = [
      account("claude", "claude_cli"),
      account("acc-abcd1234", "codex"),
    ];
    expect(accountsSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      [account("codex", "claude_cli")],
      [account("../../etc", "codex")],
      [account("acc-abcd1234", "codex"), account("acc-abcd1234", "codex")],
      [account("claude", "claude_cli", 0)],
      [],
    ]) {
      expect(accountsSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("keeps extra accounts inside the user's own folder, with their own key", () => {
    expect(accountScope(base, "claude")).toBe(base);
    const extra = accountScope(base, "acc-abcd1234");
    expect(extra.baseDir).toBe(join(base.baseDir, "accounts", "acc-abcd1234"));
    expect(extra.scopeKey).toBe(`${base.scopeKey}.acc-abcd1234`);
    expect(() => accountScope(base, "../other")).toThrow();
  });

  it("saves and reads the list; no file or a broken one means no list", async () => {
    expect(await readAccounts(base)).toBeNull();
    const list = [
      account("codex", "codex", 50, 50),
      account("claude", "claude_cli"),
    ];
    await writeAccounts(base, list);
    expect(await readAccounts(base)).toEqual(list);
    writeFileSync(join(base.baseDir, "accounts.json"), "{not json");
    expect(await readAccounts(base)).toBeNull();
  });

  it("defaults to today's order: the main provider, then the other at the ChatGPT cap", () => {
    expect(
      defaultAccounts("claude_cli", 50).map((a) => [a.id, a.weeklyCap]),
    ).toEqual([
      ["claude", 100],
      ["codex", 50],
    ]);
    expect(defaultAccounts("codex", 50)[0]?.id).toBe("codex");
  });

  it("reads usage against the caps", () => {
    const caps = { fiveHourCap: 80, weeklyCap: 50 };
    expect(windowOverCap(usage(79, 49), caps)).toBeNull();
    expect(windowOverCap(usage(10, 50), caps)?.resetsAt).toBe(2_000);
    expect(windowOverCap(usage(80, 10), caps)?.resetsAt).toBe(1_000);
    expect(usageWithinCaps(usage(40, 25), caps)).toEqual(usage(50, 50));
    expect(
      usageWithinCaps(usage(40, 25), { fiveHourCap: 100, weeklyCap: 100 }),
    ).toEqual(usage(40, 25));
  });

  it("picks the first signed-in Claude account under its caps, else the first full one", async () => {
    const list = [
      account("codex", "codex"),
      account("claude", "claude_cli", 90, 90),
      account("acc-aaaaaaaa", "claude_cli"),
      account("acc-bbbbbbbb", "claude_cli", 100, 60),
    ];
    const readings: Record<string, ClaudeUsage> = {
      [base.scopeKey]: usage(95, 10),
      [`${base.scopeKey}.acc-bbbbbbbb`]: usage(10, 30),
    };
    const deps = {
      isConnected: async (scope: CliAuthScope) => scope.scopeKey in readings,
      readUsage: async (scope: CliAuthScope) =>
        readings[scope.scopeKey] ?? usage(0, 0),
    };
    const picked = await pickClaudeAccount(base, list, deps);
    expect(picked?.account.id).toBe("acc-bbbbbbbb");
    expect(picked?.usage.weekly.usedPercent).toBe(50);

    readings[`${base.scopeKey}.acc-bbbbbbbb`] = usage(10, 60);
    expect((await pickClaudeAccount(base, list, deps))?.account.id).toBe(
      "claude",
    );
  });
});

describe("pickClaudeAccount across accounts", () => {
  let dataDir: string;
  let base: CliAuthScope;
  const HOUR = 3_600_000;
  const NOW = Date.UTC(2026, 11, 20, 12);
  // Three days into the week: the pace is 3/7 of it, about 43%.
  const at = (fiveHour: number, weekly: number): ClaudeUsage => ({
    fiveHour: { usedPercent: fiveHour, resetsAt: NOW + HOUR },
    weekly: { usedPercent: weekly, resetsAt: NOW + 96 * HOUR },
  });

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "llm-accounts-pace-"));
    vi.stubEnv("DATA_DIR", dataDir);
    base = resolveCliAuthScopePaths("tenant-a", "user-1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("prefers an account behind its pace, and adds up every account's spare week", async () => {
    const list = [
      account("claude", "claude_cli"),
      account("acc-aaaaaaaa", "claude_cli", 100, 50),
    ];
    const readings: Record<string, ClaudeUsage> = {
      [base.scopeKey]: at(10, 60),
      [`${base.scopeKey}.acc-aaaaaaaa`]: at(10, 5),
    };
    const picked = await pickClaudeAccount(base, list, {
      isConnected: async () => true,
      readUsage: async (scope) => readings[scope.scopeKey] ?? at(0, 0),
      now: () => NOW,
    });
    expect(picked?.account.id).toBe("acc-aaaaaaaa");
    expect(picked?.pace.go).toBe(true);
    expect(picked?.weight).toBe(1.5);
    // The backup reads 10% of its half week, target 43%: 33 points of half a plan, 16.5.
    expect(picked?.behind).toBe(17);
  });

  it("when every account is on pace, takes the first under its caps and says nobody is behind", async () => {
    const picked = await pickClaudeAccount(
      base,
      [account("claude", "claude_cli"), account("acc-aaaaaaaa", "claude_cli")],
      {
        isConnected: async () => true,
        readUsage: async () => at(10, 60),
        now: () => NOW,
      },
    );
    expect(picked?.account.id).toBe("claude");
    expect(picked?.pace.go).toBe(false);
    expect(picked?.behind).toBe(0);
    expect(picked?.weight).toBe(2);
  });
});

describe("runOnAccount", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "llm-accounts-run-"));
    vi.stubEnv("DATA_DIR", dataDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("makes the user's login lookups return the account's, never another user's", async () => {
    const asUser = <T>(userId: string, task: () => T) =>
      runWithRequestContext({ tenantId: "tenant-a", userId }, task);
    const mine = asUser("user-1", () =>
      accountScope(getCliAuthScope(), "acc-abcd1234"),
    );
    const inside = await asUser("user-1", () =>
      runOnAccount({ scope: mine }, async () => {
        await Promise.resolve();
        return getCliAuthScope();
      }),
    );
    expect(inside.scopeKey).toBe(mine.scopeKey);
    expect(() =>
      asUser("user-2", () =>
        runOnAccount({ scope: mine }, () => getCliAuthScope()),
      ),
    ).toThrow("belongs to another user");
    expect(asUser("user-1", () => getCliAuthScope()).scopeKey).not.toBe(
      mine.scopeKey,
    );
  });
});
