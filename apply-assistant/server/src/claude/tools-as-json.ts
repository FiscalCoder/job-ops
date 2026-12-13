import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/**
 * Tool calls over a route that only answers with JSON (the Claude CLI): the tools are described
 * in the system prompt, Claude replies with the calls to run, and that reply is turned back into
 * the tool_use blocks the caller (operate.ts) already reads. The computer toolset has no schema
 * of its own here, so the few of its members a form field needs are listed.
 */

const COMPUTER: Readonly<Record<string, string>> = {
  left_click: "coordinate [x, y] in the screenshot's pixels",
  type: "text, typed where the cursor is",
  key: 'text: one key, like "Return", "Tab", "Escape", "Down", "ctrl+a"',
  scroll: "coordinate, scroll_direction (up or down), scroll_amount (1 to 10)",
  wait: "duration in seconds (at most 2)",
  screenshot: "nothing else: shows the page and a fresh outline",
};

type Tools = NonNullable<Anthropic.MessageCreateParams["tools"]>;
interface Tool {
  readonly name: string;
  readonly toolset: "computer" | null;
  readonly help: string;
}

/** The tools as Claude is told them; null when one can't be offered this way. */
export function describedTools(tools: Tools): readonly Tool[] | null {
  const all = tools.map((tool): readonly Tool[] | null => {
    if (tool.type?.startsWith("computer_toolset"))
      return Object.entries(COMPUTER).map(([name, help]) => ({ name, toolset: "computer", help }));
    if (!("input_schema" in tool)) return null;
    const inputs = Object.keys((tool.input_schema.properties ?? {}) as object).join(", ");
    return [{ name: tool.name, toolset: null, help: `${tool.description ?? ""} Inputs: ${inputs}` }];
  });
  return all.some((t) => t === null) ? null : all.flatMap((t) => t ?? []);
}

export const toolsPrompt = (tools: readonly Tool[]): string =>
  `You act through calls, returned as JSON: "say" (a short note) and "calls", run in order. Leave out inputs a call doesn't use. Finish each round of actions with a screenshot call, so you see what they did.
Calls:
${tools.map((t) => `- ${t.name}: ${t.help}`).join("\n")}`;

export const toolsSchema = (tools: readonly Tool[]): Record<string, unknown> => ({
  type: "object",
  additionalProperties: false,
  required: ["say", "calls"],
  properties: {
    say: { type: "string" },
    calls: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: {
          name: { type: "string", enum: tools.map((t) => t.name) },
          ref: { type: "string" },
          action: { type: "string" },
          text: { type: "string" },
          value: { type: "string" },
          coordinate: { type: "array", items: { type: "number" } },
          scroll_direction: { type: "string" },
          scroll_amount: { type: "number" },
          duration: { type: "number" },
        },
      },
    },
  },
});

const replySchema = z.object({
  say: z.string().default(""),
  calls: z.array(z.object({ name: z.string().min(1) }).passthrough()).max(10),
});

/** Claude's JSON reply as the text and tool_use blocks of an ordinary Message. */
export function toolBlocks(text: string, tools: readonly Tool[]): Anthropic.ContentBlock[] {
  const { say, calls } = replySchema.parse(JSON.parse(text));
  const toolsets = new Map(tools.map((t) => [t.name, t.toolset]));
  return [
    ...(say.trim() ? [{ type: "text", text: say, citations: null }] : []),
    ...calls.map(({ name, ...input }) => ({
      type: "tool_use",
      id: `call_${randomUUID()}`,
      name,
      input,
      ...(toolsets.get(name) ? { toolset_name: toolsets.get(name) } : {}),
    })),
  ] as unknown as Anthropic.ContentBlock[];
}

type Part = Anthropic.TextBlockParam | Anthropic.ImageBlockParam;

/**
 * The conversation with its tool_use and tool_result blocks as plain text and pictures. Only
 * the newest picture of the page is kept: every earlier one would be paid for again each round.
 */
export function plainMessages(
  messages: readonly Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const names = new Map<string, string>();
  const plain = messages.map((message): { role: "user" | "assistant"; content: Part[] } => {
    const role = message.role as "user" | "assistant";
    if (typeof message.content === "string")
      return { role, content: [{ type: "text", text: message.content }] };
    const uses = message.content.filter((b) => b.type === "tool_use");
    for (const use of uses) names.set(use.id, use.name);
    if (role === "assistant") {
      const say = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ");
      const calls = uses.map((u) => ({ name: u.name, ...(u.input as object) }));
      return { role, content: [{ type: "text", text: JSON.stringify({ say, calls }) }] };
    }
    const content = message.content.flatMap((block): Part[] => {
      if (block.type === "text" || block.type === "image") return [block];
      if (block.type !== "tool_result") return [];
      const inner = typeof block.content === "string" ? [] : (block.content ?? []);
      const said =
        typeof block.content === "string"
          ? block.content
          : inner.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
      const name = names.get(block.tool_use_id) ?? "call";
      return [
        { type: "text", text: `${name} ${block.is_error ? "failed" : "done"}: ${said}` },
        ...inner.flatMap((b) => (b.type === "image" ? [b] : [])),
      ];
    });
    return { role, content };
  });
  const last = plain
    .flatMap((m) => m.content)
    .filter((p) => p.type === "image")
    .at(-1);
  return plain.map((m) => ({
    role: m.role,
    content: m.content.map((p) =>
      p.type === "image" && p !== last
        ? { type: "text" as const, text: "(an earlier screenshot)" }
        : p,
    ),
  }));
}
