import { ApiError, type ApplyClient } from "../lib/api";
import type { PlanEntry } from "./supervisor";

/**
 * The plan made from the system's stored form (Greenhouse, Ashby, Lever), or why there is none:
 * the server has no form to plan from yet (a job matched only just now, its form not fetched).
 * Such a run read nothing and was held as "The form couldn't be opened or read" (Ashby,
 * 2027-01-01); it now reads the page's own form instead. Any other failure is thrown as before.
 */
export async function storedPlan(
  client: Pick<ApplyClient, "plan">,
  jobId: string,
): Promise<{ entries: PlanEntry[] } | { missing: string }> {
  try {
    const { entries } = (await client.plan(jobId)) as { entries: PlanEntry[] };
    return { entries };
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.code === "NOT_PLANNABLE")
      return { missing: error.message };
    throw error;
  }
}
