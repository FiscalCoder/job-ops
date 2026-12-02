import type { StoredRole } from "@server/repositories/job-roles";
import type { CreateJobInput } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  dropReposts as drop,
  linkRefreshes,
  repostCandidates,
  sameText,
  sqliteTime,
} from "./repost-match";

const text = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `word${from + i}`).join(" ");
const TEXT = text(0, 100);
const dropReposts = (
  jobs: CreateJobInput[],
  roles: StoredRole[],
  storedText = TEXT,
) =>
  drop(
    jobs,
    repostCandidates(jobs, roles),
    new Map(roles.map((role) => [role.id, storedText])),
  );

const job = (over: Partial<CreateJobInput>): CreateJobInput => ({
  source: "linkedin",
  title: "Senior Software Engineer",
  employer: "Acme",
  jobUrl: `https://example.com/${Math.random()}`,
  location: "Bengaluru",
  jobDescription: TEXT,
  ...over,
});
const stored = (over: Partial<StoredRole>): StoredRole => ({
  id: "s1",
  source: "linkedin",
  jobUrl: "https://example.com/old",
  applicationLink: "https://example.com/old",
  datePosted: "2026-11-28",
  title: "Senior Software Engineer",
  employer: "Acme Inc.",
  location: "Bengaluru, Karnataka",
  status: "discovered",
  discoveredAt: "2026-11-30 10:00:00",
  ...over,
});

describe("dropReposts", () => {
  it("drops a repost of a role you already have, under any decoration", () => {
    const result = dropReposts(
      [
        job({ title: "Senior Software Engineer - Bengaluru" }),
        job({ title: "Senior Software Engineer (Remote)", location: "Remote" }),
      ],
      [stored({})],
    );
    expect(result.reposts).toBe(1);
    // "(Remote)" is unwrapped, not dropped, so that one is a different role key.
    expect(result.jobs.map((j) => j.title)).toEqual([
      "Senior Software Engineer (Remote)",
    ]);
  });

  it("also drops reposts of skipped and applied roles", () => {
    for (const status of ["skipped", "applied", "ready"])
      expect(dropReposts([job({})], [stored({ status })]).reposts).toBe(1);
  });

  it("lets a repost of an expired job through", () => {
    expect(
      dropReposts([job({})], [stored({ status: "expired" })]).jobs,
    ).toHaveLength(1);
  });

  it("keeps another level, another city, or another company", () => {
    const result = dropReposts(
      [
        job({ title: "Software Engineer" }),
        job({ location: "Mumbai" }),
        job({ employer: "Globex" }),
      ],
      [stored({})],
    );
    expect(result.reposts).toBe(0);
  });

  it("keeps another opening under the same title, and text too short to compare", () => {
    const other = job({ jobDescription: text(500, 600) });
    const halfSame = job({ jobDescription: text(50, 150) });
    const excerpt = job({ jobDescription: "word0 word1 word2 word3" });
    const none = job({ jobDescription: undefined });
    const jobs = [other, halfSame, excerpt, none];
    expect(dropReposts(jobs, [stored({})]).jobs).toEqual(jobs);
  });

  it("drops a repost whose text was trimmed or lightly edited", () => {
    expect(sameText(TEXT, text(0, 80))).toBe(true);
    expect(sameText(`<p>${TEXT}</p> Apply now!`, TEXT.toUpperCase())).toBe(
      true,
    );
    expect(sameText(undefined, undefined)).toBe(false);
  });

  describe("linkRefreshes", () => {
    const repost = (over: Partial<CreateJobInput> = {}) =>
      job({
        jobUrl: "https://example.com/new",
        sourceJobId: "li-2",
        datePosted: "2026-12-01",
        ...over,
      });
    const refresh = (
      over: Partial<CreateJobInput>,
      role: Partial<StoredRole> = {},
      urls: string[] = [],
    ) =>
      linkRefreshes(
        [{ job: repost(over), roles: [stored(role)] }],
        new Set(urls),
      );

    it("gives an open job its newer repost's link and date", () => {
      expect(refresh({})).toEqual([
        {
          id: "s1",
          links: {
            jobUrl: "https://example.com/new",
            sourceJobId: "li-2",
            datePosted: "2026-12-01",
            applicationLink: "https://example.com/new",
          },
        },
      ]);
    });

    it("keeps the employer's form link Apply Copilot saved", () => {
      const [only] = refresh({}, { applicationLink: "https://ats.com/1" });
      expect(only?.links).not.toHaveProperty("applicationLink");
    });

    it("leaves older, undated, stored, other-board and no longer open jobs alone", () => {
      expect(refresh({ datePosted: "2026-11-28" })).toEqual([]);
      expect(refresh({ datePosted: undefined })).toEqual([]);
      expect(refresh({}, {}, ["https://example.com/new"])).toEqual([]);
      expect(refresh({ source: "naukri" })).toEqual([]);
      for (const status of ["skipped", "applied", "in_progress"])
        expect(refresh({}, { status })).toEqual([]);
      // No posting date stored: the day we found it stands in.
      expect(refresh({}, { datePosted: null })).toHaveLength(1);
    });

    it("takes the newest of several reposts", () => {
      const jobs = ["2026-12-01", "2026-12-02", "2026-11-30"].map((d) =>
        repost({ datePosted: d, jobUrl: `https://example.com/${d}` }),
      );
      expect(
        linkRefreshes(
          jobs.map((j) => ({ job: j, roles: [stored({})] })),
          new Set(),
        ).map(({ links }) => links.jobUrl),
      ).toEqual(["https://example.com/2026-12-02"]);
    });
  });

  it("formats cutoffs like SQLite's datetime('now')", () => {
    expect(sqliteTime(Date.UTC(2026, 9, 3, 4, 5, 6))).toBe(
      "2026-10-03 04:05:06",
    );
  });
});
