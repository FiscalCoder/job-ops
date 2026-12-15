export {};
// Runs inside the Job Ops container (heal.sh pipes it in): whether the plan has room now, and
// the user's own Claude login for one self-heal run. The output is never logged.
const at = "/app/orchestrator/src/server/services/llm/subscription-auth";
const { resolveCliAuthScopePaths } = await import(`${at}/scope.ts`);
const { resolveClaudeCliRuntimeForScope } = await import(`${at}/claude-runtime.ts`);
const { readClaudeUsage } = await import(`${at}/claude-usage.ts`);
const { decideClaudePace } = await import(`${at}/claude-pace.ts`);

const scope = resolveCliAuthScopePaths(process.env.HEAL_TENANT ?? "", process.env.HEAL_USER ?? "");
const { env } = await resolveClaudeCliRuntimeForScope(scope);
const usage = await readClaudeUsage(scope);
const pace = decideClaudePace(usage);
process.stdout.write(
  `HEAL${JSON.stringify({
    token: env.CLAUDE_CODE_OAUTH_TOKEN,
    go: pace.go,
    // Both limits, so a round that waits says which one stopped it.
    reason: `${pace.reason}; the 5-hour window is ${usage.fiveHour.usedPercent}% used (the first 3 rounds a day go below 60% and a week below 90%)`,
    // Something that stops every application is worth the window, short of its last tenth.
    urgentGo: usage.fiveHour.usedPercent < 90 && usage.weekly.usedPercent < 98,
    // Applying stops at 90% of the window and 98% of the week: this leaves it its part of both.
    fair: usage.fiveHour.usedPercent < 60 && usage.weekly.usedPercent < 90,
  })}\n`,
);
process.exit(0);
