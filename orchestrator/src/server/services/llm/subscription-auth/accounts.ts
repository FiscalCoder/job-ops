import { randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "@infra/logger";
import { z } from "zod";
import {
  type ClaudePace,
  type ClaudeUsage,
  decideClaudePace,
  type UsageWindow,
} from "./claude-pace";
import {
  type CliAuthScope,
  ensurePrivateDirs,
  resolveAccountScopePaths,
} from "./scope";
import type { SubscriptionProvider } from "./status";

/**
 * Fork: the user's subscription accounts in the order they're used. A call
 * goes to the first account that is signed in and under both of its caps (in
 * percent of its own 5-hour and weekly windows), then the next, and so on.
 * The two main logins keep their ids; extra accounts live in the user's own
 * folder under accounts/<id>. Without a saved list nothing changes.
 */
export type SubscriptionAccount = Readonly<{
  id: string;
  provider: SubscriptionProvider;
  label: string;
  fiveHourCap: number;
  weeklyCap: number;
}>;

export const MAIN_ACCOUNT_IDS: Readonly<Record<SubscriptionProvider, string>> =
  { claude_cli: "claude", codex: "codex" };
export const MAX_ACCOUNTS = 10;
const EXTRA_ID = /^acc-[a-z0-9]{8}$/;
const FILE_NAME = "accounts.json";

const cap = z.number().int().min(1).max(100);
const accountSchema = z
  .object({
    id: z.string(),
    provider: z.enum(["claude_cli", "codex"]),
    label: z.string().trim().min(1).max(40),
    fiveHourCap: cap,
    weeklyCap: cap,
  })
  .refine((a) => a.id === MAIN_ACCOUNT_IDS[a.provider] || EXTRA_ID.test(a.id), {
    message: "Unknown account id",
  });
export const accountsSchema = z
  .array(accountSchema)
  .min(1)
  .max(MAX_ACCOUNTS)
  .refine((list) => new Set(list.map((a) => a.id)).size === list.length, {
    message: "Each account can be listed once",
  });

export function isMainAccount(id: string): boolean {
  return Object.values(MAIN_ACCOUNT_IDS).includes(id);
}

export function isAccountId(id: string): boolean {
  return isMainAccount(id) || EXTRA_ID.test(id);
}

export function newAccountId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return `acc-${Array.from(randomBytes(8), (b) => alphabet[b % 36]).join("")}`;
}

/** The login of one account: the user's own for the main ones. */
export function accountScope(base: CliAuthScope, id: string): CliAuthScope {
  if (isMainAccount(id)) return base;
  if (!EXTRA_ID.test(id)) throw new Error("Unknown subscription account.");
  const scope = resolveAccountScopePaths(base, id);
  ensurePrivateDirs(scope);
  return scope;
}

/** What the user had before saving a list: main first, the other as backup. */
export function defaultAccounts(
  primary: string | null | undefined,
  chatgptCap: number,
): SubscriptionAccount[] {
  const claude: SubscriptionAccount = {
    id: MAIN_ACCOUNT_IDS.claude_cli,
    provider: "claude_cli",
    label: "Main Claude",
    fiveHourCap: 100,
    weeklyCap: 100,
  };
  const chatgpt: SubscriptionAccount = {
    id: MAIN_ACCOUNT_IDS.codex,
    provider: "codex",
    label: "Main ChatGPT",
    fiveHourCap: chatgptCap,
    weeklyCap: chatgptCap,
  };
  return primary === "codex" ? [chatgpt, claude] : [claude, chatgpt];
}

/** The saved list, or null when the user has none (or it can't be read). */
export async function readAccounts(
  base: CliAuthScope,
): Promise<SubscriptionAccount[] | null> {
  let raw: string;
  try {
    raw = await readFile(join(base.baseDir, FILE_NAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const parsed = accountsSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: treated like no list below.
  }
  logger.warn("Subscription accounts list is unreadable; using the defaults");
  return null;
}

export async function writeAccounts(
  base: CliAuthScope,
  accounts: readonly SubscriptionAccount[],
): Promise<SubscriptionAccount[]> {
  const valid = accountsSchema.parse(accounts);
  ensurePrivateDirs(base);
  const file = join(base.baseDir, FILE_NAME);
  // Its own temp file: two saves at once must not write into the same one.
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(valid, null, 2), { mode: 0o600 });
  await rename(temp, file);
  return valid;
}

/** Signs an extra account out for good: its folder goes. */
export async function removeAccountLogin(
  base: CliAuthScope,
  id: string,
): Promise<void> {
  if (!EXTRA_ID.test(id)) return;
  await rm(join(base.baseDir, "accounts", id), {
    recursive: true,
    force: true,
  });
}

/** The window that is at or past its cap, if any. */
export function windowOverCap(
  usage: ClaudeUsage,
  caps: Pick<SubscriptionAccount, "fiveHourCap" | "weeklyCap">,
): UsageWindow | null {
  if (usage.weekly.usedPercent >= caps.weeklyCap) return usage.weekly;
  if (usage.fiveHour.usedPercent >= caps.fiveHourCap) return usage.fiveHour;
  return null;
}

/**
 * Usage as a share of the caps (50% used of a 50% cap reads 100%), so the
 * pacing and limits written for a whole plan apply to the part allowed.
 */
export function usageWithinCaps(
  usage: ClaudeUsage,
  caps: Pick<SubscriptionAccount, "fiveHourCap" | "weeklyCap">,
): ClaudeUsage {
  const scale = (window: UsageWindow, limit: number): UsageWindow => ({
    ...window,
    usedPercent: Math.round((window.usedPercent * 100) / limit),
  });
  return {
    fiveHour: scale(usage.fiveHour, caps.fiveHourCap),
    weekly: scale(usage.weekly, caps.weeklyCap),
  };
}

export type PickedClaudeAccount = Readonly<{
  account: SubscriptionAccount;
  scope: CliAuthScope;
  /** Read against the account's caps (see usageWithinCaps). */
  usage: ClaudeUsage;
  /** Its pace, except `go`: true while any signed-in Claude account is behind its pace. */
  pace: ClaudePace;
  /** Points of a week (one plan = 100) that all signed-in Claude accounts are behind their pace. */
  behind: number;
  /** Signed-in Claude accounts, each counted as the share of its week it may use (1 = a plan). */
  weight: number;
}>;

export type PickClaudeDeps = {
  isConnected: (scope: CliAuthScope) => Promise<boolean>;
  readUsage: (scope: CliAuthScope) => Promise<ClaudeUsage>;
  now?: () => number;
};

type Reading = Readonly<{
  account: SubscriptionAccount;
  scope: CliAuthScope;
  usage: ClaudeUsage;
  pace: ClaudePace;
  full: boolean;
}>;

async function readClaudeAccounts(
  base: CliAuthScope,
  accounts: readonly SubscriptionAccount[],
  deps: PickClaudeDeps,
): Promise<Reading[]> {
  const readings: Reading[] = [];
  for (const account of accounts) {
    if (account.provider !== "claude_cli") continue;
    const scope = accountScope(base, account.id);
    if (!(await deps.isConnected(scope))) continue;
    try {
      const raw = await deps.readUsage(scope);
      const usage = usageWithinCaps(raw, account);
      const pace = decideClaudePace(usage, deps.now?.());
      readings.push({
        account,
        scope,
        usage,
        pace,
        full: windowOverCap(raw, account) !== null,
      });
    } catch {
      // Unreadable: left out, like a signed-out account.
    }
  }
  return readings;
}

/**
 * For work that runs Claude itself (self-heal, keeper) or paces itself on
 * Claude (auto-apply). The account: the first behind its pace, so spare weeks
 * get used; else the first under its caps; else the first (then full). The
 * totals let work grow with every account's spare room. Null when none reads.
 */
export async function pickClaudeAccount(
  base: CliAuthScope,
  accounts: readonly SubscriptionAccount[],
  deps: PickClaudeDeps,
): Promise<PickedClaudeAccount | null> {
  const readings = await readClaudeAccounts(base, accounts, deps);
  const chosen =
    readings.find((r) => !r.full && r.pace.go) ??
    readings.find((r) => !r.full) ??
    readings[0];
  if (!chosen) return null;
  const open = readings.filter((r) => !r.full);
  const behind = open.reduce(
    (sum, r) =>
      sum +
      (Math.max(0, r.pace.weeklyTarget - r.usage.weekly.usedPercent) *
        r.account.weeklyCap) /
        100,
    0,
  );
  const weight = readings.reduce(
    (sum, r) => sum + r.account.weeklyCap / 100,
    0,
  );
  return {
    account: chosen.account,
    scope: chosen.scope,
    usage: chosen.usage,
    pace: { ...chosen.pace, go: open.some((r) => r.pace.go) },
    behind: Math.round(behind),
    weight: Math.round(weight * 100) / 100,
  };
}

/** Only the main Claude login, at full caps: what self-heal used before lists. */
export const MAIN_CLAUDE_ONLY: readonly SubscriptionAccount[] = [
  {
    id: MAIN_ACCOUNT_IDS.claude_cli,
    provider: "claude_cli",
    label: "Main Claude",
    fiveHourCap: 100,
    weeklyCap: 100,
  },
];
