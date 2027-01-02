import { type Response, Router } from "express";
import { z } from "zod";
import { MAX_NOTE, MAX_SCREENSHOT, MAX_SNAPSHOT } from "../claude/page-map.js";
import { TellRejectedError } from "../claude/tell.js";
import { JobOpsError } from "../jobops/client.js";
import { NotPlannableError, type PlansService } from "../plan/plans-service.js";
import { workdayPageSchema } from "../plan/workday-schema.js";
import { type AuthedRequest, sendJobOpsFailure } from "./auth.js";
import { sendClaudeFailure, sendError, sendOk } from "./envelope.js";

/** The form's trimmed HTML (the extension cuts it to this size). */
const snapshotBody = z.string().min(1).max(MAX_SNAPSHOT);
/** What the page shows (JPEG, base64), with a closer read you asked for. */
const screenshotBody = z.string().min(1).max(MAX_SCREENSHOT);
/** What you told Claude about the page mid-fill. */
const noteBody = z.string().trim().min(2).max(MAX_NOTE);

const tellBody = z.object({
  ref: z.string().min(1).max(200),
  instruction: z.string().trim().min(2).max(500),
  /** The field as the page showed it (Workday, any company's page): no stored form to look it up in. */
  field: z
    .object({
      label: z.string().trim().min(1).max(500),
      type: z
        .enum([
          "text",
          "textarea",
          "file",
          "select",
          "multiselect",
          "hidden",
          "unknown",
        ])
        .catch("text"),
      options: z.array(z.string().trim().min(1).max(300)).max(500),
    })
    .optional(),
});

/** A field whose choices don't include your answer (or you have none): Claude picks what fits you. */
const chooseBody = z.object({
  label: z.string().trim().min(1).max(500),
  wanted: z.string().trim().max(500),
  options: z.array(z.string().trim().min(1).max(300)).min(1).max(300),
});

/** The pick remembered for a question and answer (no list yet, no Claude). */
const rememberedBody = z.object({
  label: z.string().trim().min(1).max(500),
  wanted: z.string().trim().min(1).max(500),
});

/** A field you corrected: its label and what the pick had filled (your answer or the choice). */
const forgetBody = z.object({
  label: z.string().trim().min(1).max(500),
  value: z.string().trim().min(1).max(500),
});

/** A field Claude set on the page to something else than planned. */
const settledValue = z.union([z.string().trim().min(1).max(5_000), z.array(z.string().trim().min(1).max(300)).min(1).max(50)]);
const settledBody = z.object({
  ref: z.string().min(1).max(1_000),
  label: z.string().trim().min(1).max(500),
  planned: z.union([z.string().max(5_000), z.array(z.string().max(300)).max(50)]).nullable(),
  value: settledValue,
});

const searchTermsBody = z.object({
  label: z.string().trim().min(1).max(500),
  wanted: z.string().trim().min(1).max(500),
});

/** Fill plans: one per job with a matched, fetched form, and "Tell agent" for one field. */
export function createPlanRoutes(plans: PlansService) {
  const router = Router();
  const tokenOf = (req: AuthedRequest) => req.jobOpsToken ?? "";

  // Declared before /plans/:jobId so "rebuild" isn't read as a job id.
  router.post("/plans/rebuild", async (req: AuthedRequest, res: Response) => {
    try {
      sendOk(res, await plans.rebuildAll(tokenOf(req)));
    } catch (error) {
      sendJobOpsFailure(res, error);
    }
  });

  /** A list's pick made before for this question and your answer; { value: null } when none. */
  router.post(
    "/plans/:jobId/choose/remembered",
    (req: AuthedRequest, res: Response) => {
      const body = rememberedBody.safeParse(req.body);
      if (!body.success) {
        sendError(res, 400, "INVALID_REQUEST", "The field and your answer are needed");
        return;
      }
      sendOk(res, plans.remembered(body.data));
    },
  );

  /** A field took something else than planned: kept for this job's next visit. */
  router.post("/plans/:jobId/settled", (req: AuthedRequest, res: Response) => {
    const body = settledBody.safeParse(req.body);
    if (!body.success) {
      sendError(res, 400, "INVALID_REQUEST", "The field and what it shows are needed");
      return;
    }
    sendOk(res, plans.settle(String(req.params.jobId), body.data));
  });

  /** You corrected a field a list pick filled: the pick is forgotten, never reused. */
  router.post(
    "/plans/:jobId/choose/forget",
    (req: AuthedRequest, res: Response) => {
      const body = forgetBody.safeParse(req.body);
      if (!body.success) {
        sendError(res, 400, "INVALID_REQUEST", "The field and its value are needed");
        return;
      }
      sendOk(res, plans.forgetPick(String(req.params.jobId), body.data));
    },
  );

  /** Workday: Claude picks the closest of a field's choices to your answer. */
  router.post(
    "/plans/:jobId/choose",
    async (req: AuthedRequest, res: Response) => {
      const body = chooseBody.safeParse(req.body);
      if (!body.success) {
        sendError(
          res,
          400,
          "INVALID_REQUEST",
          "The field and its choices are needed",
        );
        return;
      }
      try {
        sendOk(
          res,
          await plans.choose(tokenOf(req), String(req.params.jobId), body.data),
        );
      } catch (error) {
        if (error instanceof NotPlannableError) {
          sendError(res, 409, "NOT_PLANNABLE", error.message);
          return;
        }
        if (error instanceof TellRejectedError) {
          sendError(res, 422, "NO_ANSWER", error.message);
          return;
        }
        if (error instanceof JobOpsError) {
          sendJobOpsFailure(res, error);
          return;
        }
        sendClaudeFailure(res, error);
      }
    },
  );

  /** Workday: broader words to search a list for when your answer's own words found nothing. */
  router.post(
    "/plans/:jobId/search-terms",
    async (req: AuthedRequest, res: Response) => {
      const body = searchTermsBody.safeParse(req.body);
      if (!body.success) {
        sendError(
          res,
          400,
          "INVALID_REQUEST",
          "The field and your answer are needed",
        );
        return;
      }
      try {
        sendOk(
          res,
          await plans.searchTerms(
            tokenOf(req),
            String(req.params.jobId),
            body.data,
          ),
        );
      } catch (error) {
        if (error instanceof NotPlannableError) {
          sendError(res, 409, "NOT_PLANNABLE", error.message);
          return;
        }
        if (error instanceof JobOpsError) {
          sendJobOpsFailure(res, error);
          return;
        }
        sendClaudeFailure(res, error);
      }
    },
  );

  /** "Tell agent": Claude proposes one field's value from your instruction (nothing is filled). */
  router.post(
    "/plans/:jobId/tell",
    async (req: AuthedRequest, res: Response) => {
      const body = tellBody.safeParse(req.body);
      if (!body.success) {
        sendError(
          res,
          400,
          "INVALID_REQUEST",
          "Say how to answer (a few words), and which field",
        );
        return;
      }
      try {
        sendOk(
          res,
          await plans.tell(
            tokenOf(req),
            String(req.params.jobId),
            body.data.ref,
            body.data.instruction,
            body.data.field,
          ),
        );
      } catch (error) {
        if (error instanceof NotPlannableError) {
          sendError(res, 409, "NOT_PLANNABLE", error.message);
          return;
        }
        if (error instanceof TellRejectedError) {
          sendError(res, 422, "NO_ANSWER", error.message);
          return;
        }
        if (error instanceof JobOpsError) {
          sendJobOpsFailure(res, error);
          return;
        }
        sendClaudeFailure(res, error);
      }
    },
  );

  /** Workday: a plan for the page you're on, from the fields the extension read. */
  router.post(
    "/plans/:jobId/page",
    async (req: AuthedRequest, res: Response) => {
      const page = workdayPageSchema.safeParse(req.body);
      if (!page.success) {
        // Which part was off (e.g. "fields.2.options"), so the run's trail shows it.
        const where = page.error.issues[0]?.path.join(".") ?? "";
        sendError(
          res,
          400,
          "INVALID_REQUEST",
          `The page's fields couldn't be read (${where}); reload the page and try again`,
        );
        return;
      }
      // The form's HTML, for Claude's closer read (a field got stuck, or you asked).
      const snapshot = snapshotBody.safeParse(req.body?.snapshot);
      const screenshot = screenshotBody.safeParse(req.body?.screenshot);
      const note = noteBody.safeParse(req.body?.note);
      try {
        sendOk(
          res,
          await plans.planPage(
            tokenOf(req),
            String(req.params.jobId),
            page.data,
            snapshot.success ? snapshot.data : undefined,
            screenshot.success ? screenshot.data : undefined,
            note.success ? note.data : undefined,
            req.body?.reuse === true,
          ),
        );
      } catch (error) {
        if (error instanceof JobOpsError && error.status === 404) {
          sendError(
            res,
            404,
            "JOB_NOT_FOUND",
            "Job Ops has no job with that id",
          );
          return;
        }
        sendJobOpsFailure(res, error);
      }
    },
  );

  router.get("/plans/:jobId", async (req: AuthedRequest, res: Response) => {
    try {
      sendOk(res, await plans.build(tokenOf(req), String(req.params.jobId)));
    } catch (error) {
      if (error instanceof NotPlannableError) {
        sendError(res, 409, "NOT_PLANNABLE", error.message);
        return;
      }
      if (error instanceof JobOpsError && error.status === 404) {
        sendError(res, 404, "JOB_NOT_FOUND", "Job Ops has no job with that id");
        return;
      }
      sendJobOpsFailure(res, error);
    }
  });

  return router;
}
