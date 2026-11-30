import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settingsStore = vi.hoisted(() => new Map<string, string>());
const enabled = vi.hoisted(() => ({ value: true }));
const callJson = vi.hoisted(() => vi.fn());
const gmailApi = vi.hoisted(() => vi.fn());

vi.mock("@server/services/automation/automation-settings", () => ({
  isAutomationEnabled: async () => enabled.value,
  readPrivateSetting: async (key: string) => settingsStore.get(key) ?? null,
  writePrivateSetting: async (key: string, value: string) => {
    settingsStore.set(key, value);
  },
}));
vi.mock("@server/repositories/post-application-integrations", () => ({
  getPostApplicationIntegration: async () => ({
    credentials: { refreshToken: "r", accessToken: "a", email: "me@gmail.com" },
  }),
}));
vi.mock("@server/services/modelSelection", () => ({
  createConfiguredLlmService: async () => ({ callJson }),
  resolveLlmModel: async () => "claude-haiku-5-5",
}));
vi.mock("@server/db/index", () => ({
  db: {
    select: () => ({
      from: () => ({ where: async () => [{ username: "Bharghav" }] }),
    }),
  },
  schema: { users: { username: "username", id: "id" } },
}));
vi.mock("@infra/request-context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserId: () => "u1",
  getTenantId: () => "t1",
}));
vi.mock("./gmail-api", () => ({
  gmailApi,
  resolveGmailAccessToken: async (creds: object) => creds,
  getMessageMetadata: async (_token: string, id: string) => ({
    id,
    threadId: `thread-${id}`,
    snippet: "",
    headers: [
      { name: "From", value: `"Recruiter ${id}" <r${id}@acme.com>` },
      { name: "Subject", value: `Subject ${id}` },
      { name: "Date", value: "Mon, 30 Nov 2026 10:00:00 +0000" },
    ],
  }),
  getMessageFull: async (_token: string, id: string) => ({ id, payload: id }),
  extractBodyText: (payload: string) => `Body of ${payload}`,
}));

import {
  alertTopicFor,
  buildAlertQuery,
  buildPrompt,
  getNtfyConfig,
  runGmailAlerts,
  toNtfyMessage,
} from "./gmail-alerts";

const email = {
  id: "m1",
  threadId: "t1",
  from: '"Jane Doe" <jane@acme.com>',
  subject: "Quick chat?",
  date: "today",
  body: "Hi,\n\n\n\nAre you free Thursday?",
};

describe("pure helpers", () => {
  it("needs both the ntfy URL and token", () => {
    expect(
      getNtfyConfig({ NTFY_URL: "https://n.example/", NTFY_TOKEN: "tk" }),
    ).toEqual({
      url: "https://n.example",
      token: "tk",
    });
    expect(getNtfyConfig({ NTFY_URL: "https://n.example" })).toBeNull();
  });

  it("makes a valid ntfy topic from a username", () => {
    expect(alertTopicFor("Bharghav")).toBe("gmail-bharghav");
    expect(alertTopicFor("a b.c@d")).toBe("gmail-a-b-c-d");
    expect(alertTopicFor("")).toBe("gmail-inbox");
  });

  it("searches only new Primary inbox mail not sent by the user", () => {
    expect(buildAlertQuery(1700000000)).toBe(
      "in:inbox category:primary -from:me after:1700000000",
    );
  });

  it("gives the model whole emails, sharing a budget only across big batches", () => {
    const long = { ...email, body: "x".repeat(30_000) };
    expect(buildPrompt([long])).toContain("x".repeat(20_000));
    expect(buildPrompt([long])).not.toContain("x".repeat(20_001));
    const tenLong = buildPrompt(Array(10).fill(long));
    expect(tenLong).toContain("=== Email 10 ===");
    expect(tenLong).not.toContain("x".repeat(15_001));
  });

  it("sends the subject, summary and sender with copy, Gmail and remind buttons", () => {
    const ntfy = { url: "https://n.example", token: "tk_w" };
    const urgent = toNtfyMessage(
      email,
      {
        index: 1,
        urgent: true,
        kind: "interview",
        summary: "Jane asks for a call on Thursday. Reply with a time today.",
      },
      "gmail-bharghav",
      ntfy,
    );
    expect(urgent).toMatchObject({
      topic: "gmail-bharghav",
      title: "Quick chat?",
      message:
        "Jane asks for a call on Thursday. Reply with a time today.\n— Jane Doe",
      priority: 5,
      tags: ["rotating_light", "calendar"],
    });
    expect(urgent).not.toHaveProperty("click");
    const [copy, gmail, remind] = urgent.actions;
    expect(copy).toEqual({
      action: "copy",
      label: "Copy subject",
      value: "Quick chat?",
    });
    expect(gmail).toEqual({
      action: "view",
      label: "Open Gmail",
      url: "market://launch?id=com.google.android.gm",
    });
    expect(remind).toMatchObject({
      action: "http",
      url: "https://n.example",
      clear: true,
      headers: { Authorization: "Bearer tk_w" },
    });
    // The reminder is the same alert, later, with an alarm clock and no third button.
    const reminder = JSON.parse(remind.action === "http" ? remind.body : "{}");
    expect(reminder).toMatchObject({
      topic: "gmail-bharghav",
      title: "Quick chat?",
      message: urgent.message,
      delay: "3h",
      tags: ["alarm_clock", "calendar"],
    });
    expect(reminder.actions).toEqual([copy, gmail]);

    const normal = toNtfyMessage(
      { ...email, subject: "  " },
      { index: 1, urgent: false, summary: "s" },
      "gmail-x",
      ntfy,
    );
    expect(normal.priority).toBe(3);
    expect(normal.title).toBe("(no subject)");
    expect(normal.tags).toEqual(["envelope"]);
    const wordy = toNtfyMessage(
      email,
      { index: 1, urgent: false, summary: "z".repeat(500) },
      "gmail-x",
      ntfy,
    );
    expect(wordy.message.split("\n")[0]).toBe(`${"z".repeat(217)}...`);
  });
});

describe("runGmailAlerts", () => {
  const fetchMock = vi.fn();
  const now = () => 1_800_000_000_000;

  beforeEach(() => {
    settingsStore.clear();
    enabled.value = true;
    callJson.mockReset();
    gmailApi.mockReset();
    fetchMock.mockReset().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NTFY_URL", "https://ntfy.example.com");
    vi.stubEnv("NTFY_TOKEN", "tk_test");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("does nothing while alerts are off or ntfy isn't set up", async () => {
    enabled.value = false;
    expect(await runGmailAlerts("default", now)).toBeNull();
    enabled.value = true;
    vi.stubEnv("NTFY_TOKEN", "");
    expect(await runGmailAlerts("default", now)).toBeNull();
    expect(gmailApi).not.toHaveBeenCalled();
  });

  it("looks back a day the first time, pushes flagged emails, then moves the window", async () => {
    gmailApi.mockResolvedValue({ messages: [{ id: "1" }, { id: "2" }] });
    callJson.mockResolvedValue({
      success: true,
      data: {
        alerts: [
          {
            index: 2,
            urgent: true,
            summary: "Interview slots are open. Pick one by Friday.",
          },
          { index: 9, urgent: false, summary: "out of range" },
        ],
      },
    });

    expect(await runGmailAlerts("default", now)).toEqual({
      emails: 2,
      alerts: 1,
    });

    const startedAt = 1_800_000_000;
    expect(decodeURIComponent(gmailApi.mock.calls[0][1])).toContain(
      `after:${startedAt - 86_400}`,
    );
    expect(callJson.mock.calls[0][0].messages[0].content).toContain(
      "Body of 2",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://ntfy.example.com");
    expect(init.headers.Authorization).toBe("Bearer tk_test");
    expect(JSON.parse(init.body)).toMatchObject({
      topic: "gmail-bharghav",
      title: "Subject 2",
      priority: 5,
      message: "Interview slots are open. Pick one by Friday.\n— Recruiter 2",
    });
    expect(settingsStore.get("gmailAlertsCheckedAt")).toBe(String(startedAt));
  });

  it("skips the model when nothing is new", async () => {
    gmailApi.mockResolvedValue({});
    expect(await runGmailAlerts("default", now)).toEqual({
      emails: 0,
      alerts: 0,
    });
    expect(callJson).not.toHaveBeenCalled();
  });

  it("keeps the window when an alert can't be sent, so the next hour retries", async () => {
    settingsStore.set("gmailAlertsCheckedAt", "1799990000");
    gmailApi.mockResolvedValue({ messages: [{ id: "1" }] });
    callJson.mockResolvedValue({
      success: true,
      data: { alerts: [{ index: 1, urgent: false, summary: "s" }] },
    });
    fetchMock.mockResolvedValue(new Response("forbidden", { status: 403 }));

    await expect(runGmailAlerts("default", now)).rejects.toThrow(
      /ntfy rejected the alert \(403\)/,
    );
    expect(decodeURIComponent(gmailApi.mock.calls[0][1])).toContain(
      "after:1799990000",
    );
    expect(settingsStore.get("gmailAlertsCheckedAt")).toBe("1799990000");
  });
});
