export {};
// Runs inside the Job Ops container (heal.sh pipes it in): whether the plan has room now, and
// a Claude login for one self-heal run. The output is never logged.
// The login is a Claude account from the user's list (Settings → AI → Models): the first behind
// its weekly pace, else the first under its caps. Usage is read as a share of its caps, so the
// limits here hold for it; `go` is true while any Claude account in the list is behind its pace.
const at = "/app/orchestrator/src/server/services/llm/subscription-auth";
const { resolveCliAuthScopePaths } = await import(`${at}/scope.ts`);
const { resolveClaudeCliRuntimeForScope } = await import(`${at}/claude-runtime.ts`);
const { readClaudeUsage } = await import(`${at}/claude-usage.ts`);
const { decideClaudePace } = await import(`${at}/claude-pace.ts`);
const { isSubscriptionConnected } = await import(`${at}/status.ts`);

const base = resolveCliAuthScopePaths(process.env.HEAL_TENANT ?? "", process.env.HEAL_USER ?? "");

// HEAL_WATCH=<account label>: during a round, whether that account still has room; heal.sh stops
// the round when not. The same ceiling a round may start under (urgentGo below), as a share of caps.
const watched = process.env.HEAL_WATCH;
if (watched) {
  const accounts = await import(`${at}/accounts.ts`);
  const list = (await accounts.readAccounts(base)) ?? accounts.MAIN_CLAUDE_ONLY;
  const account = list.find((a: { provider: string; label: string }) => a.provider === "claude_cli" && a.label === watched);
  const share = account
    ? accounts.usageWithinCaps(await readClaudeUsage(accounts.accountScope(base, account.id)), account)
    : null;
  process.stdout.write(
    `HEAL${JSON.stringify(
      share
        ? {
            go: share.fiveHour.usedPercent < 90 && share.weekly.usedPercent < 98,
            reason: `${watched}: 5-hour window ${share.fiveHour.usedPercent}% and week ${share.weekly.usedPercent}% of the limits set for it`,
          }
        : { go: false, reason: `${watched} is no longer in the accounts list` },
    )}\n`,
  );
  process.exit(0);
}

async function pick() {
  // A Job Ops image from before accounts lists: the main login, as before.
  const accounts = await import(`${at}/accounts.ts`).catch(() => null);
  if (!accounts) {
    const usage = await readClaudeUsage(base);
    return { scope: base, usage, pace: decideClaudePace(usage), label: "Main Claude" };
  }
  const list = (await accounts.readAccounts(base)) ?? accounts.MAIN_CLAUDE_ONLY;
  const picked = await accounts.pickClaudeAccount(base, list, {
    isConnected: (scope: unknown) => isSubscriptionConnected(scope, "claude_cli"),
    readUsage: (scope: unknown) => readClaudeUsage(scope),
  });
  if (!picked) throw new Error("No Claude account in the list can be used.");
  // An older image picks without a pace: work it out here.
  return { scope: picked.scope, usage: picked.usage, pace: picked.pace ?? decideClaudePace(picked.usage), label: picked.account.label };
}

const { scope, usage, pace, label } = await pick();
const { env } = await resolveClaudeCliRuntimeForScope(scope);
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
