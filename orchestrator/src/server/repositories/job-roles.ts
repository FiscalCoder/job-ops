import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "../db/index";
import { privateDataScopeFilter } from "../tenancy/private-scope";

/**
 * Fork-only reads for the repost check and score reuse (pipeline/steps/import-gates.ts,
 * scoring-gates.ts), kept out of upstream's jobs repository.
 */
const { jobs } = schema;

export interface StoredRole {
  id: string;
  source: string;
  jobUrl: string;
  applicationLink: string | null;
  datePosted: string | null;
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
      source: jobs.source,
      jobUrl: jobs.jobUrl,
      applicationLink: jobs.applicationLink,
      datePosted: jobs.datePosted,
      employer: jobs.employer,
      title: jobs.title,
      location: jobs.location,
      status: jobs.status,
      discoveredAt: jobs.discoveredAt,
    })
    .from(jobs)
    .where(and(privateDataScopeFilter(jobs), gte(jobs.discoveredAt, sinceIso)));
}

export interface PostingLinks {
  jobUrl: string;
  sourceJobId: string | null;
  datePosted: string;
  /** Left out: the stored one stays. */
  applicationLink?: string;
}

/** Points an open job at its repost. False when it is no longer open (or doesn't exist). */
export async function refreshPosting(
  id: string,
  links: PostingLinks,
): Promise<boolean> {
  const result = await db
    .update(jobs)
    .set({ ...links, updatedAt: new Date().toISOString() })
    .where(
      and(
        privateDataScopeFilter(jobs),
        eq(jobs.id, id),
        inArray(jobs.status, ["discovered", "ready"]),
      ),
    );
  return result.changes > 0;
}

/** Stored descriptions by job id. */
export async function listDescriptions(
  ids: readonly string[],
): Promise<Map<string, string>> {
  const rows: Array<{ id: string; text: string | null }> = [];
  // SQLite limits how many values one query binds.
  for (let at = 0; at < ids.length; at += 500)
    rows.push(
      ...(await db
        .select({ id: jobs.id, text: jobs.jobDescription })
        .from(jobs)
        .where(
          and(
            privateDataScopeFilter(jobs),
            inArray(jobs.id, ids.slice(at, at + 500)),
          ),
        )),
    );
  return new Map(rows.map((row) => [row.id, row.text ?? ""]));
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
