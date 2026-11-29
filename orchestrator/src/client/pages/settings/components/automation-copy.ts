import type { AutomationStatus } from "@client/api/automation";

/** "2:30 AM and 8:30 AM": the UTC run hours on the viewer's clock, earliest first. */
export function formatRunTimes(
  hoursUtc: readonly number[],
  timeZone?: string,
): string {
  const zone = timeZone ? { timeZone } : {};
  const label = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...zone,
  });
  // 24-hour "HH:mm" sorts the runs by the viewer's clock, not by UTC.
  const sortKey = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...zone,
  });
  const times = hoursUtc
    .map((hour) => new Date(Date.UTC(2026, 0, 1, hour, 0)))
    .map((date) => ({ text: label.format(date), key: sortKey.format(date) }))
    .sort((left, right) => left.key.localeCompare(right.key))
    .map((time) => time.text);
  if (times.length <= 1) return times[0] ?? "";
  return `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`;
}

/** Why the daily search can't run for this user, or null when it can. */
export function dailySearchBlocker(
  status: AutomationStatus["dailySearch"],
): string | null {
  if (!status.presetName) return "The server has no daily search set up.";
  if (!status.hasPreset) {
    return `You have no saved search named "${status.presetName}", so nothing runs. Save a search under that name to use this.`;
  }
  return null;
}

/** Why the Gmail sync can't run for this user, or null when it can. */
export function gmailSyncBlocker(
  status: AutomationStatus["gmailAutoSync"],
): string | null {
  if (status.everyMinutes === null) {
    return "The server has the Gmail sync turned off.";
  }
  if (!status.connected) {
    return "Connect Gmail in the Tracking Inbox first.";
  }
  return null;
}

export function describeDailySearch(
  status: AutomationStatus["dailySearch"],
  timeZone?: string,
): string {
  const times = formatRunTimes(status.hoursUtc, timeZone);
  return `Runs your saved search "${status.presetName ?? ""}" every day at ${times} (your time), then scores what it finds.`;
}

export function describeGmailSync(
  status: AutomationStatus["gmailAutoSync"],
): string {
  const every =
    status.everyMinutes === 60
      ? "every hour"
      : `every ${status.everyMinutes ?? 0} minutes`;
  return `Checks your connected Gmail ${every} for application emails and updates job stages.`;
}

/** Why Gmail alerts can't run for this user, or null when they can. */
export function gmailAlertsBlocker(
  status: AutomationStatus["gmailAlerts"],
): string | null {
  if (!status.serverUrl) {
    return "The server isn't set up to send phone alerts.";
  }
  if (!status.connected) {
    return "Connect Gmail in the Tracking Inbox first.";
  }
  return null;
}

export function describeGmailAlerts(
  status: AutomationStatus["gmailAlerts"],
): string {
  return `Every hour, your AI model reads new emails in your Gmail Primary inbox and sends the ones that need you to do something to your phone. In the ntfy app, add the server ${status.serverUrl ?? ""} and subscribe to "${status.topic}".`;
}

export function describeAlertRun(run: { emails: number; alerts: number }): string {
  if (run.emails === 0) return "No new emails since the last check.";
  const emails = run.emails === 1 ? "1 new email" : `${run.emails} new emails`;
  const alerts = run.alerts === 1 ? "1 alert" : `${run.alerts} alerts`;
  return `Checked ${emails}, sent ${alerts} to your phone.`;
}
