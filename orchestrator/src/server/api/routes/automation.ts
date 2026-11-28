import { badRequest } from "@infra/errors";
import { asyncRoute, fail, ok } from "@infra/http";
import { isDemoMode, sendDemoBlocked } from "@server/config/demo";
import { setAutomationEnabled } from "@server/services/automation/automation-settings";
import { getAutomationStatus } from "@server/services/automation/automation-status";
import { type Request, type Response, Router } from "express";
import { z } from "zod";

/**
 * Fork: each signed-in user switches their own scheduled jobs (daily search,
 * Gmail sync) on or off. Acts only on the caller's own settings.
 */
export const automationRouter = Router();

const updateSchema = z
  .object({
    dailySearch: z.boolean().optional(),
    gmailAutoSync: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) => body.dailySearch !== undefined || body.gmailAutoSync !== undefined,
    { message: "Nothing to change" },
  );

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
    const { dailySearch, gmailAutoSync } = parsed.data;
    if (dailySearch !== undefined) {
      await setAutomationEnabled("dailySearch", dailySearch);
    }
    if (gmailAutoSync !== undefined) {
      await setAutomationEnabled("gmailAutoSync", gmailAutoSync);
    }
    ok(res, await getAutomationStatus());
  }),
);
