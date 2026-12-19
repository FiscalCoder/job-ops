import { currentUser, currentUserToken } from "../store/owner.js";

/**
 * The day's Claude cap for one user, grown with their Claude plans: APPLY_DAILY_CLAUDE_TOKENS is
 * one plan's normal day. It is multiplied by the plans in their account list (Job Ops: each Claude
 * account counted as the share of its week it may use) and doubled while their week is behind its
 * pace, when auto-apply sends extra applications. Read every few minutes; unreadable: the setting.
 */
export type ClaudeRoom = { readonly weight?: number; readonly pace?: { readonly go?: boolean } };

const FRESH_MS = 10 * 60 * 1000;

export function scaledDailyLimit(
  base: number,
  readRoom: (token: string) => Promise<ClaudeRoom>,
  now: () => number = Date.now,
): () => Promise<number> {
  const known = new Map<string, { at: number; limit: number }>();
  return async () => {
    const token = currentUserToken();
    if (!token) return base;
    const user = currentUser();
    const cached = known.get(user);
    if (cached && now() - cached.at < FRESH_MS) return cached.limit;
    let limit = base;
    try {
      const room = await readRoom(token);
      const plans = Math.max(1, room.weight ?? 1);
      limit = Math.round(base * plans * (room.pace?.go ? 2 : 1));
    } catch {
      // Job Ops can't say: the setting alone.
    }
    known.set(user, { at: now(), limit });
    return limit;
  };
}
