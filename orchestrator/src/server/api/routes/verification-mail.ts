import { badRequest, serviceUnavailable, tooManyRequests } from "@infra/errors";
import { asyncRoute, fail, ok } from "@infra/http";
import { logger } from "@infra/logger";
import { getCliAuthScope } from "@server/services/llm/subscription-auth/scope";
import { gmailAccessToken } from "@server/services/post-application/ingestion/gmail-alerts";
import { findVerification } from "@server/services/post-application/ingestion/verification-mail";
import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { createScopeRateLimiter, toRetryAfterSeconds } from "./llm-auth-guards";

/**
 * Fork: the code or link an application site just emailed the caller, for the
 * apply-assistant. Only mail from the last few minutes, only from that site.
 */
export const verificationMailRouter = Router();

const MAX_AGE_MS = 15 * 60_000;
/** An unopened "confirm your account" link from before still works. */
const OLDER_LINK_MS = 7 * 24 * 60 * 60_000;
const limiter = createScopeRateLimiter({ limit: 30, windowMs: 60_000 });

const bodySchema = z.object({
  host: z.string().trim().min(3).max(200),
  employer: z.string().trim().max(200),
  since: z.string().datetime(),
  accountKey: z.string().trim().min(1).max(200).default("default"),
  older: z.boolean().default(false),
  opened: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(100).default([]),
});

verificationMailRouter.post(
  "/",
  asyncRoute(async (req: Request, res: Response) => {
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      fail(res, badRequest(parsed.error.message));
      return;
    }
    const retryAfterMs = limiter.hit(getCliAuthScope().scopeKey);
    if (retryAfterMs !== null) {
      res.setHeader("Retry-After", String(toRetryAfterSeconds(retryAfterMs)));
      fail(res, tooManyRequests("Too many mail checks; slow down."));
      return;
    }
    const { host, employer, since, accountKey, older, opened } = parsed.data;
    const from = new Date(
      older
        ? Date.now() - OLDER_LINK_MS
        : Math.max(new Date(since).getTime(), Date.now() - MAX_AGE_MS),
    );
    try {
      const token = await gmailAccessToken(accountKey);
      const found = await findVerification(token, { host, employer }, from, {
        older,
        opened,
      });
      // The code itself is never logged.
      logger.info("Verification mail checked", { host, found: found !== null });
      ok(res, found ?? { code: null, link: null });
    } catch (error) {
      logger.warn("Verification mail check failed", { host, error });
      fail(res, serviceUnavailable("Couldn't read Gmail for the code."));
    }
  }),
);
