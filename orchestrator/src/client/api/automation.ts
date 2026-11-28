import { fetchApi } from "./core";

/**
 * Fork: the signed-in user's own scheduled jobs (daily search, Gmail sync).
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
}

export type AutomationUpdate = Partial<{
  dailySearch: boolean;
  gmailAutoSync: boolean;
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
