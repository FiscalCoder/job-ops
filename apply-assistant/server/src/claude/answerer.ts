import type Anthropic from "@anthropic-ai/sdk";
import type { ClaudeAnswersRepo } from "../store/claude-answers-repo.js";
import {
  ACT_SCHEMA,
  ACT_SYSTEM,
  type ActAnswer,
  type ActRequest,
  actPrompt,
  checkActReply,
} from "./act.js";
import { withAiPurpose } from "./ai-context.js";
import { factSources, unverifiedAnswer, unverifiedFacts } from "./fact-guard.js";
import { cantTake } from "../plan/planner.js";
import { type ClaudeUsage, usageOfMessage } from "./pricing.js";
import {
  type ClaudeAnswer,
  type AnswerFacts,
  cacheKey,
  checkMapItem,
  DRAFT_SYSTEM,
  draftPromptBlocks,
  factsFor,
  isWritten,
  keptKey,
  MAP_SCHEMA,
  MAP_SYSTEM,
  MAX_DRAFT_CHARS,
  mapPromptBlocks,
  parseMapReply,
  type Question,
  type QuestionContext,
  questionForPrompt,
  resumeForPrompt,
  stillHolds,
} from "./questions.js";
import {
  checkRepairReply,
  REPAIR_SCHEMA,
  REPAIR_SYSTEM,
  type RepairAnswer,
  type RepairRequest,
  repairPrompt,
} from "./repair.js";
import {
  checkTellReply,
  TELL_SCHEMA,
  TELL_SYSTEM,
  type TellAnswer,
  TellRejectedError,
  tellPrompt,
} from "./tell.js";

/**
 * A draft with what in it your resume and saved answers don't back. The posting names the
 * employer and role but never vouches for a claim: its text lists exactly the skills a draft
 * might borrow.
 */
function factChecked(
  answer: ClaudeAnswer,
  question: Question,
  context: QuestionContext,
): ClaudeAnswer {
  if (answer.kind !== "draft") return answer;
  const sources = factSources([
    resumeForPrompt(context.resume),
    questionForPrompt(question),
    context.job.title,
    context.job.employer,
    ...context.bank.values(),
  ]);
  const unverified = unverifiedAnswer(question.label, answer.value, sources);
  return unverified.length > 0 ? { ...answer, unverified } : answer;
}

/**
 * Answers the questions the rules don't recognise: one mapping call (Haiku) for all of a form's
 * questions, then one drafting call (Sonnet) per question that needs a written answer. Every
 * reply is checked (questions.ts) and cached; nothing here decides what gets submitted.
 */

/** Told about every call Claude actually made (cached answers make none). */
export type UsageListener = (usage: ClaudeUsage) => void;

export interface QuestionAnswerer {
  answer(
    questions: readonly Question[],
    context: QuestionContext,
    onUsage?: UsageListener,
  ): Promise<ReadonlyMap<string, ClaudeAnswer>>;
  /** Whether `answer` would reply from earlier answers alone, without a Claude call. */
  hasAnswers?(questions: readonly Question[], context: QuestionContext): boolean;
  /** The ones answered before, without a Claude call (Claude is off, or the day's share is used). */
  saved?(questions: readonly Question[], context: QuestionContext): ReadonlyMap<string, ClaudeAnswer>;
  /** "Tell agent": one field, answered your way. Throws when the proposal doesn't fit. */
  tell(
    question: Question,
    instruction: string,
    context: QuestionContext,
    onUsage?: UsageListener,
  ): Promise<TellAnswer>;
  /** Any company's form: steps that set one field the extension couldn't fill by itself. */
  act(request: ActRequest, onUsage?: UsageListener): Promise<ActAnswer>;
  /** A page the site refused: which fields to set to what, for the extension's filler. */
  repair(
    request: RepairRequest,
    context: QuestionContext,
    onUsage?: UsageListener,
  ): Promise<RepairAnswer>;
  /** Why Claude is off for the signed-in user (no Claude key); null or absent when it's on. */
  unavailable?(): string | null;
}

/** The one SDK call used (the real client's `messages`, or a fake in tests). */
export interface MessagesApi {
  create(
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message>;
}

export interface AnswererOptions {
  readonly messages: MessagesApi;
  /** Why Claude is off for the signed-in user (see access.ts); absent: always on. */
  readonly unavailable?: () => string | null;
  readonly cache: ClaudeAnswersRepo;
  readonly mapModel: string;
  readonly draftModel: string;
  readonly log?: (line: string) => void;
}

type Cached = ClaudeAnswer | { kind: "write" };

const MAP_MAX_TOKENS = 8_000;
const DRAFT_MAX_TOKENS = 4_000;

export class ClaudeReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeReplyError";
  }
}

function replyText(message: Anthropic.Message): string {
  if (message.stop_reason === "max_tokens")
    throw new ClaudeReplyError("Claude's reply was cut off");
  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
  if (!text) throw new ClaudeReplyError("Claude's reply was empty");
  return text;
}

const AGAIN =
  'You gave these a saved answer as "bank", but the field can\'t take it as it is (it isn\'t Yes or No, or none of the choices). Don\'t use "bank": work the answer out from the saved answers and give it as "answer" (Yes or No, or one of the choices copied exactly), or "unknown" when they don\'t settle it.';

export function createClaudeAnswerer(
  options: AnswererOptions,
): QuestionAnswerer {
  const { messages, cache, mapModel, draftModel } = options;
  const log = options.log ?? (() => {});

  const usage = (
    what: string,
    message: Anthropic.Message,
    onUsage: UsageListener,
  ) => {
    log(
      `[claude] ${what} ${message.model}: ${message.usage.input_tokens} in / ${message.usage.output_tokens} out`,
    );
    onUsage(usageOfMessage(message));
  };

  /** Kept twice: for exactly what was sent, and for this job while the facts behind it hold. */
  const keep = (purpose: "map" | "draft", question: Question, context: QuestionContext, answer: Cached, model: string) => {
    cache.save(cacheKey(purpose, model, question, context), answer, model);
    if (answer.kind !== "unknown")
      cache.save(keptKey(purpose, question, context), { answer, facts: factsFor(context) }, model);
  };

  /** The answer given before: to exactly this, else on this job when nothing it rests on changed. */
  const recall = (purpose: "map" | "draft", question: Question, context: QuestionContext): Cached | null => {
    const exact = cache.get(cacheKey(purpose, purpose === "map" ? mapModel : draftModel, question, context));
    if (exact) return exact as Cached;
    const kept = cache.get(keptKey(purpose, question, context)) as { answer: Cached; facts: AnswerFacts } | null;
    if (!kept || kept.answer.kind === "unknown") return null;
    if (kept.answer.kind === "bank" && !context.bank.get(kept.answer.key)?.trim()) return null;
    return stillHolds(question, kept.answer.kind, kept.facts, factsFor(context)) ? kept.answer : null;
  };

  /** A written answer from before that the form's field can hold. */
  const recallDraft = (question: Question, context: QuestionContext): ClaudeAnswer | null => {
    const draft = recall("draft", question, context) as ClaudeAnswer | null;
    return draft?.kind === "draft" && question.maxChars && draft.value.length > question.maxChars ? null : draft;
  };

  /** One call; then once more for those given a saved answer the field can't take. */
  async function map(
    questions: readonly Question[],
    context: QuestionContext,
    onUsage: UsageListener,
  ): Promise<Map<string, Cached>> {
    const first = await mapOnce(questions, context, onUsage);
    const misfits = questions.filter((q) => {
      const answer = first.get(q.ref);
      return answer?.kind === "bank" && q.type !== "multiselect" && cantTake(q.label, q.options, answer.key, context.bank.get(answer.key) ?? "");
    });
    if (!misfits.length) return first;
    const again = await mapOnce(misfits, context, onUsage, AGAIN).catch(() => new Map<string, Cached>());
    const better = new Map([...again].filter(([, answer]) => answer.kind === "answer"));
    for (const q of misfits) {
      const answer = better.get(q.ref);
      if (answer) keep("map", q, context, answer, mapModel);
    }
    return new Map([...first, ...better]);
  }

  async function mapOnce(
    questions: readonly Question[],
    context: QuestionContext,
    onUsage: UsageListener,
    note?: string,
  ): Promise<Map<string, Cached>> {
    const message = await withAiPurpose("map-questions", () =>
      messages.create({
        model: mapModel,
        max_tokens: MAP_MAX_TOKENS,
        system: MAP_SYSTEM,
        messages: [
          {
            role: "user",
            content: [...mapPromptBlocks(questions, context), ...(note ? [{ type: "text" as const, text: note }] : [])],
          },
        ],
        output_config: {
          effort: "low",
          format: { type: "json_schema", schema: MAP_SCHEMA },
        },
      }),
    );
    usage(`mapped ${questions.length} question(s)`, message, onUsage);
    const declined = message.stop_reason === "refusal";
    const items = declined ? [] : parseMapReply(replyText(message));
    return new Map(
      questions.map((q) => {
        const checked: Cached = declined
          ? {
              kind: "unknown",
              why: "Claude declined to answer",
              model: mapModel,
            }
          : checkMapItem(
              q,
              items.find((i) => i.ref === q.ref),
              mapModel,
            );
        if (!declined && !note) keep("map", q, context, checked, mapModel);
        return [q.ref, checked];
      }),
    );
  }

  async function draft(
    question: Question,
    context: QuestionContext,
    onUsage: UsageListener,
  ): Promise<ClaudeAnswer> {
    const cached = recallDraft(question, context);
    if (cached) return factChecked(cached, question, context);
    const write = async (again = "") => {
      const reply = await withAiPurpose("draft-answer", () =>
        messages.create({
          model: draftModel,
          max_tokens: DRAFT_MAX_TOKENS,
          system: DRAFT_SYSTEM,
          messages: [
            {
              role: "user",
              content: [...draftPromptBlocks(question, context), ...(again ? [{ type: "text" as const, text: again }] : [])],
            },
          ],
          output_config: { effort: "low" },
        }),
      );
      usage("drafted 1 answer", reply, onUsage);
      return reply;
    };
    let message = await write();
    const claims = (reply: typeof message) => {
      const checked = factChecked({ kind: "draft", value: replyText(reply), model: draftModel }, question, context);
      return (checked.kind === "draft" && checked.unverified) || [];
    };
    const unbacked = message.stop_reason === "refusal" ? [] : claims(message);
    if (unbacked.length) {
      const second = await write(
        `<previous_answer>\n${replyText(message)}\n</previous_answer>\nNothing the candidate gave backs these in it: ${unbacked.slice(0, 12).join(", ")}. Write it again without them.`,
      ).catch(() => null);
      if (second && second.stop_reason !== "refusal" && claims(second).length < unbacked.length) message = second;
    }
    if (message.stop_reason === "refusal")
      return {
        kind: "unknown",
        why: "Claude declined to draft this",
        model: draftModel,
      };
    const answer: ClaudeAnswer = {
      kind: "draft",
      value: replyText(message).slice(0, MAX_DRAFT_CHARS),
      model: draftModel,
    };
    keep("draft", question, context, answer, draftModel);
    return factChecked(answer, question, context);
  }

  return {
    unavailable: () => options.unavailable?.() ?? null,
    async act(request, onUsage = () => {}) {
      // Reading a widget's markup is harder than answering: the drafting model.
      const message = await withAiPurpose("act-field", () =>
        messages.create({
          model: draftModel,
          max_tokens: DRAFT_MAX_TOKENS,
          system: ACT_SYSTEM,
          messages: [{ role: "user", content: actPrompt(request) }],
          output_config: {
            effort: "low",
            format: { type: "json_schema", schema: ACT_SCHEMA },
          },
        }),
      );
      usage("worked out steps for 1 field", message, onUsage);
      if (message.stop_reason === "refusal")
        throw new TellRejectedError("Claude declined to operate this field");
      return checkActReply(replyText(message), draftModel);
    },

    async repair(request, context, onUsage = () => {}) {
      const message = await withAiPurpose("repair-page", () =>
        messages.create({
          model: draftModel,
          max_tokens: DRAFT_MAX_TOKENS,
          system: REPAIR_SYSTEM,
          messages: [{ role: "user", content: repairPrompt(request, context) }],
          output_config: {
            effort: "low",
            format: { type: "json_schema", schema: REPAIR_SCHEMA },
          },
        }),
      );
      usage("worked out fixes for 1 refused page", message, onUsage);
      if (message.stop_reason === "refusal")
        throw new TellRejectedError("Claude declined to fix this page");
      const answer = checkRepairReply(request, replyText(message), draftModel);
      // Text it wrote (rather than reworded from what was there) may only say what you have said.
      return {
        ...answer,
        fixes: answer.fixes.filter(({ ref, value }) => {
          const field = request.fields.find((f) => f.ref === ref);
          if (!field || field.options.length) return true;
          if (field.kind !== "textarea" && field.shown.trim()) return true;
          const sources = factSources([
            resumeForPrompt(context.resume),
            field.label,
            field.shown,
            context.job.title,
            context.job.employer,
            ...context.bank.values(),
          ]);
          return unverifiedFacts(value, sources).length === 0;
        }),
      };
    },

    async tell(question, instruction, context, onUsage = () => {}) {
      // Long-answer fields get the drafting model; everything else the quick one.
      const model = question.type === "textarea" ? draftModel : mapModel;
      const message = await withAiPurpose("tell", () =>
        messages.create({
          model,
          max_tokens: DRAFT_MAX_TOKENS,
          system: TELL_SYSTEM,
          messages: [
            {
              role: "user",
              content: tellPrompt(question, instruction, context),
            },
          ],
          output_config: {
            effort: "low",
            format: { type: "json_schema", schema: TELL_SCHEMA },
          },
        }),
      );
      usage("answered 1 field as told", message, onUsage);
      if (message.stop_reason === "refusal")
        throw new TellRejectedError("Claude declined to answer this");
      return checkTellReply(question, replyText(message), model);
    },

    hasAnswers(questions, context) {
      return questions.every((q) => {
        if (isWritten(q)) return recallDraft(q, context) !== null;
        const mapped = recall("map", q, context);
        return mapped !== null && (mapped.kind !== "write" || recallDraft(q, context) !== null);
      });
    },

    saved(questions, context) {
      return new Map(
        questions.flatMap((q): [string, ClaudeAnswer][] => {
          const mapped = isWritten(q) ? null : recall("map", q, context);
          if (mapped && mapped.kind !== "write") return [[q.ref, mapped]];
          const draft = mapped || isWritten(q) ? recallDraft(q, context) : null;
          return draft ? [[q.ref, factChecked(draft, q, context)]] : [];
        }),
      );
    },

    async answer(questions, context, onUsage = () => {}) {
      if (questions.length === 0) return new Map();
      const known = new Map<string, Cached>();
      for (const q of questions) {
        const cached = recall("map", q, context);
        if (cached) known.set(q.ref, cached);
      }
      const fresh = questions.filter((q) => !known.has(q.ref) && !isWritten(q));
      const mapped =
        fresh.length > 0
          ? await map(fresh, context, onUsage)
          : new Map<string, Cached>();

      const results = new Map<string, ClaudeAnswer>();
      for (const q of questions) {
        const step = known.get(q.ref) ?? mapped.get(q.ref);
        if (!step && !isWritten(q)) continue;
        results.set(
          q.ref,
          !step || step.kind === "write" ? await draft(q, context, onUsage) : step,
        );
      }
      return results;
    },
  };
}
