import { fetchApi } from "./core";

/**
 * Fork: the signed-in user's own scheduled jobs (daily search, Gmail sync,
 * Gmail phone alerts).
 */

export interface AutomationStatus {
  dailySearch: {
    enabled: boolean;
    presetName: string | null;
    hasPreset: boolean;
    hoursUtc: number[];
  };
  gmailAutoSync: {
    enabled: boolean;
    everyMinutes: number | null;
    connected: boolean;
  };
  gmailAlerts: {
    enabled: boolean;
    serverUrl: string | null;
    topic: string;
    connected: boolean;
  };
  autoApply: { enabled: boolean; available: boolean };
}

export interface GmailAlertRun {
  emails: number;
  alerts: number;
}

export type AutomationUpdate = Partial<{
  dailySearch: boolean;
  gmailAutoSync: boolean;
  gmailAlerts: boolean;
  autoApply: boolean;
}>;

export function getAutomationStatus(): Promise<AutomationStatus> {
  return fetchApi<AutomationStatus>("/automation");
}

export function updateAutomation(
  update: AutomationUpdate,
): Promise<AutomationStatus> {
  return fetchApi<AutomationStatus>("/automation", {
    method: "PATCH",
    body: JSON.stringify(update),
  });
}

export function checkGmailAlertsNow(): Promise<GmailAlertRun> {
  return fetchApi<GmailAlertRun>("/automation/gmail-alerts/check", {
    method: "POST",
  });
}
