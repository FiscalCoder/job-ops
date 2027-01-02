import { describe, expect, it } from "vitest";
import {
  deduplicateJobsByTitleAndEmployer,
  matchJobLocationIntent,
} from "./job-matching";
import { levelsOf, mayBeSameJob } from "./job-matching-guards";
import type { CreateJobInput } from "./types/jobs";

const job = (title: string, location?: string): CreateJobInput => ({
  source: "linkedin",
  title,
  employer: "Acme Pvt Ltd",
  jobUrl: `https://example.com/${encodeURIComponent(title + (location ?? ""))}`,
  location,
});

describe("dedupe guards", () => {
  it("folds level spellings together", () => {
    expect(levelsOf("SDE-2")).toBe(levelsOf("SDE II"));
    expect(levelsOf("Sr. Engineer")).toBe(levelsOf("Senior Engineer"));
    expect(levelsOf("Backend Engineer")).toBe("");
  });

  it("keeps postings for different levels apart", () => {
    expect(
      deduplicateJobsByTitleAndEmployer([
        job("Software Engineer I", "Bengaluru"),
        job("Software Engineer II", "Bengaluru"),
      ]),
    ).toHaveLength(2);
  });

  it("keeps the same title in different cities apart", () => {
    expect(
      deduplicateJobsByTitleAndEmployer([
        job("Data Engineer", "Bengaluru, Karnataka, India"),
        job("Data Engineer", "Pune, Maharashtra, India"),
      ]),
    ).toHaveLength(2);
  });

  it("still merges one job listed with different spellings of its place", () => {
    expect(
      mayBeSameJob(job("Data Engineer", "Bangalore"), job("Data Engineer", "Bengaluru, Karnataka")),
    ).toBe(true);
    expect(
      mayBeSameJob(job("Data Engineer", "Remote, India"), job("Data Engineer", "Hyderabad")),
    ).toBe(true);
    expect(mayBeSameJob(job("Data Engineer"), job("Data Engineer", "Pune"))).toBe(true);
    expect(
      deduplicateJobsByTitleAndEmployer([
        job("Senior Data Engineer", "Bangalore, India"),
        job("Senior Data Engineer", "Bengaluru"),
      ]),
    ).toHaveLength(1);
  });
});

describe("places that company boards shorten", () => {
  const india = {
    selectedCountry: "india",
    country: "india",
    cityLocations: ["pune", "bengaluru", "hyderabad"],
    workplaceTypes: ["remote" as const, "onsite" as const],
    geoScope: "selected_plus_remote_worldwide" as const,
    searchScope: "selected_plus_remote_worldwide" as const,
    matchStrictness: "exact_only" as const,
    proximity: null,
  };
  const matches = (location: string, intent: typeof india = india) =>
    matchJobLocationIntent({ location }, intent).matched;

  it.each([
    "Pune",
    "Pune (MH)",
    "Pune, IN",
    "Bangalore, IND",
    "Bengaluru - BLR1",
    "London; Bangalore",
    "Remote - India",
    "India Remote",
  ])("takes %s", (place) => {
    expect(matches(place)).toBe(true);
  });

  it.each([
    "Hyderabad, Pakistan",
    "Gurgaon",
    "Mumbai, India",
    "Remote - US",
    "Remote",
    "Austin",
  ])("still drops %s", (place) => {
    expect(matches(place)).toBe(false);
  });

  it("doesn't take an Indian city for another country's search", () => {
    const uk = { ...india, selectedCountry: "united kingdom" };
    expect(matches("Pune", uk)).toBe(false);
    expect(matches("Remote - India", uk)).toBe(false);
  });
});
