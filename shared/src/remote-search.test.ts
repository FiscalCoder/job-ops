import { describe, expect, it } from "vitest";
import { withRemoteSearch } from "./remote-search";
import type { LocationIntent } from "./types/location";

const intent = (over: Partial<LocationIntent>) =>
  ({
    workplaceTypes: ["remote", "onsite"],
    geoScope: "selected_plus_remote_worldwide",
    proximity: null,
    ...over,
  }) as LocationIntent;

describe("withRemoteSearch", () => {
  it("searches remote first when remote jobs beyond the cities are wanted", () => {
    expect(withRemoteSearch(["pune"], intent({}))).toEqual(["Remote", "pune"]);
  });

  it("leaves the cities alone otherwise", () => {
    expect(
      withRemoteSearch(["pune"], intent({ geoScope: "selected_only" })),
    ).toEqual(["pune"]);
    expect(
      withRemoteSearch(["pune"], intent({ workplaceTypes: ["onsite"] })),
    ).toEqual(["pune"]);
    expect(withRemoteSearch([], intent({}))).toEqual([]);
    expect(withRemoteSearch(["pune"], undefined)).toEqual(["pune"]);
  });
});
