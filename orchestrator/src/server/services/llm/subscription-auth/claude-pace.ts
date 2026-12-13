/**
 * Fork: when unattended work may spend the user's Claude plan. The aim is a
 * weekly limit that is used up just before it resets, without taking the whole
 * 5-hour window from the user until the very end.
 */
export type UsageWindow = {
  usedPercent: number;
  resetsAt: number;
};
export type ClaudeUsage = { fiveHour: UsageWindow; weekly: UsageWindow };
export type ClaudePace = {
  go: boolean;
  reason: string;
  /** Unattended work stops at this % of the 5-hour window. */
  fiveHourCap: number;
  /** ...and at this % of the weekly limit. */
  weeklyTarget: number;
};

const HOUR_MS = 3_600_000;
const WEEK_HOURS = 168;
const WINDOW_HOURS = 5;
const LAST_DAY_HOURS = 24;
const FINAL_HOURS = 3;
/** A little is left so the last call isn't cut off half way. */
const WEEKLY_MAX = 98;
const NORMAL_CAP = 50;
const CATCH_UP_CAP = 75;
const LAST_DAY_END_CAP = 90;
const FINAL_CAP = 95;
// shortcut: how much of the week one full 5-hour window uses is a guess; replace it once the logged readings show the real ratio.
const WEEKLY_PER_WINDOW = 10;

function fiveHourCapFor(hoursLeft: number, weeklyUsed: number): number {
  if (hoursLeft <= FINAL_HOURS) return FINAL_CAP;
  // What each remaining window must give for the week to be used up in time.
  const perWindow =
    (WEEKLY_MAX - weeklyUsed) / Math.max(1, hoursLeft / WINDOW_HOURS);
  const needed = (perWindow / WEEKLY_PER_WINDOW) * 100;
  const lastDayDone =
    (LAST_DAY_HOURS - Math.min(hoursLeft, LAST_DAY_HOURS)) /
    (LAST_DAY_HOURS - FINAL_HOURS);
  const usual = NORMAL_CAP + lastDayDone * (LAST_DAY_END_CAP - NORMAL_CAP);
  const most = hoursLeft > LAST_DAY_HOURS ? CATCH_UP_CAP : LAST_DAY_END_CAP;
  return Math.round(Math.min(most, Math.max(usual, needed)));
}

export function decideClaudePace(
  { fiveHour, weekly }: ClaudeUsage,
  now: number = Date.now(),
): ClaudePace {
  const hoursLeft = Math.max(0, (weekly.resetsAt - now) / HOUR_MS);
  const weeklyTarget =
    hoursLeft > LAST_DAY_HOURS
      ? Math.round((1 - hoursLeft / WEEK_HOURS) * 100)
      : WEEKLY_MAX;
  const fiveHourCap = fiveHourCapFor(hoursLeft, weekly.usedPercent);
  const verdict = (go: boolean, reason: string): ClaudePace => ({
    go,
    reason,
    fiveHourCap,
    weeklyTarget,
  });

  if (weekly.usedPercent >= weeklyTarget)
    return verdict(
      false,
      `Week is ${weekly.usedPercent}% used, on pace (${weeklyTarget}%)`,
    );
  if (fiveHour.usedPercent >= fiveHourCap)
    return verdict(
      false,
      `5-hour window is ${fiveHour.usedPercent}% used; the rest is kept free (limit ${fiveHourCap}%)`,
    );
  return verdict(
    true,
    `Week is ${weekly.usedPercent}% used, behind its ${weeklyTarget}% target`,
  );
}
