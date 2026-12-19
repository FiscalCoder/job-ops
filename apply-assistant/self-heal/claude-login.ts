export {};
// Runs inside the Job Ops container (heal.sh pipes it in): whether the plan has room now, and
// a Claude login for one self-heal run. The output is never logged.
// The login is the first Claude account in the user's list (Settings → AI → Models) that is
// under its caps; usage below is read as a share of those caps, so the limits here hold for it.
const at = "/app/orchestrator/src/server/services/llm/subscription-auth";
const { resolveCliAuthScopePaths } = await import(`${at}/scope.ts`);
const { resolveClaudeCliRuntimeForScope } = await import(`${at}/claude-runtime.ts`);
const { readClaudeUsage } = await import(`${at}/claude-usage.ts`);
const { decideClaudePace } = await import(`${at}/claude-pace.ts`);
const { isSubscriptionConnected } = await import(`${at}/status.ts`);

const base = resolveCliAuthScopePaths(process.env.HEAL_TENANT ?? "", process.env.HEAL_USER ?? "");

async function pick() {
  // A Job Ops image from before accounts lists: the main login, as before.
  const accounts = await import(`${at}/accounts.ts`).catch(() => null);
  if (!accounts) return { scope: base, usage: await readClaudeUsage(base), label: "Main Claude" };
  const list = (await accounts.readAccounts(base)) ?? accounts.MAIN_CLAUDE_ONLY;
  const picked = await accounts.pickClaudeAccount(base, list, {
    isConnected: (scope: unknown) => isSubscriptionConnected(scope, "claude_cli"),
    readUsage: (scope: unknown) => readClaudeUsage(scope),
  });
  if (!picked) throw new Error("No Claude account in the list can be used.");
  return { scope: picked.scope, usage: picked.usage, label: picked.account.label };
}

const { scope, usage, label } = await pick();
const { env } = await resolveClaudeCliRuntimeForScope(scope);
const pace = decideClaudePace(usage);
process.stdout.write(
  `HEAL${JSON.stringify({
    token: env.CLAUDE_CODE_OAUTH_TOKEN,
    account: label,
    go: pace.go,
    // Both limits, so a round that waits says which one stopped it.
    reason: `${label}: ${pace.reason}; the 5-hour window is ${usage.fiveHour.usedPercent}% used (the first 3 rounds a day go below 60% and a week below 90%)`,
    // Something that stops every application is worth the window, short of its last tenth.
    urgentGo: usage.fiveHour.usedPercent < 90 && usage.weekly.usedPercent < 98,
    // Applying stops at 90% of the window and 98% of the week: this leaves it its part of both.
    fair: usage.fiveHour.usedPercent < 60 && usage.weekly.usedPercent < 90,
  })}\n`,
);
process.exit(0);
