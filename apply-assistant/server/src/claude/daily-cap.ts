import { currentAiContext } from "./ai-context.js";
import type { MessagesApi } from "./answerer.js";

/**
 * Stops a user's Claude calls once they've used `limit` tokens today (UTC); 0 means no cap.
 * Past it, `overflow` (their ChatGPT login) answers what it can.
 */

export class ClaudeDailyLimitError extends Error {
  constructor(limit: number, cause?: unknown) {
    super(
      `Daily Claude limit reached (${limit.toLocaleString("en-US")} tokens); it resets at midnight UTC. Raise APPLY_DAILY_CLAUDE_TOKENS to allow more.`,
      { cause },
    );
    this.name = "ClaudeDailyLimitError";
  }
}

/**
 * One application's Claude tokens over a day: a normal long form uses 30,000 to 130,000. Far above
 * that, so only a stuck one meets it: at 250,000 a form was sent with its written answers blank.
 */
export const JOB_TOKEN_BUDGET = 1_000_000;
const JOB_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Claude was asked for this application so recently: it's being filled now. */
const RUNNING_MS = 30 * 60 * 1000;

/** "budget" in the message is what stops the extension from asking Claude again in this run. */
export class ClaudeJobBudgetError extends Error {
  constructor() {
    super(
      `Claude has used this application's budget (${JOB_TOKEN_BUDGET.toLocaleString("en-US")} tokens in 24 hours)`,
    );
    this.name = "ClaudeJobBudgetError";
  }
}

/** Stops one stuck application from using up Claude for the others. */
export function jobTokenCap(
  inner: MessagesApi,
  usedByJobSince: (jobId: string, iso: string) => number,
  now: () => Date = () => new Date(),
): MessagesApi {
  return {
    async create(params) {
      const { jobId } = currentAiContext();
      const since = new Date(now().getTime() - JOB_WINDOW_MS).toISOString();
      if (jobId && usedByJobSince(jobId, since) >= JOB_TOKEN_BUDGET)
        throw new ClaudeJobBudgetError();
      return inner.create(params);
    },
  };
}

/** Past the day's limit no application is started, but one that's running is finished. */
export function dailyTokenCap(
  inner: MessagesApi,
  usedSince: (iso: string) => number,
  /** A number, or read per call (see daily-limit.ts). */
  limit: number | (() => Promise<number>),
  now: () => Date = () => new Date(),
  overflow: MessagesApi | null = null,
  usedByJobSince: (jobId: string, iso: string) => number = () => 0,
): MessagesApi {
  if (typeof limit === "number" && limit <= 0) return inner;
  return {
    async create(params) {
      const cap = typeof limit === "number" ? limit : await limit();
      if (cap <= 0) return inner.create(params);
      const midnight = `${now().toISOString().slice(0, 10)}T00:00:00.000Z`;
      if (usedSince(midnight) < cap) return inner.create(params);
      const { jobId } = currentAiContext();
      const lately = new Date(now().getTime() - RUNNING_MS).toISOString();
      if (jobId && usedByJobSince(jobId, lately) > 0) return inner.create(params);
      if (!overflow) throw new ClaudeDailyLimitError(cap);
      try {
        return await overflow.create(params);
      } catch (error) {
        throw new ClaudeDailyLimitError(cap, error);
      }
    },
  };
}
