import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { withAiJob, withAiPurpose } from "../src/claude/ai-context.js";
import type { MessagesApi } from "../src/claude/answerer.js";
import {
  ClaudeDailyLimitError,
  dailyTokenCap,
  JOB_TOKEN_BUDGET,
  jobTokenCap,
} from "../src/claude/daily-cap.js";
import { OPERATE_TOOLS } from "../src/claude/operate.js";
import { usageOfMessage } from "../src/claude/pricing.js";
import { claudeFailureMessage, subscriptionFirst, withoutClaude } from "../src/claude/subscription.js";
import { JobOpsError } from "../src/jobops/client.js";
import { createAiCallStore } from "../src/store/ai-call-store.js";
import { openStore } from "../src/store/db.js";
import { runAsUser } from "../src/store/owner.js";

const apiReply = { id: "api", model: "claude-haiku-5-5" } as Anthropic.Message;
const fallback = (): MessagesApi & { create: ReturnType<typeof vi.fn> } => ({
  create: vi.fn().mockResolvedValue(apiReply),
});
const asUser = <T>(work: () => T, token: string | undefined = "tok") =>
  runAsUser({ id: "u1", ...(token ? { token } : {}) }, work);

const mapParams = {
  model: "claude-haiku-5-5",
  max_tokens: 100,
  system: [{ type: "text", text: "You map questions." }],
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: "Q1?" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } },
      ],
    },
  ],
  output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object" } } },
} as unknown as Anthropic.MessageCreateParamsNonStreaming;

describe("subscriptionFirst", () => {
  it("sends the call to the user's subscription and returns an unpriced Message with its tokens", async () => {
    const call = vi.fn().mockResolvedValue({
      text: '{"items":[]}',
      usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 100 },
    });
    const api = fallback();
    const reply = await asUser(() =>
      withAiPurpose("map-questions", () =>
        subscriptionFirst({ call, fallback: api }).create(mapParams),
      ),
    );

    expect(call).toHaveBeenCalledWith("tok", {
      model: "claude-haiku-5-5",
      purpose: "map-questions",
      effort: "low",
      system: "You map questions.",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Q1?" },
            { type: "image", mediaType: "image/png", data: "AAA" },
          ],
        },
      ],
      schema: { type: "object" },
    });
    expect(api.create).not.toHaveBeenCalled();
    expect(reply.content).toEqual([{ type: "text", text: '{"items":[]}', citations: null }]);
    expect(reply.model).toBe("subscription:claude-haiku-5-5");
    expect(usageOfMessage(reply)).toMatchObject({ inputTokens: 910, outputTokens: 40, cost: null });
  });

  it("unwraps plain-text replies it asked for as {text}", async () => {
    const call = vi.fn().mockResolvedValue({ text: '{"text":"A paragraph."}', usage: null });
    const reply = await asUser(() =>
      subscriptionFirst({ call, fallback: fallback() }).create({
        model: "claude-sonnet-5-5",
        max_tokens: 100,
        messages: [{ role: "user", content: "Draft it" }],
      }),
    );
    expect(call.mock.calls[0]?.[1].schema.required).toEqual(["text"]);
    expect(reply.content).toEqual([{ type: "text", text: "A paragraph.", citations: null }]);
  });

  it("runs Claude's takeover of a field: its tool calls as JSON, only the newest screenshot sent", async () => {
    const call = vi.fn().mockResolvedValue({
      provider: "claude_cli",
      text: JSON.stringify({
        say: "Opening it",
        calls: [
          { name: "element", ref: "e2", action: "click" },
          { name: "left_click", coordinate: [10, 20] },
        ],
      }),
      usage: { input_tokens: 5 },
    });
    const api = fallback();
    const shot = (data: string) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: "image/jpeg" as const, data },
    });
    const reply = await asUser(() =>
      subscriptionFirst({ call, fallback: api }).create({
        model: "claude-sonnet-5-5",
        max_tokens: 100,
        system: "Set one field.",
        tools: OPERATE_TOOLS,
        messages: [
          { role: "user", content: [{ type: "text", text: "Field: Degree" }, shot("OLD")] },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "element", input: { ref: "e1", action: "click" } }],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                is_error: true,
                content: [shot("NEW"), { type: "text", text: "No element e1" }],
              },
            ],
          },
        ],
      } as Anthropic.MessageCreateParamsNonStreaming),
    );
    expect(api.create).not.toHaveBeenCalled();
    const body = call.mock.calls[0]?.[1];
    expect(body.system).toContain("- left_click:");
    expect(body.schema.properties.calls.items.properties.name.enum).toContain("finish");
    const sent = JSON.stringify(body.messages);
    expect(sent).toContain("element failed: No element e1");
    expect(sent).toContain("NEW");
    expect(sent).not.toContain("OLD");
    expect(reply.stop_reason).toBe("tool_use");
    expect(reply.content).toMatchObject([
      { type: "text", text: "Opening it" },
      { type: "tool_use", name: "element", input: { ref: "e2", action: "click" } },
      { type: "tool_use", name: "left_click", toolset_name: "computer", input: { coordinate: [10, 20] } },
    ]);
  });

  it("uses the API key for tools it can't describe, without a token, and when the subscription fails", async () => {
    const call = vi.fn().mockRejectedValue(new JobOpsError(503, "SERVICE_UNAVAILABLE", "no login"));
    const api = fallback();
    const sub = subscriptionFirst({ call, fallback: api });
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };

    await asUser(() => sub.create({ ...plain, tools: [{ type: "bash_20250124", name: "bash" }] }));
    expect(call).not.toHaveBeenCalled();
    await asUser(() => sub.create(plain), "");
    expect(call).not.toHaveBeenCalled();
    await expect(asUser(() => sub.create(plain))).resolves.toBe(apiReply);
    expect(call).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledTimes(3);
  });

  it("uses the API key when the reply is empty", async () => {
    const call = vi.fn().mockResolvedValue({ provider: "fallback", text: "{}", usage: null });
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    await expect(
      asUser(() => subscriptionFirst({ call, fallback: fallback() }).create(plain)),
    ).resolves.toBe(apiReply);
  });

  it("labels an answer another provider gave", async () => {
    const call = vi.fn().mockResolvedValue({ provider: "fallback", text: "{}", usage: null });
    const reply = await asUser(() => subscriptionFirst({ call, fallback: fallback() }).create(mapParams));
    expect(reply.model).toBe("subscription:fallback");
  });

  it("after a limit: never the paid API key, and Job Ops is asked again next call (its other logins may answer)", async () => {
    const call = vi.fn().mockRejectedValue(
      new JobOpsError(429, "TOO_MANY_REQUESTS", "Every subscription account is at its limit"),
    );
    const api = fallback();
    const sub = subscriptionFirst({ call, fallback: api });
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    const error = await asUser(() => sub.create(plain)).catch((e) => e);
    await asUser(() => sub.create(plain)).catch(() => undefined);
    expect(call).toHaveBeenCalledTimes(2);
    expect(api.create).not.toHaveBeenCalled();
    expect(claudeFailureMessage(error)).toBe("Every subscription account is at its limit");
  });

  it("says why the subscription failed when the API key fails too", async () => {
    const call = vi.fn().mockRejectedValue(new JobOpsError(503, "SERVICE_UNAVAILABLE", "Claude CLI exited"));
    const api = { create: vi.fn().mockRejectedValue(Object.assign(new Error("{json}"), { status: 401 })) };
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    const error = await asUser(() => subscriptionFirst({ call, fallback: api }).create(plain)).catch((e) => e);

    expect(claudeFailureMessage(error)).toBe("Claude CLI exited; the Claude API key was rejected too");
    expect(claudeFailureMessage(Object.assign(new Error("x"), { status: 401 }))).toBe(
      "The Claude API key was rejected",
    );
    expect(claudeFailureMessage(new Error("socket"))).toBe("Claude couldn't be reached; try again");
  });
});

describe("dailyTokenCap", () => {
  it("stops calls once today's tokens reach the limit and asks from UTC midnight", async () => {
    const api = fallback();
    const used = vi.fn().mockReturnValueOnce(999).mockReturnValueOnce(1000);
    const capped = dailyTokenCap(api, used, 1000, () => new Date("2026-11-28T15:00:00Z"));
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };

    await expect(capped.create(plain)).resolves.toBe(apiReply);
    await expect(capped.create(plain)).rejects.toBeInstanceOf(ClaudeDailyLimitError);
    expect(used).toHaveBeenCalledWith("2026-11-28T00:00:00.000Z");
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("past the limit, asks the ChatGPT login alone; says the limit when that fails too", async () => {
    const api = fallback();
    const call = vi
      .fn()
      .mockResolvedValueOnce({ provider: "fallback", text: '{"items":[]}', usage: null })
      .mockRejectedValue(new JobOpsError(503, "SERVICE_UNAVAILABLE", "ChatGPT is 51% used"));
    const capped = dailyTokenCap(api, () => 1000, 1000, undefined, withoutClaude(call));

    const reply = await asUser(() => capped.create(mapParams));
    expect(reply.model).toBe("subscription:fallback");
    expect(call.mock.calls[0]?.[1]).toMatchObject({ skipClaude: true });
    await expect(asUser(() => capped.create(mapParams))).rejects.toBeInstanceOf(
      ClaudeDailyLimitError,
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it("past the limit, still finishes the application that's running, and starts no other", async () => {
    const api = fallback();
    const lately = vi.fn((jobId: string) => (jobId === "running" ? 500 : 0));
    const capped = dailyTokenCap(api, () => 1000, 1000, () => new Date("2026-12-14T12:00:00Z"), null, lately);
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    await expect(withAiJob({ jobId: "running" }, () => capped.create(plain))).resolves.toBe(apiReply);
    expect(lately).toHaveBeenCalledWith("running", "2026-12-14T11:30:00.000Z");
    await expect(withAiJob({ jobId: "next" }, () => capped.create(plain))).rejects.toBeInstanceOf(ClaudeDailyLimitError);
  });

  it("counts the signed-in user's logged tokens since a time", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-cap-test-"));
    try {
      let at = new Date("2026-11-27T23:00:00Z");
      const calls = createAiCallStore({ db: openStore(":memory:"), dir, now: () => at });
      const log = (user: string, input: number, output: number) =>
        runAsUser(user, () =>
          calls.record({
            context: { purpose: "tell" },
            model: "m",
            request: {},
            usage: { model: "m", inputTokens: input, outputTokens: output, cost: null },
            durationMs: 1,
          }),
        );
      log("u1", 500, 50); // yesterday
      at = new Date("2026-11-28T09:00:00Z");
      log("u1", 300, 20);
      log("u2", 9999, 1);
      expect(runAsUser("u1", () => calls.tokensUsedSince("2026-11-28T00:00:00.000Z"))).toBe(320);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops one application at its own budget, and no other", async () => {
    const api = fallback();
    const used = vi.fn((jobId: string) => (jobId === "stuck" ? JOB_TOKEN_BUDGET : 0));
    const capped = jobTokenCap(api, used, () => new Date("2026-12-13T12:00:00Z"));
    const plain = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    await expect(withAiJob({ jobId: "stuck" }, () => capped.create(plain))).rejects.toThrow(/budget/);
    expect(used).toHaveBeenCalledWith("stuck", "2026-12-12T12:00:00.000Z");
    await expect(withAiJob({ jobId: "fine" }, () => capped.create(plain))).resolves.toBe(apiReply);
    await expect(capped.create(plain)).resolves.toBe(apiReply);
  });

  it("is off at 0", () => {
    const api = fallback();
    expect(dailyTokenCap(api, () => 1e9, 0)).toBe(api);
  });
});
