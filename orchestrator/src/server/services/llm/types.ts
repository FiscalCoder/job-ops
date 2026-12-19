export type LlmProvider =
  | "atlascloud"
  | "litellm"
  | "openrouter"
  | "orcarouter"
  | "requesty"
  | "api_route"
  | "lmstudio"
  | "ollama"
  | "openai"
  | "anthropic"
  | "openai_compatible"
  | "glm"
  | "gemini"
  | "gemini_cli"
  | "claude_cli"
  | "codex";

export type ResponseMode = "json_schema" | "json_object" | "text" | "none";

export interface JsonSchemaDefinition {
  name: string;
  schema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
}

export type LlmContentPart =
  | { type: "text"; text: string }
  | {
      type: "image";
      imageUrl: string;
      mediaType: "image/png" | "image/jpeg" | "image/webp";
      name?: string;
    };

export type LlmMessageContent = string | LlmContentPart[];

export interface LlmMessage {
  role: "user" | "system" | "assistant";
  content: LlmMessageContent;
}

export interface LlmRequestOptions<_T> {
  /** The model to use (e.g., 'google/gemini-3-flash-preview') */
  model: string;
  /** The prompt messages to send */
  messages: LlmMessage[];
  /** JSON schema for structured output */
  jsonSchema: JsonSchemaDefinition;
  /** Number of retries on parsing failures (default: 0) */
  maxRetries?: number;
  /** Delay between retries in ms (default: 500) */
  retryDelayMs?: number;
  /** Job ID for logging purposes */
  jobId?: string;
  /** Optional abort signal for cancellation */
  signal?: AbortSignal;
  /** Fork: a person is waiting, so a usage limit goes straight to the fallbacks. */
  interactive?: boolean;
  /** Fork: subscription accounts of these kinds sit this call out. */
  skipProviders?: readonly ("claude_cli" | "codex")[];
}

export interface LlmResult<T> {
  success: true;
  data: T;
}

export interface LlmError {
  success: false;
  error: string;
  status?: number;
}

export type LlmResponse<T> = LlmResult<T> | LlmError;

export type LlmValidationResult = {
  valid: boolean;
  message: string | null;
  username?: string | null;
};

export type LlmServiceOptions = {
  provider?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  allowEnvironmentCredentials?: boolean;
  allowCliProviders?: boolean;
};

export type ProviderStrategy = {
  provider: LlmProvider;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  modes: ResponseMode[];
  validationPaths: string[];
  buildRequest: (args: {
    mode: ResponseMode;
    baseUrl: string;
    apiKey: string | null;
    model: string;
    messages: LlmRequestOptions<unknown>["messages"];
    jsonSchema: JsonSchemaDefinition;
  }) => { url: string; headers: Record<string, string>; body: unknown };
  extractText: (response: unknown) => string | null;
  isCapabilityError: (args: {
    mode: ResponseMode;
    status?: number;
    body?: string;
  }) => boolean;
  getValidationUrls: (args: {
    baseUrl: string;
    apiKey: string | null;
  }) => string[];
};

export interface LlmApiError extends Error {
  status?: number;
  body?: string;
  retryAfterMs?: number;
}

export function getLlmMessageText(content: LlmMessageContent): string {
  if (typeof content === "string") return content;
  return content
    .map((part) =>
      part.type === "text"
        ? part.text
        : `[Attached image: ${part.name || part.mediaType}]`,
    )
    .join("\n");
}

export function hasImageInput(messages: LlmMessage[]): boolean {
  return messages.some(
    (message) =>
      typeof message.content !== "string" &&
      message.content.some((part) => part.type === "image"),
  );
}
