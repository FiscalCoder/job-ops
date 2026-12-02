import type { Ats } from "../../../../server/src/ats";

/** What every application system's public job board offers the lookups. */

export type { Ats };

/** Lever has separate EU hosts; the other systems ignore this. */
export type Region = "us" | "eu";

export interface BoardJob {
  readonly id: string;
  readonly title: string;
  readonly location: string;
  readonly url: string;
}

export interface BoardDeps {
  readonly fetch: typeof fetch;
  /** Called before each outside request, to stay polite. */
  readonly pause: () => Promise<void>;
}

export interface BoardListing {
  readonly jobs: readonly BoardJob[];
  /** Descriptions already in the listing (Ashby), so matching needs no extra requests. */
  readonly descriptions?: Readonly<Record<string, string>>;
}

export interface BoardApi {
  readonly ats: Ats;
  /** True when the employer has a board under this token. */
  exists(deps: BoardDeps, token: string): Promise<boolean>;
  list(deps: BoardDeps, token: string): Promise<BoardListing | null>;
  /** Description HTML/text for the given postings (for matching). */
  describe(
    deps: BoardDeps,
    token: string,
    ids: readonly string[],
    listing: BoardListing,
  ): Promise<Record<string, string>>;
  /** Whether the posting is still open, and its public link. */
  verify(
    deps: BoardDeps,
    token: string,
    postingId: string,
    region?: Region,
  ): Promise<{ live: boolean; url: string }>;
  /** The posting's application-form definition, or null when the posting is gone. */
  form(
    deps: BoardDeps,
    token: string,
    postingId: string,
    region?: Region,
  ): Promise<unknown>;
}

export async function getJson(
  deps: BoardDeps,
  url: string,
  init: RequestInit = {},
): Promise<unknown> {
  await deps.pause();
  try {
    const res = await deps.fetch(url, {
      ...init,
      headers: { accept: "application/json", ...(init.headers ?? {}) },
    });
    return res.ok ? ((await res.json()) as unknown) : null;
  } catch {
    return null;
  }
}

/**
 * A posting lookup for liveness: the body, or null only when the board says it's gone
 * (404/410). A rate limit, server error or network failure throws, so a failed check is
 * retried later instead of reading as "posting closed".
 */
export async function getPosting(
  deps: BoardDeps,
  url: string,
): Promise<unknown> {
  await deps.pause();
  const res = await deps.fetch(url, {
    headers: { accept: "application/json" },
  });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`board answered ${res.status}, try later`);
  return (await res.json()) as unknown;
}

export async function getText(
  deps: BoardDeps,
  url: string,
): Promise<string | null> {
  await deps.pause();
  try {
    const res = await deps.fetch(url, { headers: { accept: "text/html" } });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}
