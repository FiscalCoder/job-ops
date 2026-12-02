/**
 * Fork-only: syncs every connected Gmail account on a timer so the tracking
 * inbox stays current without pressing "Sync", then sends phone alerts for the
 * users who turned them on (both switched in Settings → Automatic runs), and
 * the owner's interviews to Intast.
 */

import { logger } from "@infra/logger";
import { runWithRequestContext } from "@infra/request-context";
import { sanitizeUnknown } from "@infra/sanitize";
import { isDemoMode } from "@server/config/demo";
import { db, schema } from "@server/db/index";
import { isAutomationEnabled } from "@server/services/automation/automation-settings";
import { and, eq, ne } from "drizzle-orm";
import { executePostApplicationProviderAction } from "../providers/service";
import { runGmailAlerts } from "./gmail-alerts";
import { pushInterviews } from "./intast-push";

const { postApplicationIntegrations } = schema;

const DEFAULT_INTERVAL_MINUTES = 60;
// A short window keeps each run cheap; already-seen messages are skipped anyway.
const AUTO_SYNC_SEARCH_DAYS = 3;

export interface GmailAccountScope {
  tenantId: string;
  userId: string | null;
  accountKey: string;
}

async function listGmailAccounts(): Promise<GmailAccountScope[]> {
  return db
    .select({
      tenantId: postApplicationIntegrations.tenantId,
      userId: postApplicationIntegrations.userId,
      accountKey: postApplicationIntegrations.accountKey,
    })
    .from(postApplicationIntegrations)
    .where(
      and(
        eq(postApplicationIntegrations.provider, "gmail"),
        ne(postApplicationIntegrations.status, "disconnected"),
      ),
    );
}

async function inScope(
  account: GmailAccountScope,
  failure: string,
  work: () => Promise<unknown>,
): Promise<void> {
  try {
    await runWithRequestContext(
      { tenantId: account.tenantId, userId: account.userId ?? undefined },
      work,
    );
  } catch (error) {
    logger.warn(failure, {
      tenantId: account.tenantId,
      accountKey: account.accountKey,
      error: sanitizeUnknown(error),
    });
  }
}

/**
 * Sync each account in its own tenant/user scope, then send its phone alerts;
 * one failure doesn't stop the rest. Accounts whose owner switched the sync
 * off skip the sync (alerts check their own switch).
 */
export async function syncGmailAccounts(
  accounts: readonly GmailAccountScope[],
  isEnabled: () => Promise<boolean> = () =>
    isAutomationEnabled("gmailAutoSync"),
  sendAlerts: (accountKey: string) => Promise<unknown> = runGmailAlerts,
  sendInterviews: () => Promise<unknown> = pushInterviews,
): Promise<void> {
  for (const account of accounts) {
    await inScope(account, "Scheduled Gmail sync failed", async () => {
      if (!(await isEnabled())) return;
      await executePostApplicationProviderAction({
        provider: "gmail",
        action: "sync",
        accountKey: account.accountKey,
        syncPayload: { searchDays: AUTO_SYNC_SEARCH_DAYS },
        initiatedBy: null,
      });
    });
    await inScope(account, "Gmail alerts failed", () =>
      sendAlerts(account.accountKey),
    );
    await inScope(account, "Intast interview push failed", () =>
      sendInterviews(),
    );
  }
}

let running = false;

async function runScheduledSync(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await syncGmailAccounts(await listGmailAccounts());
  } catch (error) {
    logger.warn("Scheduled Gmail sync could not list accounts", {
      error: sanitizeUnknown(error),
    });
  } finally {
    running = false;
  }
}

/** Minutes between syncs, or null when the server has the sync turned off. */
export function getGmailAutoSyncMinutes(
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const parsed = Number.parseInt(env.GMAIL_AUTO_SYNC_MINUTES ?? "", 10);
  const minutes = Number.isNaN(parsed) ? DEFAULT_INTERVAL_MINUTES : parsed;
  return minutes > 0 && !isDemoMode() ? minutes : null;
}

/** Start the periodic sync. GMAIL_AUTO_SYNC_MINUTES=0 turns it off. */
export function initializeGmailAutoSync(): void {
  const minutes = getGmailAutoSyncMinutes();
  if (minutes === null) {
    logger.info("Scheduled Gmail sync is disabled");
    return;
  }
  setInterval(() => void runScheduledSync(), minutes * 60 * 1000);
  logger.info("Scheduled Gmail sync started", { everyMinutes: minutes });
}
