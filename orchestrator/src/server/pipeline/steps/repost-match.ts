import type { PostingLinks, StoredRole } from "@server/repositories/job-roles";
import { mayBeSameJob } from "@shared/job-matching-guards.js";
import { companyRoleKey } from "@shared/role-key.js";
import type { CreateJobInput } from "@shared/types";

/**
 * Fork: a role you already have, posted again under a new link (a LinkedIn/Naukri repost, or
 * the same role on another board), is dropped before import so it isn't scored a second time.
 * A repost of an expired job is let through: the role is live again. A newer repost of an open
 * job gives it its link and posting date (`linkRefreshes`).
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
): {
  jobs: CreateJobInput[];
  reposts: number;
  matches: Array<{ job: CreateJobInput; roles: StoredRole[] }>;
} {
  const checked = incoming.map((job) => ({
    job,
    roles: (candidates.get(job) ?? []).filter((role) =>
      sameText(job.jobDescription, textOf.get(role.id)),
    ),
  }));
  const matches = checked.filter(({ roles }) => roles.length > 0);
  return {
    jobs: checked.filter(({ roles }) => !roles.length).map(({ job }) => job),
    reposts: matches.length,
    matches,
  };
}

const timeOf = (date: string | null | undefined): number =>
  Date.parse((date ?? "").replace(" ", "T"));

/**
 * The open jobs whose repost on the same board is newer, with the repost's link. Only a newer
 * posting counts, so two live copies never swap links run after run; another board's copy says
 * nothing about this one. A link to the employer's own form (Apply Copilot saves it there)
 * is kept: only the board's own link is replaced.
 */
export function linkRefreshes(
  matches: ReadonlyArray<{
    job: CreateJobInput;
    roles: readonly StoredRole[];
  }>,
  storedUrls: ReadonlySet<string>,
): Array<{ id: string; links: PostingLinks }> {
  const newest = new Map<string, { id: string; links: PostingLinks }>();
  for (const { job, roles } of matches) {
    if (!job.datePosted || storedUrls.has(job.jobUrl)) continue;
    const role = roles.find(
      (r) =>
        r.source === job.source &&
        (r.status === "discovered" || r.status === "ready") &&
        timeOf(job.datePosted) > timeOf(r.datePosted ?? r.discoveredAt),
    );
    if (!role) continue;
    const known = newest.get(role.id);
    if (known && timeOf(known.links.datePosted) >= timeOf(job.datePosted))
      continue;
    const boardsOwn =
      !role.applicationLink || role.applicationLink === role.jobUrl;
    newest.set(role.id, {
      id: role.id,
      links: {
        jobUrl: job.jobUrl,
        sourceJobId: job.sourceJobId ?? null,
        datePosted: job.datePosted,
        ...(boardsOwn
          ? { applicationLink: job.applicationLink ?? job.jobUrl }
          : {}),
      },
    });
  }
  return [...newest.values()];
}
