/**
 * Fork-only: per-user on/off switches for the scheduled jobs (the daily
 * search, the Gmail sync and Gmail phone alerts). Stored as plain rows in
 * `settings` under keys the settings registry doesn't know, so upstream
 * settings code never sees them.
 */

import { db, schema } from "@server/db/index";
import {
  getPrivateDataScope,
  privateDataScopeFilter,
} from "@server/tenancy/private-scope";
import { and, eq } from "drizzle-orm";

const { settings } = schema;

export const AUTOMATION_SETTING_KEYS = {
  dailySearch: "dailySearchEnabled",
  gmailAutoSync: "gmailAutoSyncEnabled",
  gmailAlerts: "gmailAlertsEnabled",
  autoApply: "autoApplyEnabled",
} as const;

export type AutomationKind = keyof typeof AUTOMATION_SETTING_KEYS;
export type AutomationSwitches = Record<AutomationKind, boolean>;

// With no row: the daily search and sync keep every existing account running;
// phone alerts and applying without you are opt-in.
const ON_WITHOUT_ROW: AutomationSwitches = {
  dailySearch: true,
  gmailAutoSync: true,
  gmailAlerts: false,
  autoApply: false,
};

const OFF = "0";
const ON = "1";

function keyFilter(key: string) {
  return and(privateDataScopeFilter(settings), eq(settings.key, key));
}

/** A fork-only setting of the signed-in (or scheduled-for) user, or null. */
export async function readPrivateSetting(key: string): Promise<string | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(keyFilter(key));
  return row ? row.value : null;
}

export async function writePrivateSetting(
  key: string,
  value: string,
): Promise<void> {
  const now = new Date().toISOString();
  const [existing] = await db
    .select({ key: settings.key })
    .from(settings)
    .where(keyFilter(key));

  if (existing) {
    await db
      .update(settings)
      .set({ value, updatedAt: now })
      .where(keyFilter(key));
    return;
  }

  const scope = getPrivateDataScope();
  await db.insert(settings).values({
    tenantId: scope.tenantId,
    userId: scope.userId,
    key,
    value,
    createdAt: now,
    updatedAt: now,
  });
}

/** Whether the signed-in (or scheduled-for) user has this job switched on. */
export async function isAutomationEnabled(
  kind: AutomationKind,
): Promise<boolean> {
  const value = await readPrivateSetting(AUTOMATION_SETTING_KEYS[kind]);
  return value === null ? ON_WITHOUT_ROW[kind] : value !== OFF;
}

export async function getAutomationSwitches(): Promise<AutomationSwitches> {
  const [dailySearch, gmailAutoSync, gmailAlerts, autoApply] = await Promise.all([
    isAutomationEnabled("dailySearch"),
    isAutomationEnabled("gmailAutoSync"),
    isAutomationEnabled("gmailAlerts"),
    isAutomationEnabled("autoApply"),
  ]);
  return { dailySearch, gmailAutoSync, gmailAlerts, autoApply };
}

export async function setAutomationEnabled(
  kind: AutomationKind,
  enabled: boolean,
): Promise<void> {
  await writePrivateSetting(AUTOMATION_SETTING_KEYS[kind], enabled ? ON : OFF);
}
