import { describe, expect, it } from "vitest";
import { factSources, unverifiedAnswer, unverifiedFacts } from "../src/claude/fact-guard.js";

const sources = factSources([
  "Backend Engineer at Acme Corp (2021-03 to present): built Kafka pipelines handling 4,000 events a second.",
  "Total professional experience: 4 years 8 months",
  "Job: Platform Engineer at Globex. We use Kubernetes and AWS.",
]);

describe("fact guard", () => {
  it("passes claims the sources back, however they're written", () => {
    expect(
      unverifiedFacts(
        "At Acme I built Kafka pipelines for 4000 events a second over four years, and I'd enjoy Kubernetes on AWS at Globex.",
        sources,
      ),
    ).toEqual([]);
  });

  it("flags names, numbers and credentials the sources don't have", () => {
    expect(
      unverifiedFacts(
        "I led a team of 12 at Initech, cut costs by 30%, and I'm AWS certified with a PMP.",
        sources,
      ),
    ).toEqual(["Initech", "PMP", "12", "30%", "certified"]);
  });

  it("knows what a tool is: MongoDB makes NoSQL true", () => {
    const resume = factSources(["Skills: MongoDB, PostgreSQL, React"]);
    expect(unverifiedFacts("I know NoSQL and RDBMS stores, and JavaScript.", resume)).toEqual([]);
    expect(unverifiedFacts("I know NoSQL stores.", factSources(["Skills: PostgreSQL"]))).toEqual(["NoSQL"]);
    expect(unverifiedFacts("I use Cassandra daily.", factSources(["Skills: MongoDB"]))).toEqual(["Cassandra"]);
  });

  it("a skill you'd like to learn is no claim; numbers and credentials still are", () => {
    const answer = "Mostly NoSQL at scale. I led 12 people and I'm certified.";
    expect(unverifiedAnswer("Please rank the top 3 skill sets that you'd like to further develop here.", answer, sources)).toEqual(["12", "certified"]);
    expect(unverifiedAnswer("What did you like about what you developed?", answer, sources)).toContain("NoSQL");
    expect(unverifiedAnswer("Which databases have you used?", answer, sources)).toContain("NoSQL");
  });

  it("ignores sentence-start capitals, months and small number words", () => {
    expect(
      unverifiedFacts(
        "Since March I have been one of the people on call.",
        sources,
      ),
    ).toEqual([]);
  });
});
