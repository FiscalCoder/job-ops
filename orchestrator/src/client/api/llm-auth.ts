import { fetchApi } from "./core";

/**
 * Fork: per-user subscription logins (Claude subscription via Claude Code,
 * ChatGPT via Codex). Every route acts on the signed-in caller only.
 * Tokens and sign-in codes are sent once and never read back.
 */

export type ClaudeConnectionState = "missing" | "ok" | "expiring" | "expired";
export type CodexConnectionState = "missing" | "ok" | "expiring";

export interface ClaudeLoginView {
  status: "starting" | "awaiting_code" | "submitting" | "failed" | "expired";
  signInUrl: string | null;
  startedAt: string;
  expiresAt: string;
  message: string | null;
}

export interface CodexLoginView {
  status: "starting" | "running" | "failed";
  verificationUrl: string | null;
  userCode: string | null;
  expiresAt: string | null;
  message: string | null;
}

export interface ClaudeAuthStatus {
  connected: boolean;
  source: "setup-token" | "pasted" | null;
  createdAt: string | null;
  expiresAt: string | null;
  state: ClaudeConnectionState;
  login: ClaudeLoginView | null;
}

export interface CodexAuthConnectionStatus {
  connected: boolean;
  state: CodexConnectionState;
  lastRefreshAt: string | null;
  login: CodexLoginView | null;
}

export interface LlmAuthStatus {
  claude: ClaudeAuthStatus;
  codex: CodexAuthConnectionStatus;
  subscriptionFallback: { enabled: boolean; available: boolean };
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}

/** /claude/code may attach the result of a first real call. */
export interface ClaudeCodeSubmitResult extends LlmAuthStatus {
  verification?: ConnectionTestResult;
}

const BASE = "/llm-auth";

/** `account`: one of the caller's extra subscription accounts (main login when absent). */
function at(path: string, account?: string): string {
  return account
    ? `${BASE}${path}?account=${encodeURIComponent(account)}`
    : `${BASE}${path}`;
}

function post<T>(
  path: string,
  body?: Record<string, unknown>,
  account?: string,
): Promise<T> {
  return fetchApi<T>(at(path, account), {
    method: "POST",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export function getLlmAuthStatus(account?: string): Promise<LlmAuthStatus> {
  return fetchApi<LlmAuthStatus>(at("/status", account));
}

export function startClaudeLogin(account?: string): Promise<LlmAuthStatus> {
  return post<LlmAuthStatus>("/claude/start", undefined, account);
}

export function submitClaudeLoginCode(
  code: string,
  account?: string,
): Promise<ClaudeCodeSubmitResult> {
  return post<ClaudeCodeSubmitResult>("/claude/code", { code }, account);
}

export function saveClaudeToken(
  token: string,
  account?: string,
): Promise<LlmAuthStatus> {
  return post<LlmAuthStatus>("/claude/token", { token }, account);
}

export function testClaudeConnection(
  account?: string,
): Promise<ConnectionTestResult> {
  return post<ConnectionTestResult>("/claude/test", undefined, account);
}

export function disconnectClaude(account?: string): Promise<LlmAuthStatus> {
  return post<LlmAuthStatus>("/claude/disconnect", undefined, account);
}

export function startCodexLogin(
  input?: { forceRestart?: boolean },
  account?: string,
): Promise<LlmAuthStatus> {
  return post<LlmAuthStatus>(
    "/codex/start",
    { forceRestart: input?.forceRestart ?? false },
    account,
  );
}

export function disconnectCodex(account?: string): Promise<LlmAuthStatus> {
  return post<LlmAuthStatus>("/codex/disconnect", undefined, account);
}

export type SubscriptionAccountProvider = "claude_cli" | "codex";

export interface SubscriptionAccount {
  id: string;
  provider: SubscriptionAccountProvider;
  label: string;
  fiveHourCap: number;
  weeklyCap: number;
}

export interface SubscriptionAccountsView {
  /** False while the list shown is the default and nothing is saved yet. */
  saved: boolean;
  accounts: SubscriptionAccount[];
  connections: Record<string, { connected: boolean; state: string }>;
}

export function getSubscriptionAccounts(): Promise<SubscriptionAccountsView> {
  return fetchApi<SubscriptionAccountsView>(`${BASE}/accounts`);
}

export function addSubscriptionAccount(input: {
  provider: SubscriptionAccountProvider;
  label: string;
}): Promise<SubscriptionAccountsView> {
  return post<SubscriptionAccountsView>("/accounts", input);
}

export function saveSubscriptionAccounts(
  accounts: SubscriptionAccount[],
): Promise<SubscriptionAccountsView> {
  return fetchApi<SubscriptionAccountsView>(`${BASE}/accounts`, {
    method: "PUT",
    body: JSON.stringify({ accounts }),
  });
}
