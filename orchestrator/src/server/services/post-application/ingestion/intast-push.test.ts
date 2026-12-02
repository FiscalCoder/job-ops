import type { Job, PostApplicationMessage, StageEvent } from "@shared/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const data = vi.hoisted(() => ({
  userId: "u1" as string | undefined,
  jobs: [] as unknown[],
  events: {} as Record<string, unknown[]>,
  messages: {} as Record<string, unknown[]>,
}));

vi.mock("@infra/request-context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserId: () => data.userId,
}));
vi.mock("@server/repositories/jobs", () => ({
  getAllJobs: async () => data.jobs,
}));
vi.mock("@server/services/applicationTracking", () => ({
  getStageEvents: async (id: string) => data.events[id] ?? [],
}));
vi.mock("@server/repositories/post-application-messages", () => ({
  listPostApplicationMessagesForJob: async (id: string) => ({
    items: (data.messages[id] ?? []).map((message) => ({ message })),
    total: 0,
  }),
}));

import { getIntastConfig, pushInterviews } from "./intast-push";

const env = {
  INTAST_URL: "https://intast.example/",
  INTAST_IMPORT_TOKEN: "tk",
  INTAST_USER_ID: "u1",
};
const NOW = Date.parse("2026-12-02T10:00:00Z");

const job = (id: string, overrides: Partial<Job> = {}) =>
  ({
    id,
    employer: `${id} Inc`,
    title: "Backend Engineer",
    status: "in_progress",
    outcome: null,
    closedAt: null,
    jobDescription: `JD of ${id}`,
    ...overrides,
  }) as Job;
const event = (toStage: StageEvent["toStage"], occurredAt = 1) =>
  ({ toStage, occurredAt }) as StageEvent;
const message = (overrides: Partial<PostApplicationMessage> = {}) =>
  ({
    stageTarget: "technical_interview",
    processingStatus: "auto_linked",
    receivedAt: NOW,
    stageEventPayload: null,
    ...overrides,
  }) as PostApplicationMessage;
const timed = (interviewAt: unknown) =>
  message({ stageEventPayload: { interviewAt } });

async function push() {
  const fetchMock = vi.fn(async () => new Response("{}"));
  const count = await pushInterviews({ env, now: NOW, fetch: fetchMock });
  const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return {
    count,
    call,
    interviews: JSON.parse(String(call[1].body)).interviews as Array<
      Record<string, unknown>
    >,
  };
}

beforeEach(() => {
  Object.assign(data, {
    userId: "u1",
    jobs: [],
    events: {},
    messages: {},
  });
});

describe("getIntastConfig", () => {
  it("needs the URL, token and owner", () => {
    expect(getIntastConfig(env)).toEqual({
      url: "https://intast.example",
      token: "tk",
      userId: "u1",
    });
    expect(getIntastConfig({ ...env, INTAST_USER_ID: "" })).toBeNull();
    expect(getIntastConfig({})).toBeNull();
  });
});

describe("pushInterviews", () => {
  it("does nothing for another user or when not configured", async () => {
    const fetchMock = vi.fn();
    data.userId = "someone-else";
    expect(
      await pushInterviews({ env, fetch: fetchMock }),
    ).toBeNull();
    data.userId = "u1";
    expect(
      await pushInterviews({ env: {}, fetch: fetchMock }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends open jobs in an interview stage, and leaves out the rest", async () => {
    data.jobs = [
      job("tech"),
      job("screen"),
      job("assessment"),
      job("offer"),
      job("closed"),
      job("withdrawn", { outcome: "withdrawn" }),
    ];
    data.events = {
      tech: [event("applied"), event("technical_interview", 2)],
      screen: [event("recruiter_screen")],
      assessment: [event("assessment")],
      offer: [event("technical_interview"), event("offer", 2)],
      closed: [event("technical_interview"), event("closed", 2)],
      withdrawn: [event("technical_interview")],
    };
    const { interviews, call, count } = await push();
    expect(count).toBe(2);
    expect(interviews.map((i) => i.id)).toEqual(["tech", "screen"]);
    expect(interviews[0]).toEqual({
      id: "tech",
      company: "tech Inc",
      role: "Backend Engineer",
      jobDescription: "JD of tech",
      stage: "Technical Interview",
      interviewAt: null,
      confirmed: true,
    });
    expect(call[0]).toBe("https://intast.example/api/interviews");
    expect(call[1]).toMatchObject({
      method: "PUT",
      headers: { authorization: "Bearer tk" },
    });
  });

  it("adds unapproved interview matches as unconfirmed, once per job", async () => {
    data.jobs = [
      job("sure"),
      job("maybe", { status: "applied" }),
      job("rejected"),
      job("denied", { status: "applied" }),
      job("approvedEarlier", { status: "applied" }),
    ];
    data.events = {
      sure: [event("technical_interview")],
      rejected: [event("closed")],
    };
    const pending = (stageTarget: PostApplicationMessage["stageTarget"]) =>
      message({ stageTarget, processingStatus: "pending_user" });
    data.messages = {
      sure: [pending("onsite")],
      maybe: [pending("applied"), pending("onsite"), pending("recruiter_screen")],
      rejected: [pending("technical_interview")],
      denied: [message({ processingStatus: "ignored" })],
      approvedEarlier: [message({ processingStatus: "manual_linked" })],
    };
    const { interviews } = await push();
    expect(
      interviews.map((i) => [i.id, i.stage, i.confirmed]),
    ).toEqual([
      ["sure", "Technical Interview", true],
      ["maybe", "Final Round", false],
    ]);
  });

  it("uses the newest interview email's time: upcoming soonest first, undated, then past", async () => {
    data.jobs = [job("past"), job("undated"), job("later"), job("soon"), job("rescheduling")];
    data.events = Object.fromEntries(
      ["past", "undated", "later", "soon", "rescheduling"].map((id) => [
        id,
        [event("technical_interview")],
      ]),
    );
    data.messages = {
      past: [timed("2026-11-20T10:00:00Z")],
      undated: [timed("sometime next week")],
      later: [
        message({ stageTarget: "no_change" }),
        timed("2026-12-09T10:00"),
        timed("2026-12-03T10:00"),
      ],
      rescheduling: [timed(null), timed("2026-12-03T10:00")],
      soon: [timed("2026-12-04T15:00:00+05:30")],
    };
    const { interviews } = await push();
    expect(interviews.map((i) => [i.id, i.interviewAt])).toEqual([
      ["soon", "2026-12-04T15:00:00+05:30"],
      ["later", "2026-12-09T10:00"],
      ["undated", null],
      ["rescheduling", null],
      ["past", "2026-11-20T10:00:00Z"],
    ]);
  });

  it("sends HTML descriptions as text, within Intast's limits", async () => {
    data.jobs = [
      job("html", { jobDescription: "<p>Build <b>APIs</b></p>" }),
      job("text", { jobDescription: "Line 1\nLine 2, latency < 5 ms" }),
      job("long", { jobDescription: "x".repeat(30_000), title: "t".repeat(300) }),
      job("none", { jobDescription: null }),
    ];
    data.events = Object.fromEntries(
      ["html", "text", "long", "none"].map((id) => [id, [event("onsite")]]),
    );
    const byId = new Map(
      (await push()).interviews.map((i) => [i.id, i]),
    );
    expect(byId.get("html")?.jobDescription).toBe("Build APIs");
    expect(byId.get("text")?.jobDescription).toBe(
      "Line 1\nLine 2, latency < 5 ms",
    );
    expect(String(byId.get("long")?.jobDescription)).toHaveLength(20_000);
    expect(String(byId.get("long")?.role)).toHaveLength(200);
    expect(byId.get("none")?.jobDescription).toBe("");
  });

  it("sends an empty list when nothing is open, so old entries disappear", async () => {
    expect((await push()).interviews).toEqual([]);
  });

  it("throws when Intast refuses the push", async () => {
    const refuse = vi.fn(async () => new Response("no", { status: 401 }));
    await expect(
      pushInterviews({ env, fetch: refuse }),
    ).rejects.toThrow("HTTP 401");
  });
});
