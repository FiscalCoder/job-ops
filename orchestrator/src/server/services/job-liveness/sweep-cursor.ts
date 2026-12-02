import { logger } from "@infra/logger";
import { sanitizeUnknown } from "@infra/sanitize";
import {
  readPrivateSetting,
  writePrivateSetting,
} from "@server/services/automation/automation-settings";

/**
 * Where the last closed-job check stopped, so the next one goes on from there. A check takes
 * only so many jobs (maxJobsPerSweep); oldest first, it took the same ones every time and
 * never reached the rest.
 */
const CURSOR_KEY = "livenessSweepCursor";

interface Positioned {
  readonly id: string;
  readonly discoveredAt: string;
}

const positionOf = (job: Positioned) => `${job.discoveredAt}|${job.id}`;

/** The jobs oldest first, starting after `cursor` and wrapping round. */
export function fromCursor<T extends Positioned>(
  jobs: readonly T[],
  cursor: string | null,
): T[] {
  const sorted = [...jobs].sort((a, b) =>
    positionOf(a).localeCompare(positionOf(b)),
  );
  const at = cursor
    ? sorted.findIndex((job) => positionOf(job).localeCompare(cursor) > 0)
    : 0;
  return at <= 0 ? sorted : [...sorted.slice(at), ...sorted.slice(0, at)];
}

export async function readCursor(): Promise<string | null> {
  try {
    return await readPrivateSetting(CURSOR_KEY);
  } catch (error) {
    logger.warn("Couldn't read where the last closed-job check stopped", {
      error: sanitizeUnknown(error),
    });
    return null;
  }
}

export async function saveCursor(last: Positioned | undefined): Promise<void> {
  if (!last) return;
  try {
    await writePrivateSetting(CURSOR_KEY, positionOf(last));
  } catch (error) {
    logger.warn("Couldn't save where the closed-job check stopped", {
      error: sanitizeUnknown(error),
    });
  }
}
