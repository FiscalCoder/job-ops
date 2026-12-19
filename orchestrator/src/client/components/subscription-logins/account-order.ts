import type {
  SubscriptionAccount,
  SubscriptionAccountProvider,
} from "@client/api/llm-auth";

/** Edits to the account list; each returns a new list. */
export function moveAccount(
  accounts: readonly SubscriptionAccount[],
  index: number,
  by: -1 | 1,
): SubscriptionAccount[] {
  const target = index + by;
  if (target < 0 || target >= accounts.length) return [...accounts];
  const next = [...accounts];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function editAccount(
  accounts: readonly SubscriptionAccount[],
  id: string,
  change: Partial<
    Pick<SubscriptionAccount, "label" | "fiveHourCap" | "weeklyCap">
  >,
): SubscriptionAccount[] {
  return accounts.map((a) => (a.id === id ? { ...a, ...change } : a));
}

export function removeAccount(
  accounts: readonly SubscriptionAccount[],
  id: string,
): SubscriptionAccount[] {
  return accounts.filter((a) => a.id !== id);
}

/** A cap typed in the box: a whole percent from 1 to 100. */
export function parseCap(text: string): number | null {
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : null;
}

export function isMainAccountId(id: string): boolean {
  return id === "claude" || id === "codex";
}

export const PROVIDER_NAMES: Readonly<
  Record<SubscriptionAccountProvider, string>
> = { claude_cli: "Claude", codex: "ChatGPT" };

/** "Claude 2", "Claude 3"…: the next free default name. */
export function nextLabel(
  accounts: readonly SubscriptionAccount[],
  provider: SubscriptionAccountProvider,
): string {
  const name = PROVIDER_NAMES[provider];
  const taken = new Set(accounts.map((a) => a.label));
  let n = accounts.filter((a) => a.provider === provider).length + 1;
  while (taken.has(`${name} ${n}`)) n += 1;
  return `${name} ${n}`;
}
