/**
 * Fork-only: per-user on/off switches for the scheduled jobs (the daily
 * search and the Gmail sync). Stored as plain rows in `settings` under keys
 * the settings registry doesn't know, so upstream settings code never sees
 * them. No row means on, which keeps every existing account running.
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
} as const;

export type AutomationKind = keyof typeof AUTOMATION_SETTING_KEYS;
export type AutomationSwitches = Record<AutomationKind, boolean>;

const OFF = "0";
const ON = "1";

function keyFilter(kind: AutomationKind) {
  return and(
    privateDataScopeFilter(settings),
    eq(settings.key, AUTOMATION_SETTING_KEYS[kind]),
  );
}

/** Whether the signed-in (or scheduled-for) user has this job switched on. */
export async function isAutomationEnabled(
  kind: AutomationKind,
): Promise<boolean> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(keyFilter(kind));
  return row?.value !== OFF;
}

export async function getAutomationSwitches(): Promise<AutomationSwitches> {
  const [dailySearch, gmailAutoSync] = await Promise.all([
    isAutomationEnabled("dailySearch"),
    isAutomationEnabled("gmailAutoSync"),
  ]);
  return { dailySearch, gmailAutoSync };
}

export async function setAutomationEnabled(
  kind: AutomationKind,
  enabled: boolean,
): Promise<void> {
  const value = enabled ? ON : OFF;
  const now = new Date().toISOString();
  const [existing] = await db
    .select({ key: settings.key })
    .from(settings)
    .where(keyFilter(kind));

  if (existing) {
    await db
      .update(settings)
      .set({ value, updatedAt: now })
      .where(keyFilter(kind));
    return;
  }

  const scope = getPrivateDataScope();
  await db.insert(settings).values({
    tenantId: scope.tenantId,
    userId: scope.userId,
    key: AUTOMATION_SETTING_KEYS[kind],
    value,
    createdAt: now,
    updatedAt: now,
  });
}
