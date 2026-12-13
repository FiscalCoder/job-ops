import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import {
  JobOpsError,
  type SubscriptionCallBody,
  type SubscriptionReply,
} from "../jobops/client.js";
import { currentUserToken } from "../store/owner.js";
import { ClaudeKeyMissingError } from "./access.js";
import { currentAiContext } from "./ai-context.js";
import type { MessagesApi } from "./answerer.js";
import { ClaudeDailyLimitError } from "./daily-cap.js";

/**
 * Claude through the signed-in user's own Claude subscription (Job Ops runs the Claude CLI,
 * then their ChatGPT login and API fallback), with the API key (`fallback`) for anything that
 * route can't do or when all of it fails.
 * Replies are ordinary Messages; their model is prefixed "subscription:" so they're logged
 * with their tokens but no price (pricing.ts knows no such model).
 */

export const SUBSCRIPTION_MODEL_PREFIX = "subscription:";
const MAX_REASON = 300;
const EFFORTS = new Set(["low", "medium", "high"]);
const TEXT_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
  additionalProperties: false,
};

class Unsupported extends Error {}

/** Every way to ask failed; the message says why, for the person. */
export class ClaudeUnavailableError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = "ClaudeUnavailableError";
  }
}

const isKeyRejected = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return !(error instanceof JobOpsError) && (status === 401 || status === 403);
};

function unavailable(subscriptionError: unknown, apiError: unknown): ClaudeUnavailableError {
  const reason =
    subscriptionError instanceof JobOpsError
      ? subscriptionError.message.slice(0, MAX_REASON)
      : subscriptionError instanceof TypeError
        ? "Job Ops couldn't be reached"
        : "The AI's reply wasn't usable";
  const api =
    apiError instanceof ClaudeKeyMissingError
      ? ""
      : isKeyRejected(apiError)
        ? "; the Claude API key was rejected too"
        : "; the Claude API failed too";
  return new ClaudeUnavailableError(`${reason}${api}`, apiError);
}

/** Why a Claude call failed, when it's something the person can act on; else null. */
export function claudeFailureReason(error: unknown): string | null {
  if (
    error instanceof ClaudeUnavailableError ||
    error instanceof ClaudeDailyLimitError ||
    error instanceof ClaudeKeyMissingError
  )
    return error.message;
  return isKeyRejected(error) ? "The Claude API key was rejected" : null;
}

export const claudeFailureMessage = (error: unknown): string =>
  claudeFailureReason(error) ?? "Claude couldn't be reached; try again";

type CallBody = SubscriptionCallBody;
type Content = Exclude<CallBody["messages"][number]["content"], string>;

function systemText(system: Anthropic.MessageCreateParams["system"]): string | undefined {
  if (!system) return undefined;
  return typeof system === "string" ? system : system.map((block) => block.text).join("\n\n");
}

function contentOf(content: Anthropic.MessageParam["content"]): string | Content {
  if (typeof content === "string") return content;
  return content.map((block) => {
    if (block.type === "text") return { type: "text" as const, text: block.text };
    if (block.type === "image" && block.source.type === "base64")
      return { type: "image" as const, mediaType: block.source.media_type, data: block.source.data };
    throw new Unsupported(`a ${block.type} block`);
  });
}

/** The CLI call for these params; throws Unsupported for what it can't do (tools, documents). */
export function toSubscriptionCall(
  params: Anthropic.MessageCreateParamsNonStreaming,
): { body: CallBody; wrapped: boolean } {
  if (params.tools?.length) throw new Unsupported("tools");
  const config = (params as { output_config?: { effort?: string; format?: { type?: string; schema?: unknown } } })
    .output_config;
  const schema =
    config?.format?.type === "json_schema" && config.format.schema
      ? (config.format.schema as Record<string, unknown>)
      : null;
  const system = systemText(params.system);
  const effort = config?.effort && EFFORTS.has(config.effort) ? config.effort : undefined;
  return {
    body: {
      model: params.model,
      purpose: currentAiContext().purpose,
      ...(effort ? { effort: effort as CallBody["effort"] } : {}),
      ...(system ? { system } : {}),
      messages: params.messages.map((m) => {
        if (m.role !== "user" && m.role !== "assistant") throw new Unsupported(`a ${m.role} turn`);
        return { role: m.role, content: contentOf(m.content) };
      }),
      schema: schema ?? TEXT_SCHEMA,
    },
    wrapped: !schema,
  };
}

/** The CLI's reply as a Message the callers already read. */
export function toMessage(model: string, reply: SubscriptionReply, wrapped: boolean): Anthropic.Message {
  const text = wrapped ? String((JSON.parse(reply.text) as { text?: unknown }).text ?? "") : reply.text;
  if (!text.trim()) throw new Error("The reply was empty");
  const usage = reply.usage ?? {};
  return {
    id: `sub_${randomUUID()}`,
    type: "message",
    role: "assistant",
    model: `${SUBSCRIPTION_MODEL_PREFIX}${reply.provider === "fallback" ? "fallback" : model}`,
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: usage.input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
    },
  } as unknown as Anthropic.Message;
}

/** The user's ChatGPT login (or API fallback) alone, for when Claude's daily share is used up. */
export function withoutClaude(
  call: (token: string, body: CallBody) => Promise<SubscriptionReply>,
): MessagesApi {
  return {
    async create(params) {
      const token = currentUserToken();
      if (!token) throw new Unsupported("a call without a signed-in user");
      const { body, wrapped } = toSubscriptionCall(params);
      return toMessage(params.model, await call(token, { ...body, skipClaude: true }), wrapped);
    },
  };
}

export function subscriptionFirst(deps: {
  readonly call: (token: string, body: CallBody) => Promise<SubscriptionReply>;
  /** The API key route (the user's own or the admin's); also used when the subscription fails. */
  readonly fallback: MessagesApi;
  readonly log?: (line: string) => void;
}): MessagesApi {
  const log = deps.log ?? (() => {});

  return {
    async create(params) {
      const token = currentUserToken();
      if (!token) return deps.fallback.create(params);
      let call: ReturnType<typeof toSubscriptionCall>;
      try {
        call = toSubscriptionCall(params);
      } catch (error) {
        if (error instanceof Unsupported) return deps.fallback.create(params);
        throw error;
      }
      try {
        return toMessage(params.model, await deps.call(token, call.body), call.wrapped);
      } catch (error) {
        const status = (error as { status?: unknown }).status;
        log(`[claude] subscription call failed (${String(status ?? "")} ${error instanceof Error ? error.message : String(error)}); using the API key`);
        try {
          return await deps.fallback.create(params);
        } catch (apiError) {
          throw unavailable(error, apiError);
        }
      }
    },
  };
}
