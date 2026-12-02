import { and, gte, isNotNull } from "drizzle-orm";
import { db, schema } from "../db/index";
import { privateDataScopeFilter } from "../tenancy/private-scope";

/**
 * Fork-only reads for the repost check and score reuse (pipeline/steps/import-gates.ts,
 * scoring-gates.ts), kept out of upstream's jobs repository.
 */
const { jobs } = schema;

export interface StoredRole {
  id: string;
  employer: string;
  title: string;
  location: string | null;
  status: string;
  discoveredAt: string;
}

export interface ScoredRole {
  id: string;
  employer: string;
  title: string;
  location: string | null;
  jobDescription: string | null;
  suitabilityScore: number;
  suitabilityReason: string | null;
}

/** Jobs discovered at or after `sinceIso` (an ISO timestamp). */
export async function listRolesSince(sinceIso: string): Promise<StoredRole[]> {
  return db
    .select({
      id: jobs.id,
      employer: jobs.employer,
      title: jobs.title,
      location: jobs.location,
      status: jobs.status,
      discoveredAt: jobs.discoveredAt,
    })
    .from(jobs)
    .where(and(privateDataScopeFilter(jobs), gte(jobs.discoveredAt, sinceIso)));
}

/** Scored jobs discovered at or after `sinceIso`, with what score reuse compares. */
export async function listScoredSince(sinceIso: string): Promise<ScoredRole[]> {
  const rows = await db
    .select({
      id: jobs.id,
      employer: jobs.employer,
      title: jobs.title,
      location: jobs.location,
      jobDescription: jobs.jobDescription,
      suitabilityScore: jobs.suitabilityScore,
      suitabilityReason: jobs.suitabilityReason,
    })
    .from(jobs)
    .where(
      and(
        privateDataScopeFilter(jobs),
        gte(jobs.discoveredAt, sinceIso),
        isNotNull(jobs.suitabilityScore),
      ),
    );
  return rows as ScoredRole[];
}
