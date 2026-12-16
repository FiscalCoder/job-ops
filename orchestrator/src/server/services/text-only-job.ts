import { randomUUID } from "node:crypto";
import * as jobsRepo from "@server/repositories/jobs";
import { transitionStage } from "@server/services/applicationTracking";

/**
 * A job added from text alone (an email, a LinkedIn message): no link to open. Its stand-in
 * address isn't a web page, so nothing (autopilot, the closed-job check) ever opens it. You apply
 * by email yourself, so it is Applied as soon as its resume is tailored; Gmail tracking takes it from there.
 */
const PREFIX = "urn:jobops:text:";

export const textOnlyJobUrl = (): string => `${PREFIX}${randomUUID()}`;

export const isTextOnlyJobUrl = (url: string | null | undefined): boolean =>
  Boolean(url?.startsWith(PREFIX));

export async function markTextOnlyApplied(jobId: string): Promise<void> {
  const at = new Date();
  transitionStage(jobId, "applied", Math.floor(at.getTime() / 1000), {
    eventLabel: "Applied (by email, added from text)",
    actor: "system",
  });
  await jobsRepo.updateJob(jobId, {
    status: "applied",
    appliedAt: at.toISOString(),
  });
}
