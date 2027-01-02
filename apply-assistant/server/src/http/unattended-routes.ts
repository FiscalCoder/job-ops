import { type Response, Router } from "express";
import { z } from "zod";
import type { JobOpsApi } from "../jobops/client.js";
import { resumeFacts } from "../plan/resume-facts.js";
import { ATTEMPT_STATUSES, type AttemptsRepo } from "../store/attempts-repo.js";
import type { SiteAccountsRepo } from "../store/site-accounts-repo.js";
import type { SiteLoginsRepo } from "../store/site-logins-repo.js";
import type { TraceRecord } from "../store/trace-store.js";
import { type AuthedRequest, sendJobOpsFailure } from "./auth.js";
import { sendError, sendOk } from "./envelope.js";

/**
 * Autopilot without you: the account a site wants, the code it emailed, and what became of each
 * application. Passwords and codes are never written to the trace.
 */

const host = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
  .max(200)
  // Never an account of yours elsewhere: job boards and mail aren't application sites.
  .refine((h) => !/(^|\.)(linkedin|indeed|naukri|glassdoor|google|microsoftonline|live|facebook)\.(com|co\.in|in)$/.test(h));
const accountBody = z.object({ host });
const loginBody = z.object({
  host,
  cookies: z
    .array(
      z.object({
        name: z.string().max(500),
        value: z.string().max(10_000),
        domain: z.string().min(1).max(300),
        path: z.string().startsWith("/").max(1_000),
        secure: z.boolean(),
        httpOnly: z.boolean(),
        hostOnly: z.boolean(),
        sameSite: z.enum(["no_restriction", "lax", "strict", "unspecified"]),
        expirationDate: z.number().positive().optional(),
      }),
    )
    .min(1)
    .max(200),
  until: z.string().datetime().nullable(),
// Only the site's own cookies, whatever was sent.
}).refine((b) => b.cookies.every((c) => `.${c.domain}`.endsWith(`.${b.host}`)));
/** older: no new email came; an older one's confirmation link, if it was never opened. */
const codeBody = z.object({ host, since: z.string().datetime(), older: z.boolean().default(false) });
const attemptBody = z.object({
  runId: z.string().min(1).max(100),
  status: z.enum(ATTEMPT_STATUSES),
  reason: z.string().trim().max(500).default(""),
});

export function createUnattendedRoutes(deps: {
  readonly jobOps: JobOpsApi;
  readonly accounts: SiteAccountsRepo;
  readonly logins: SiteLoginsRepo;
  /** Where you live and your name, from your saved answers: some sites ask for them to sign up. */
  readonly you: () => { readonly country: string | null; readonly firstName: string | null; readonly lastName: string | null };
  readonly attempts: AttemptsRepo;
  readonly trace: TraceRecord;
}) {
  const router = Router();
  const { jobOps, accounts, logins, attempts, trace } = deps;
  const bad = (res: Response, why: string) => sendError(res, 400, "INVALID_REQUEST", why);
  const tokenOf = (req: AuthedRequest) => req.jobOpsToken ?? "";

  router.post("/jobs/:jobId/account", async (req: AuthedRequest, res: Response) => {
    const body = accountBody.safeParse(req.body);
    if (!body.success) return bad(res, "Not a site to have an account on");
    try {
      const { email, phone } = resumeFacts(await jobOps.getDesignResume(tokenOf(req)));
      if (!email) return sendError(res, 409, "NO_EMAIL", "Your resume has no email address");
      const account = accounts.forSite(body.data.host, email);
      trace({
        jobId: String(req.params.jobId),
        kind: "account",
        message: `${account.ready ? "Your saved" : "A new"} account for ${account.host}`,
        data: { host: account.host, ready: account.ready },
      });
      return sendOk(res, { ...account, ...deps.you(), phone });
    } catch (error) {
      return sendJobOpsFailure(res, error);
    }
  });

  router.post("/jobs/:jobId/account/ready", (req: AuthedRequest, res: Response) => {
    const body = accountBody.safeParse(req.body);
    if (!body.success || !accounts.markReady(body.data.host))
      return sendError(res, 404, "NOT_FOUND", "No account for this site");
    return sendOk(res, { host: body.data.host, ready: true });
  });

  router.post("/jobs/:jobId/account/renew", (req: AuthedRequest, res: Response) => {
    const body = accountBody.safeParse(req.body);
    const account = body.success ? accounts.renew(body.data.host) : null;
    if (!account) return sendError(res, 404, "NOT_FOUND", "No account for this site");
    trace({
      jobId: String(req.params.jobId),
      kind: "account",
      message: `A new password for ${account.host}, set through its "Forgot your password?"`,
      data: { host: account.host },
    });
    return sendOk(res, account);
  });

  router.post("/jobs/:jobId/verification", async (req: AuthedRequest, res: Response) => {
    const body = codeBody.safeParse(req.body);
    if (!body.success) return bad(res, "Which site, and since when?");
    if (!jobOps.findVerification)
      return sendError(res, 503, "NO_MAIL", "Job Ops can't read your mail here");
    const jobId = String(req.params.jobId);
    try {
      const { employer } = await jobOps.getJob(tokenOf(req), jobId);
      const opened = accounts.openedLinks(body.data.host);
      const found = await jobOps.findVerification(tokenOf(req), { ...body.data, employer, opened });
      // Given out once: it's opened now, and never taken from an older email again.
      if (found.link) accounts.linkOpened(body.data.host, found.link);
      if (found.code || found.link)
        trace({
          jobId,
          kind: "verification",
          message: `${body.data.host} emailed a ${found.code ? "code" : "confirmation link"}: found it`,
        });
      return sendOk(res, found);
    } catch (error) {
      return sendJobOpsFailure(res, error);
    }
  });

  router.get("/attempts", (_req, res) => sendOk(res, attempts.list()));

  router.get("/site-accounts", (_req, res) => sendOk(res, accounts.list()));

  router.get("/site-logins", (_req, res) => sendOk(res, logins.list()));

  router.post("/site-logins", (req: AuthedRequest, res: Response) => {
    const body = loginBody.safeParse(req.body);
    if (!body.success) return bad(res, "This site's sign-in can't be shared");
    logins.save(body.data.host, body.data.cookies, body.data.until);
    return sendOk(res, { host: body.data.host });
  });

  /** For the server's own browser, before a run. */
  router.get("/site-logins/cookies", (_req, res) => {
    res.set("cache-control", "no-store");
    return sendOk(res, logins.withCookies());
  });

  router.delete("/site-logins/:host", (req: AuthedRequest, res: Response) => {
    if (!logins.remove(String(req.params.host)))
      return sendError(res, 404, "NOT_FOUND", "No sign-in shared for this site");
    return sendOk(res, { host: req.params.host });
  });

  router.post("/jobs/:jobId/attempt", (req: AuthedRequest, res: Response) => {
    const body = attemptBody.safeParse(req.body);
    if (!body.success) return bad(res, "Invalid attempt");
    const jobId = String(req.params.jobId);
    if (!attempts.save({ jobId, ...body.data }))
      return sendError(res, 409, "MAYBE_SENT", "This application may already have been sent");
    trace({
      jobId,
      runId: body.data.runId,
      kind: "attempt",
      message: `Unattended: ${body.data.status}${body.data.reason ? ` (${body.data.reason})` : ""}`,
      data: { status: body.data.status, reason: body.data.reason },
    });
    return sendOk(res, { jobId, status: body.data.status });
  });

  router.delete("/jobs/:jobId/attempt", (req: AuthedRequest, res: Response) => {
    const jobId = String(req.params.jobId);
    if (!attempts.clearHeld(jobId))
      return sendError(res, 404, "NOT_FOUND", "Nothing held for this job");
    return sendOk(res, { jobId });
  });

  return router;
}
