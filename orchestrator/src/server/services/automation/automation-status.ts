/**
 * Fork-only: what the Settings → Automatic runs card shows for the signed-in
 * user: their two switches plus what the server is set up to run.
 */

import { db, schema } from "@server/db/index";
import { getDailySearchConfig } from "@server/services/daily-search/scheduler";
import { getGmailAutoSyncMinutes } from "@server/services/post-application/ingestion/gmail-auto-sync";
import { privateDataScopeFilter } from "@server/tenancy/private-scope";
import { and, eq, ne } from "drizzle-orm";
import { getAutomationSwitches } from "./automation-settings";

const { pipelineSearchPresets, postApplicationIntegrations } = schema;

export interface AutomationStatus {
  dailySearch: {
    enabled: boolean;
    /** The saved search the server runs; null when the server runs none. */
    presetName: string | null;
    /** Whether this user has a saved search with that name. */
    hasPreset: boolean;
    /** UTC hours it runs at, earliest first. */
    hoursUtc: number[];
  };
  gmailAutoSync: {
    enabled: boolean;
    /** Minutes between syncs; null when the server has the sync turned off. */
    everyMinutes: number | null;
    /** Whether this user has Gmail connected. */
    connected: boolean;
  };
}

async function hasSavedSearch(name: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pipelineSearchPresets.id })
    .from(pipelineSearchPresets)
    .where(
      and(
        privateDataScopeFilter(pipelineSearchPresets),
        eq(pipelineSearchPresets.name, name),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function hasGmailConnected(): Promise<boolean> {
  const [row] = await db
    .select({ accountKey: postApplicationIntegrations.accountKey })
    .from(postApplicationIntegrations)
    .where(
      and(
        privateDataScopeFilter(postApplicationIntegrations),
        eq(postApplicationIntegrations.provider, "gmail"),
        ne(postApplicationIntegrations.status, "disconnected"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function getAutomationStatus(): Promise<AutomationStatus> {
  const { presetName, hours } = getDailySearchConfig();
  const [switches, hasPreset, connected] = await Promise.all([
    getAutomationSwitches(),
    presetName ? hasSavedSearch(presetName) : Promise.resolve(false),
    hasGmailConnected(),
  ]);
  return {
    dailySearch: {
      enabled: switches.dailySearch,
      presetName,
      hasPreset,
      hoursUtc: presetName ? hours : [],
    },
    gmailAutoSync: {
      enabled: switches.gmailAutoSync,
      everyMinutes: getGmailAutoSyncMinutes(),
      connected,
    },
  };
}
