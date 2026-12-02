import type { StoredRole } from "@server/repositories/job-roles";
import { mayBeSameJob } from "@shared/job-matching-guards.js";
import { companyRoleKey } from "@shared/role-key.js";
import type { CreateJobInput } from "@shared/types";

/**
 * Fork: a role you already have, posted again under a new link (a LinkedIn/Naukri repost, or
 * the same role on another board), is dropped before import so it isn't scored a second time.
 * A repost of an expired job is let through: the role is live again.
 *
 * The text must match as well: big employers post different openings under one title ("Software
 * Engineer" at Cisco). Of 1,054 stored jobs the company and title alone called reposts, 191
 * were mostly different text and 20 of those scored 70+ (2026-12-02). Text too short to
 * compare is let through: a duplicate costs one score, a wrong match hides a job.
 */
export const REPOST_WINDOW_DAYS = 60;

/** Share of the shorter text's three-word phrases found in the other. */
const SAME_TEXT = 0.8;
/** Fewer phrases than this (a search excerpt, no description) can't be compared. */
const MIN_PHRASES = 40;

function phrasesOf(text: string | null | undefined): Set<string> {
  const words = (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim()
    .split(" ");
  return new Set(words.slice(2).map((_, i) => words.slice(i, i + 3).join(" ")));
}

export function sameText(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const [short, long] = [phrasesOf(a), phrasesOf(b)].sort(
    (x, y) => x.size - y.size,
  ) as [Set<string>, Set<string>];
  if (short.size < MIN_PHRASES) return false;
  const shared = [...short].filter((phrase) => long.has(phrase)).length;
  return shared / short.size >= SAME_TEXT;
}

/** A `discovered_at` cutoff in SQLite's own format ("YYYY-MM-DD HH:MM:SS"). */
export const sqliteTime = (ms: number) =>
  new Date(ms).toISOString().replace("T", " ").slice(0, 19);

/** Each discovered job's stored roles with the same company, title, level and place. */
export function repostCandidates(
  incoming: readonly CreateJobInput[],
  stored: readonly StoredRole[],
): Map<CreateJobInput, StoredRole[]> {
  const byRole = new Map<string, StoredRole[]>();
  for (const role of stored) {
    if (role.status === "expired") continue;
    const key = companyRoleKey(role);
    byRole.set(key, [...(byRole.get(key) ?? []), role]);
  }
  return new Map(
    incoming.map((job) => [
      job,
      (byRole.get(companyRoleKey(job)) ?? []).filter((role) =>
        mayBeSameJob(job, {
          ...job,
          title: role.title,
          location: role.location ?? undefined,
        }),
      ),
    ]),
  );
}

/** `textOf`: the stored roles' descriptions by id. */
export function dropReposts(
  incoming: CreateJobInput[],
  candidates: ReadonlyMap<CreateJobInput, readonly StoredRole[]>,
  textOf: ReadonlyMap<string, string>,
): { jobs: CreateJobInput[]; reposts: number } {
  const jobs = incoming.filter(
    (job) =>
      !(candidates.get(job) ?? []).some((role) =>
        sameText(job.jobDescription, textOf.get(role.id)),
      ),
  );
  return { jobs, reposts: incoming.length - jobs.length };
}
