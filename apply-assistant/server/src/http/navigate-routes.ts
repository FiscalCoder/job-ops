import { type Response, Router } from "express";
import { z } from "zod";
import type { QuestionAnswerer } from "../claude/answerer.js";
import {
  fitHistory,
  NavigateLimitError,
  type Navigator,
  navigateRequest,
} from "../claude/navigate.js";
import { claudeOff } from "../claude/off.js";
import { traceUsage } from "../claude/usage-trace.js";
import type { JobOpsApi } from "../jobops/client.js";
import { classifyApplyUrl } from "../resolver/greenhouse-url.js";
import type { ApplyTargetsRepo } from "../store/apply-targets-repo.js";
import { currentUser } from "../store/owner.js";
import type { TraceRecord } from "../store/trace-store.js";
import { type AuthedRequest, sendJobOpsFailure } from "./auth.js";
import { sendClaudeFailure, sendError, sendOk } from "./envelope.js";

/**
 * Autopilot (AUTOPILOT_PLAN.md §C, §D): Claude's next step from a job's link to its form, and
 * marking a posting you agreed is closed as expired in Job Ops. Both are per job, so the
 * ownership guard in app.ts covers them.
 */

const expireBody = z.object({ reason: z.string().trim().min(1).max(300) });
const linkBody = z.object({ url: z.string().url().max(2_000) });

/** A Greenhouse, Ashby or Lever posting's address, without tracking parameters; else null. */
function postingLink(raw: string): string | null {
  const kind = classifyApplyUrl(raw).kind;
  if (kind !== "greenhouse-job" && kind !== "posting") return null;
  const url = new URL(raw);
  return `${url.origin}${url.pathname}`;
}

export function createNavigateRoutes(deps: {
  readonly navigator: Navigator | null;
  readonly answerer: QuestionAnswerer | null;
  readonly jobOps: JobOpsApi;
  readonly targets?: ApplyTargetsRepo;
  readonly trace?: TraceRecord;
}) {
  const router = Router();
  const trace = deps.trace ?? (() => {});

  router.post(
    "/plans/:jobId/navigate",
    async (req: AuthedRequest, res: Response) => {
      let body = navigateRequest.safeParse(req.body);
      // Refused: its history cut to fit (lines of 300, the last 12) and read again; else still refused.
      if (!body.success) body = navigateRequest.safeParse(fitHistory(req.body));
      if (!body.success) {
        sendError(res, 400, "INVALID_REQUEST", "A page with its screenshot and outline is needed");
        return;
      }
      const off = deps.navigator
        ? claudeOff(deps.answerer)
        : "Claude isn't set up on the server";
      if (!deps.navigator || off) {
        sendError(res, 503, "CLAUDE_OFF", off ?? "Claude isn't set up on the server");
        return;
      }
      const jobId = String(req.params.jobId);
      try {
        const answer = await deps.navigator.next(
          currentUser(),
          jobId,
          body.data,
          traceUsage(trace, jobId),
        );
        trace({
          jobId,
          kind: "navigate",
          message: `Claude on ${body.data.url.slice(0, 120)}: ${answer.action}${answer.ref ? ` ${answer.ref}` : ""}: ${answer.why}`.slice(0, 500),
          data: {
            url: body.data.url,
            action: answer.action,
            ref: answer.ref,
            why: answer.why,
            cost: answer.cost,
            spent: answer.spent,
            history: body.data.history,
          },
        });
        sendOk(res, answer);
      } catch (error) {
        if (error instanceof NavigateLimitError) {
          sendError(res, 409, "NAVIGATE_LIMIT", error.message);
          return;
        }
        sendClaudeFailure(res, error);
      }
    },
  );

  /** You agreed the posting is closed (or its link is broken): it leaves your queue. */
  router.post("/jobs/:jobId/expire", async (req: AuthedRequest, res: Response) => {
    const body = expireBody.safeParse(req.body);
    if (!body.success) {
      sendError(res, 400, "INVALID_REQUEST", "Why is it closed?");
      return;
    }
    const jobId = String(req.params.jobId);
    try {
      await deps.jobOps.updateJob(req.jobOpsToken ?? "", jobId, { status: "expired" });
      trace({
        jobId,
        kind: "expired",
        message: `Marked expired in Job Ops: ${body.data.reason}`,
        data: { reason: body.data.reason },
      });
      sendOk(res, { jobId, status: "expired" });
    } catch (error) {
      sendJobOpsFailure(res, error);
    }
  });

  /**
   * Autopilot reached the job's form on Greenhouse, Ashby or Lever from a job board's link
   * (startup.jobs): it becomes the job's application link and its lookup starts from it, so
   * the run fills it from that system's own form instead of reading the page generically.
   */
  router.post(
    "/jobs/:jobId/application-link",
    async (req: AuthedRequest, res: Response) => {
      const body = linkBody.safeParse(req.body);
      const link = body.success ? postingLink(body.data.url) : null;
      if (!link) {
        sendError(res, 400, "INVALID_REQUEST", "Not a Greenhouse, Ashby or Lever posting");
        return;
      }
      const jobId = String(req.params.jobId);
      const token = req.jobOpsToken ?? "";
      try {
        const job = await deps.jobOps.getJob(token, jobId);
        if (job.applicationLink === link) {
          sendOk(res, { jobId, status: "unchanged", link });
          return;
        }
        await deps.jobOps.updateJob(token, jobId, { applicationLink: link });
        await deps.jobOps.addNote(token, jobId, {
          title: "Apply link found by autopilot",
          content: `The job's link leads to its application form at ${link}`,
        });
        deps.targets?.remove(jobId);
        trace({
          jobId,
          kind: "application-link",
          message: `Application link saved: ${link}`,
          data: { link, was: job.applicationLink ?? null },
        });
        sendOk(res, { jobId, status: "saved", link });
      } catch (error) {
        sendJobOpsFailure(res, error);
      }
    },
  );

  return router;
}
