import type { LocationIntent } from "./types/location";

/**
 * Fork: Naukri and Indeed take "Remote" as a place and answer with the country's remote jobs,
 * which a search by city misses. LinkedIn's guest search ignores its remote filter (checked
 * 2026-12-02), so it gets no such search.
 */
export const REMOTE_LOCATION = "Remote";

/** The cities with "Remote" first, when the search wants remote jobs beyond its cities. */
export function withRemoteSearch(
  cities: string[],
  intent: LocationIntent | undefined,
): string[] {
  const wanted =
    cities.length > 0 &&
    !intent?.proximity &&
    intent?.workplaceTypes.includes("remote") &&
    intent.geoScope !== "selected_only";
  return wanted ? [REMOTE_LOCATION, ...cities] : cities;
}
