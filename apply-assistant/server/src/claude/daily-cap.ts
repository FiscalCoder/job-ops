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

export function dailyTokenCap(
  inner: MessagesApi,
  usedSince: (iso: string) => number,
  limit: number,
  now: () => Date = () => new Date(),
  overflow: MessagesApi | null = null,
): MessagesApi {
  if (limit <= 0) return inner;
  return {
    async create(params) {
      const midnight = `${now().toISOString().slice(0, 10)}T00:00:00.000Z`;
      if (usedSince(midnight) < limit) return inner.create(params);
      if (!overflow) throw new ClaudeDailyLimitError(limit);
      try {
        return await overflow.create(params);
      } catch (error) {
        throw new ClaudeDailyLimitError(limit, error);
      }
    },
  };
}
