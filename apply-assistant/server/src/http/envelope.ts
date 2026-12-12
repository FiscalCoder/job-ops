import type { Response } from "express";
import { claudeFailureMessage } from "../claude/subscription.js";

/** Same envelope shape as Job Ops: { ok, data } on success, { ok, error } on failure. */
export function sendOk<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ ok: true, data });
}

export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  res.status(status).json({
    ok: false,
    error: { code, message, ...(details ? { details } : {}) },
  });
}

/** A failed Claude call. 503, never 502: Cloudflare replaces a 502's body, losing the reason. */
export function sendClaudeFailure(res: Response, error: unknown): void {
  sendError(res, 503, "CLAUDE_FAILED", claudeFailureMessage(error));
}
