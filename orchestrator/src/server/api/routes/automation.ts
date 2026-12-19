import { badRequest, conflict } from "@infra/errors";
import { asyncRoute, fail, ok } from "@infra/http";
import { isDemoMode, sendDemoBlocked } from "@server/config/demo";
import { setAutomationEnabled } from "@server/services/automation/automation-settings";
import {
  connectedGmailAccountKey,
  getAutomationStatus,
} from "@server/services/automation/automation-status";
import { topUpReady } from "@server/services/automation/top-up";
import { runGmailAlerts } from "@server/services/post-application/ingestion/gmail-alerts";
import { type Request, type Response, Router } from "express";
import { z } from "zod";

/**
 * Fork: each signed-in user switches their own scheduled jobs (daily search,
 * Gmail sync, Gmail phone alerts) on or off. Acts only on the caller's own
 * settings and Gmail.
 */
export const automationRouter = Router();

const updateSchema = z
  .object({
    dailySearch: z.boolean().optional(),
    gmailAutoSync: z.boolean().optional(),
    gmailAlerts: z.boolean().optional(),
    autoApply: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "Nothing to change",
  });

automationRouter.get(
  "/",
  asyncRoute(async (_req: Request, res: Response) => {
    ok(res, await getAutomationStatus());
  }),
);

automationRouter.patch(
  "/",
  asyncRoute(async (req: Request, res: Response) => {
    if (isDemoMode()) {
      sendDemoBlocked(res, "Automatic runs can't be changed in the demo.", {
        route: "PATCH /api/automation",
      });
      return;
    }
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, badRequest(parsed.error.issues[0]?.message ?? "Invalid body"));
      return;
    }
    const { dailySearch, gmailAutoSync, gmailAlerts, autoApply } = parsed.data;
    if (dailySearch !== undefined) {
      await setAutomationEnabled("dailySearch", dailySearch);
    }
    if (gmailAutoSync !== undefined) {
      await setAutomationEnabled("gmailAutoSync", gmailAutoSync);
    }
    if (gmailAlerts !== undefined) {
      await setAutomationEnabled("gmailAlerts", gmailAlerts);
    }
    if (autoApply !== undefined) {
      await setAutomationEnabled("autoApply", autoApply);
    }
    ok(res, await getAutomationStatus());
  }),
);

/** Run the caller's Gmail alert check now instead of waiting for the hour. */
automationRouter.post(
  "/gmail-alerts/check",
  asyncRoute(async (_req: Request, res: Response) => {
    if (isDemoMode()) {
      sendDemoBlocked(res, "Gmail alerts don't run in the demo.", {
        route: "POST /api/automation/gmail-alerts/check",
      });
      return;
    }
    const accountKey = await connectedGmailAccountKey();
    if (!accountKey) {
      fail(res, conflict("Connect Gmail in the Tracking Inbox first."));
      return;
    }
    const run = await runGmailAlerts(accountKey);
    if (!run) {
      fail(
        res,
        conflict("Gmail alerts are off, or the server has no ntfy set up."),
      );
      return;
    }
    ok(res, run);
  }),
);

const topUpSchema = z
  .object({
    count: z.number().int().min(1).max(20).default(10),
    minScore: z.number().min(0).max(100),
  })
  .strict();

/** Auto-apply found no ready job left: tailor the best few waiting in discovered now. */
automationRouter.post(
  "/top-up",
  asyncRoute(async (req: Request, res: Response) => {
    if (isDemoMode()) {
      sendDemoBlocked(res, "Nothing is tailored in the demo.", {
        route: "POST /api/automation/top-up",
      });
      return;
    }
    const parsed = topUpSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, badRequest(parsed.error.issues[0]?.message ?? "Invalid body"));
      return;
    }
    ok(res, await topUpReady(parsed.data));
  }),
);
