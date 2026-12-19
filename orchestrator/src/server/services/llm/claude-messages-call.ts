import { logger } from "@infra/logger";
import { recordLlmUsageSafely } from "@server/services/ai-spend/usage-recorder";
import type { ClaudeCliClient } from "./claude-cli/client";
import { getLlmErrorStatus } from "./claude-cli/errors";
import { callJsonWithFallback } from "./fallback";
import type { PrimaryService } from "./subscription-fallback";
import type { LlmRequestOptions, LlmResponse } from "./types";

export type ClaudeMessagesReply = {
  /** "fallback": Claude couldn't, so the ChatGPT login or API fallback answered. */
  provider: "claude_cli" | "fallback";
  text: string;
  usage: unknown;
};

/**
 * Fork: one apply-assistant call on the caller's Claude login, then their ChatGPT
 * login and API fallback. A failure carries Claude's own reason when it was asked.
 * `skipClaude`: the caller has used its Claude share, so only the rest may answer.
 */
export async function callClaudeMessages(
  options: LlmRequestOptions<unknown>,
  purpose: string,
  client: ClaudeCliClient,
  skipClaude = false,
): Promise<LlmResponse<ClaudeMessagesReply>> {
  let claudeReply: ClaudeMessagesReply | null = null;
  let claudeError: string | null = null;
  const claude: PrimaryService = {
    getProvider: () => "claude_cli",
    callJson: async <T>(call: LlmRequestOptions<T>) => {
      if (skipClaude) {
        return { success: false, error: "Claude was skipped for this call" };
      }
      try {
        const { text, usage } = await client.callJson(call);
        recordLlmUsageSafely({
          provider: "claude_cli",
          baseUrl: "",
          model: call.model,
          feature: `apply:${purpose}`,
          response: { usage },
        });
        claudeReply = { provider: "claude_cli", text, usage: usage ?? null };
        return { success: true, data: claudeReply as T };
      } catch (error) {
        claudeError = error instanceof Error ? error.message : String(error);
        logger.warn("Subscription Claude call failed", {
          purpose,
          message: claudeError,
        });
        return {
          success: false,
          error: claudeError,
          status: getLlmErrorStatus(error),
        };
      }
    },
  };
  const result = await callJsonWithFallback<unknown>(claude, {
    ...options,
    interactive: true,
    ...(skipClaude ? { skipProviders: ["claude_cli"] as const } : {}),
  });
  if (!result.success) {
    return { ...result, error: claudeError ?? result.error };
  }
  return {
    success: true,
    data: claudeReply ?? {
      provider: "fallback",
      text: JSON.stringify(result.data),
      usage: null,
    },
  };
}
