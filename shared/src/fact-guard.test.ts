import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { factSources, unverifiedFacts } from "./fact-guard";

const read = (relative: string) =>
  readFileSync(
    fileURLToPath(new URL(relative, import.meta.url)),
    "utf8",
  ).replace(/\r\n/g, "\n");

describe("shared fact-guard", () => {
  it("stays identical to Apply Copilot's copy (fix both together)", () => {
    expect(read("./fact-guard.ts")).toBe(
      read("../../apply-assistant/server/src/claude/fact-guard.ts"),
    );
  });

  it("flags what the sources don't back", () => {
    const sources = factSources(["Built React apps at Acme for 6 years."]);
    expect(
      unverifiedFacts(
        "I led Kubernetes work at Acme for 6 years, 40% faster.",
        sources,
      ),
    ).toEqual(["Kubernetes", "40%"]);
  });

  it("knows what a tool is: MongoDB makes NoSQL true, not Cassandra", () => {
    const sources = factSources(["Skills: MongoDB"]);
    expect(unverifiedFacts("I use NoSQL databases.", sources)).toEqual([]);
    expect(unverifiedFacts("I use Cassandra daily.", sources)).toEqual(["Cassandra"]);
  });
});
