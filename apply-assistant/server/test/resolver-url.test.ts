import { describe, expect, it } from "vitest";
import { classifyApplyUrl } from "../src/resolver/greenhouse-url.js";

describe("classifyApplyUrl", () => {
  it("parses a job-boards.greenhouse.io job URL", () => {
    expect(
      classifyApplyUrl(
        "https://job-boards.greenhouse.io/newrelic/jobs/5453390008",
      ),
    ).toEqual({
      kind: "greenhouse-job",
      token: "newrelic",
      postingId: "5453390008",
      region: "us",
    });
  });

  it("parses the EU host and the legacy boards host, ignoring query strings", () => {
    expect(
      classifyApplyUrl(
        "https://job-boards.eu.greenhouse.io/litmos/jobs/4982603101?utm_source=x",
      ),
    ).toMatchObject({
      kind: "greenhouse-job",
      token: "litmos",
      postingId: "4982603101",
      region: "eu",
    });
    expect(
      classifyApplyUrl(
        "https://boards.greenhouse.io/celonis/jobs/7791427003?gh_jid=7791427003",
      ),
    ).toMatchObject({
      token: "celonis",
      postingId: "7791427003",
    });
  });

  it("recognises a company careers page with gh_jid (token still unknown)", () => {
    expect(
      classifyApplyUrl(
        "https://www.fivetran.com/careers/job?gh_jid=7768594003",
      ),
    ).toEqual({
      kind: "greenhouse-embedded",
      postingId: "7768594003",
      pageUrl: "https://www.fivetran.com/careers/job?gh_jid=7768594003",
    });
  });

  it("recognises grnh.se short links", () => {
    expect(classifyApplyUrl("https://grnh.se/3p6v950q1us")).toEqual({
      kind: "greenhouse-short",
      url: "https://grnh.se/3p6v950q1us",
    });
  });

  it("recognises freehire's redirect links (followed in the browser)", () => {
    const url =
      "https://freehire.me/api/v1/go/software-engineer-glory-zj5meifq?src=web";
    expect(classifyApplyUrl(url)).toEqual({ kind: "redirect", url });
    expect(classifyApplyUrl("https://freehire.me/jobs/x").kind).toBe("other");
  });

  it("recognises Ashby postings and their application pages", () => {
    expect(
      classifyApplyUrl(
        "https://jobs.ashbyhq.com/elevenlabs/C7D59014-B918-4C15-AE33-79F5C9F2CF9F/application?utm_source=x",
      ),
    ).toEqual({
      kind: "posting",
      ats: "ashby",
      token: "elevenlabs",
      postingId: "c7d59014-b918-4c15-ae33-79f5c9f2cf9f",
    });
    expect(classifyApplyUrl("https://jobs.ashbyhq.com/elevenlabs")).toEqual({
      kind: "other",
    });
  });

  it("recognises Lever postings and their apply pages", () => {
    expect(
      classifyApplyUrl(
        "https://jobs.lever.co/valiantys/38eed682-f5e3-4369-b871-cc1efcb36135/apply?lever-source=LinkedIn",
      ),
    ).toEqual({
      kind: "posting",
      ats: "lever",
      token: "valiantys",
      postingId: "38eed682-f5e3-4369-b871-cc1efcb36135",
    });
  });

  it("recognises Lever's EU postings", () => {
    expect(
      classifyApplyUrl(
        "https://jobs.eu.lever.co/valiantys/38eed682-f5e3-4369-b871-cc1efcb36135",
      ),
    ).toEqual({
      kind: "posting",
      ats: "lever",
      token: "valiantys",
      postingId: "38eed682-f5e3-4369-b871-cc1efcb36135",
      region: "eu",
    });
  });

  it("labels job boards and anything else", () => {
    expect(classifyApplyUrl("https://in.linkedin.com/jobs/view/123")).toEqual({
      kind: "board",
      board: "linkedin",
    });
    expect(classifyApplyUrl("https://www.naukri.com/job-listings-abc")).toEqual(
      { kind: "board", board: "naukri" },
    );
    expect(classifyApplyUrl("https://careers.example.com/job/1")).toEqual({
      kind: "other",
    });
    expect(classifyApplyUrl("not a url")).toEqual({ kind: "other" });
  });
});
