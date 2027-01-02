import { ATS_NAMES } from "../ats.js";
import type { ActAnswer, ActRequest } from "../claude/act.js";
import type { QuestionAnswerer } from "../claude/answerer.js";
import { claudeOff } from "../claude/off.js";
import { claudeFailureReason } from "../claude/subscription.js";
import type { ClaudeAnswer } from "../claude/questions.js";
import {
  isAnswerable,
  type Question,
  toQuestion,
} from "../claude/questions.js";
import type { RepairAnswer, RepairRequest } from "../claude/repair.js";
import type { TellAnswer } from "../claude/tell.js";
import { mergePageMap, type PageMapper } from "../claude/page-map.js";
import { traceUsage } from "../claude/usage-trace.js";
import { currentUser } from "../store/owner.js";
import type { JobOpsApi } from "../jobops/client.js";
import type { AnswerBankRepo } from "../store/answer-bank-repo.js";
import type { ApplyTargetsRepo } from "../store/apply-targets-repo.js";
import type { FillPlansRepo } from "../store/fill-plans-repo.js";
import type { FormSchemasRepo } from "../store/form-schemas-repo.js";
import type { LearnedAnswersRepo } from "../store/learned-answers-repo.js";
import type { TraceRecord } from "../store/trace-store.js";
import { classifyField } from "./classify.js";
import type { FormSchema } from "./form-schema.js";
import { withoutHighSchool } from "./options.js";
import { parseGenericPage } from "./generic-schema.js";
import {
  buildPlan,
  daysForDateAnswers,
  type FillPlan,
  hasRememberedAnswer,
  locationSettles,
  citizenOf,
  type PlanInput,
  type PlanEntry,
  summarise,
} from "./planner.js";
import {
  blocksToAdd,
  cardsOnPage,
  type UsedEntries,
  usedEntries,
} from "./history-blocks.js";
import { normalizeQuestion } from "./question-norm.js";
import { type ChoicePicksRepo, normChoiceText } from "../store/choice-picks-repo.js";
import { withAiJob } from "../claude/ai-context.js";
import { type ResumeFacts, resumeFacts } from "./resume-facts.js";
import { parseFormSchema } from "./schemas.js";
import type { createSettled, SettledField } from "./settled.js";
import { EDUCATION_DATES_KEY, withEducationDates } from "./education-dates.js";
import { tailoredFor } from "./tailored-resume.js";
import {
  entriesToAdd,
  leastNotice,
  parseWorkdayPage,
  type WorkdayPage,
} from "./workday-schema.js";

/**
 * A Workday page's plan, plus the entries to add first: the extension clicks Add that many
 * times in each section, reads the page again and asks for its plan once more.
 */
export type WorkdayPagePlan = FillPlan & {
  readonly add: readonly { section: string; count: number }[];
  /** Company pages: buttons to click first (their marks), the fields that need filling behind them. */
  readonly reveal?: readonly string[];
};

/** The most buttons clicked on a page to show hidden fields. */
const MAX_REVEAL = 6;

/**
 * Builds and stores fill plans. Inputs: the matched Greenhouse posting's stored form, your Job
 * Ops design resume, the answer bank, and the job's location. Rebuilt whenever the form is
 * re-fetched or you change the answer bank.
 */

export class NotPlannableError extends Error {
  constructor(
    readonly jobId: string,
    message: string,
  ) {
    super(message);
    this.name = "NotPlannableError";
  }
}

export interface PlansDeps {
  readonly jobOps: JobOpsApi;
  readonly targets: ApplyTargetsRepo;
  readonly schemas: FormSchemasRepo;
  readonly plans: FillPlansRepo;
  readonly answers: AnswerBankRepo;
  /** Null without an Anthropic key: unrecognised questions then stay "needs you". */
  readonly answerer?: QuestionAnswerer | null;
  readonly log?: (line: string) => void;
  readonly trace?: TraceRecord;
  /** Your answers to earlier forms' questions, reused before asking Claude. */
  readonly learned?: LearnedAnswersRepo;
  /** Claude's map of a company's page before it's planned (null without Claude). */
  readonly pageMapper?: PageMapper | null;
  /** Claude's earlier picks from lists, reused instead of asking again (in memory without it). */
  readonly choicePicks?: ChoicePicksRepo;
  /** What a job's fields took on the page, when that wasn't what was planned. */
  readonly settled?: ReturnType<typeof createSettled>;
}

export interface RebuildResult {
  readonly rebuilt: number;
  /** Left as they were: they'd need a new Claude answer, asked for when the form is opened. */
  readonly waiting: number;
  readonly failed: readonly { jobId: string; reason: string }[];
}

/** A rebuild that may not ask Claude met a question with no earlier answer. */
class NeedsClaudeError extends Error {}

/** Questions about a fact (education, employment): matched, never re-picked by fit. */
const FACTUAL_FIELD =
  /\b(school|college|universit|institut|degree|field of study|major|discipline|speciali[sz]ation|qualification|company|employer)/i;
/** Your school itself: the closest listed one will do when yours isn't listed. */
const SCHOOL_FIELD =
  /^\s*(name of )?(the |your )?(school|college|university|institut(e|ion))( ?(name|or|\/|,|school|college|university|institut(e|ion)))*\s*\*?\s*$/i;
/** What Claude replies when a fact has no matching choice (the field then waits for you). */
const NO_MATCH = "NO MATCH";
/** The planner's reason when a saved answer is none of a dropdown's choices. */
const NO_CHOICE_MATCH = /matches none of the form's choices/i;
/** A preference among places ("What is your preferred work location?", "Preferred office"). */
const PREFERRED_PLACE =
  /\bprefer(red|ence)?\b.{0,30}\b(locations?|cit(y|ies)|offices?|hubs?|places?)\b|\b(locations?|cit(y|ies)|offices?|hubs?)\b.{0,30}\bprefer(red|ence)?\b/i;
/** Whether you may work there: answered from your saved answers only, never picked by closeness. */
const WORK_RIGHTS =
  /\b(legal(ly)?|authori[sz]|permit|eligib|visa|sponsor|citizen|nationalit|right to work|residen)/i;
/** Broader searches Claude may suggest for one answer. */
const MAX_SEARCH_TERMS = 4;
/** Applications whose form pages are remembered (multi-page forms), and pages per form. */
const MAX_FORMS = 200;
const MAX_PAGES = 20;

export function createPlans(deps: PlansDeps) {
  const { jobOps, targets, schemas, plans, answers } = deps;
  const answerer = deps.answerer ?? null;
  const log = deps.log ?? (() => {});
  const trace = deps.trace ?? (() => {});

  /** Claude's answers for the questions the rules leave open (never throws). */
  async function askClaude(
    jobId: string,
    schema: FormSchema,
    context: Parameters<QuestionAnswerer["answer"]>[1],
    learned: PlanInput["learned"],
    savedOnly = false,
  ): Promise<{
    claude?: ReadonlyMap<string, ClaudeAnswer>;
    claudeProblem?: string;
  }> {
    // Only what nothing else answers: not your remembered answers, and not "located in"
    // questions your saved location settles.
    const questions = schema.fields
      .filter((f) => {
        if (!isAnswerable(f) || hasRememberedAnswer(f, learned)) return false;
        if (deps.settled?.has(jobId, f)) return false;
        const { rule } = classifyField(f);
        return (
          rule.kind === "question" ||
          (rule.kind === "located-in" &&
            !locationSettles(rule.place, context.bank)) ||
          (rule.kind === "citizen-of" && !citizenOf(f.label, context.bank))
        );
      })
      .map(toQuestion);
    if (questions.length === 0) return {};
    const off = claudeOff(answerer);
    if (!answerer || off)
      return {
        ...(answerer?.saved ? { claude: answerer.saved(questions, context) } : {}),
        claudeProblem: `No saved answer for this question yet. ${off}`,
      };
    if (savedOnly && !answerer.hasAnswers?.(questions, context))
      throw new NeedsClaudeError();
    try {
      return {
        claude: await answerer.answer(
          questions,
          context,
          traceUsage(trace, jobId),
        ),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(
        `[claude] couldn't answer ${questions.length} question(s): ${reason}`,
      );
      return {
        claudeProblem:
          `${claudeFailureReason(error) ?? "Claude couldn't be reached"}; answer it yourself or rebuild the plan later`,
      };
    }
  }

  /** A field of the job's stored form (Greenhouse, Ashby, Lever), as Claude is asked it. */
  function storedQuestion(jobId: string, ref: string): Question {
    const { target, stored } = formOf(jobId);
    const field = parseFormSchema(target.ats, stored.payload).fields.find(
      (f) => f.ref === ref,
    );
    if (!field)
      throw new NotPlannableError(jobId, "That field isn't on this form");
    return toQuestion(field);
  }

  const bankMap = () => new Map(answers.list().map((a) => [a.key, a.value]));

  /** The job's matched posting and its stored form, or NotPlannableError. */
  function formOf(jobId: string) {
    const target = targets.get(jobId);
    if (
      !target ||
      target.status !== "matched" ||
      !target.boardToken ||
      !target.postingId
    )
      throw new NotPlannableError(
        jobId,
        "This job has no confirmed posting on a supported system yet",
      );
    const stored = schemas.getAny(
      target.ats,
      target.boardToken,
      target.postingId,
    );
    if (!stored)
      throw new NotPlannableError(
        jobId,
        `The ${ATS_NAMES[target.ats]} form hasn't been fetched yet`,
      );
    return { target, stored };
  }

  /** Your remembered answers, Claude for what's left, then the plan. */
  async function planSchema(
    jobId: string,
    schema: FormSchema,
    job: Awaited<ReturnType<JobOpsApi["getJob"]>>,
    resume: ResumeFacts,
    bank: ReadonlyMap<string, string>,
    savedOnly = false,
  ) {
    const learned: PlanInput["learned"] = (label) =>
      deps.learned?.get(normalizeQuestion(label, job.employer)) ?? null;
    const fromClaude = await askClaude(
      jobId,
      schema,
      {
        job: {
          title: job.title,
          employer: job.employer,
          description: job.jobDescription,
        },
        resume,
        bank,
      },
      learned,
      savedOnly,
    );
    const plan = buildPlan({
      schema,
      resume,
      bank,
      jobLocation: job.location,
      learned,
      ...fromClaude,
    });
    return { plan, fromClaude };
  }

  async function buildWith(
    token: string,
    jobId: string,
    baseResume: ResumeFacts,
    bank: ReadonlyMap<string, string>,
    /** Only with Claude's earlier answers; throws NeedsClaudeError when a new one is needed. */
    savedOnly = false,
  ): Promise<FillPlan> {
    const { target, stored } = formOf(jobId);
    const job = await jobOps.getJob(token, jobId);
    const resume = tailoredFor(baseResume, job);
    const schema = parseFormSchema(target.ats, stored.payload);
    const { plan: planned, fromClaude } = await planSchema(
      jobId,
      schema,
      job,
      resume,
      bank,
      savedOnly,
    );
    // A saved answer none of the dropdown's choices words: Claude picks among them (remembered,
    // so rebuilding the plan on every view asks only once).
    const closest = await withClosestChoices(
      jobId,
      schema,
      withSettled(jobId, schema, planned),
      job,
      resume,
      savedOnly,
    );
    const plan = withSettled(jobId, schema, closest);
    const previous = plans.get(jobId)?.plan;
    plans.save(jobId, plan);
    // Plans are rebuilt on every view and answer-bank save: trace only real changes.
    if (previous && JSON.stringify(previous) === JSON.stringify(plan))
      return plan;
    const { summary } = plan;
    trace({
      jobId,
      kind: "plan",
      message: `${previous ? "Plan changed" : "Plan built"} for ${ATS_NAMES[target.ats]}: ${summary.fill} to fill, ${summary.needsYou} need you`,
      data: {
        ats: target.ats,
        postingId: target.postingId,
        summary,
        ...(fromClaude.claudeProblem
          ? { claudeProblem: fromClaude.claudeProblem }
          : {}),
        claudeAnswers: fromClaude.claude?.size ?? 0,
      },
    });
    return plan;
  }

  /**
   * A multi-page form's pages, per application, in the order first reached: each page's steps
   * and which jobs and degrees its blocks were given (a later page's blocks take the others first).
   */
  const formPages = new Map<string, { step: string; used: UsedEntries }[]>();
  const pagesOf = (jobId: string) => {
    const key = `${currentUser()} ${jobId}`;
    const pages = formPages.get(key) ?? [];
    formPages.delete(key);
    // Most recent last; the oldest application forgotten past the limit.
    formPages.set(key, pages);
    if (formPages.size > MAX_FORMS) formPages.delete(formPages.keys().next().value ?? "");
    return pages;
  };
  /** The pages reached before this one (all of them, for a page not seen yet). */
  const pagesBefore = (jobId: string, step: string) => {
    const pages = pagesOf(jobId);
    const at = pages.findIndex((p) => p.step === step);
    return at === -1 ? pages : pages.slice(0, at);
  };
  const remember = (jobId: string, step: string, used: UsedEntries) => {
    const pages = pagesOf(jobId);
    const at = pages.findIndex((p) => p.step === step);
    if (at === -1) pages.push({ step, used });
    else pages[at] = { step, used };
    if (pages.length > MAX_PAGES) pages.shift();
  };
  const usedBefore = (before: readonly { used: UsedEntries }[]): UsedEntries => ({
    experience: new Set(before.flatMap((p) => [...p.used.experience])),
    education: new Set(before.flatMap((p) => [...p.used.education])),
  });

  /**
   * The page with Claude's map merged in; as read when Claude is off or can't say. With the
   * form's HTML (a field got stuck, or you asked), Claude's closer read.
   */
  async function mapped(
    jobId: string,
    page: WorkdayPage,
    earlier: readonly string[],
    snapshot?: string,
    screenshot?: string,
    /** What you told Claude about this page mid-fill. */
    note?: string,
    /** The run's own closer read: one kept for this layout is used instead of asking. */
    reuse?: boolean,
  ): Promise<WorkdayPage> {
    const mapper = deps.pageMapper;
    if (!mapper) return page;
    const map = await mapper
      .map(currentUser(), "", page, traceUsage(trace, jobId), {
        earlier,
        ...(snapshot ? { snapshot } : {}),
        ...(snapshot && screenshot ? { screenshot } : {}),
        ...(note ? { note } : {}),
        ...(snapshot && reuse ? { reuse } : {}),
      })
      .catch(() => null);
    if (!map) {
      if (snapshot)
        trace({
          jobId,
          kind: "page-map",
          message: `Claude couldn't read page "${page.step}" closely; planned as read`,
          data: { fields: page.fields.length, deep: true },
        });
      return page;
    }
    // Mapped with your instruction: Claude's meanings come before the labels'.
    const merged = mergePageMap(page, map, { followed: Boolean(note) });
    const filled = merged.fields.filter(
      (f, i) =>
        f.block !== page.fields[i]?.block ||
        f.meaning !== undefined ||
        f.widget !== undefined,
    ).length;
    trace({
      jobId,
      kind: "page-map",
      message: `Claude ${snapshot ? "read the whole of" : "mapped"} page "${page.step}"${snapshot ? " closely (its HTML)" : ""}${note ? `, as you told it ("${note.slice(0, 120)}")` : ""}: ${filled} of ${page.fields.length} field(s) given a job, meaning or input kind the reader didn't see${map.add.length ? `; add buttons: ${map.add.join(", ")}` : ""}`,
      data: {
        fields: page.fields.length,
        filled,
        add: map.add,
        ...(snapshot
          ? { deep: true, snapshotChars: snapshot.length, screenshot: Boolean(screenshot) }
          : {}),
        ...(earlier.length ? { earlier } : {}),
      },
    });
    return merged;
  }

  /** The job, and the resume as its tailored PDF has it (Claude writes from this). */
  const jobAndResume = async (token: string, jobId: string) => {
    const [job, base] = await Promise.all([
      jobOps.getJob(token, jobId),
      loadResume(token),
    ]);
    return { job, resume: tailoredFor(base, job) };
  };

  const loadResume = async (token: string) =>
    withEducationDates(
      resumeFacts(await jobOps.getDesignResume(token)),
      bankMap().get(EDUCATION_DATES_KEY),
    );

  /** Claude picks the closest of a field's choices to your answer (traced). */
  /**
   * A fact about you (school, degree, field of study, employer) is matched, never swapped for
   * something that "fits": Accounting is no answer for an AI/ML degree. A preference (work
   * model) may be re-picked from your saved answers when the planned answer doesn't fit.
   */
  function closestInstruction(ask: { label: string; wanted: string }): string {
    if (ask.wanted && SCHOOL_FIELD.test(ask.label))
      return `My school is "${ask.wanted}", but the form doesn't list it by that name. Pick it if it's there under another name, else the listed university it belongs to, else the one sharing its distinctive name. When none is that, pick "Other" if there is one; otherwise reply with the value "${NO_MATCH}". Never pick an unrelated school.`;
    if (ask.wanted && FACTUAL_FIELD.test(ask.label))
      return `My answer is "${ask.wanted}", but the form doesn't list it. Pick the choice that means the same, or the broader field or category that contains it (e.g. "Computer Science" for "Artificial Intelligence and Machine Learning"). A school, college, university or company must be the same one. When no choice is that, pick "Other" if there is one; otherwise reply with the value "${NO_MATCH}". Never pick an unrelated choice, and never one based on a different part of my resume. For a postgraduate diploma: a similar diploma or postgraduate certificate, else a Master's or M.Tech, else "Other"; never a doctorate.`;
    return `${ask.wanted ? `My answer is "${ask.wanted}", but the form doesn't list it. Pick the choice that means the same or is closest to it. If my answer doesn't fit these choices at all (it may answer a different question), pick the choice that fits me best from my saved answers and resume.` : "I have no saved answer for this: pick the choice that fits me best from my saved answers and resume."} A school, college, university or company must be the same one: when it isn't listed, pick the "Other" choice if there is one, never a different institution.`;
  }

  /** Claude's picks per question and answer: stored when there's a store, else kept in memory. */
  const memoryPicks = new Map<string, string>();
  const MAX_PICKS = 500;
  const pickKey = (label: string, wanted: string) =>
    JSON.stringify([currentUser(), normChoiceText(label), normChoiceText(wanted)]);
  const rememberedPick = (label: string, wanted: string): string | null =>
    deps.choicePicks?.get(label, wanted) ?? memoryPicks.get(pickKey(label, wanted)) ?? null;
  const rememberPick = (label: string, wanted: string, choice: string) => {
    if (deps.choicePicks) {
      deps.choicePicks.save(label, wanted, choice);
      return;
    }
    memoryPicks.set(pickKey(label, wanted), choice);
    if (memoryPicks.size > MAX_PICKS) memoryPicks.delete(memoryPicks.keys().next().value ?? "");
  };

  /**
   * Claude picks the closest of the list's choices. A pick made before for the same question
   * and answer is reused, without asking, when this list has that same choice; a new pick is
   * remembered. With no answer of yours there's nothing to remember it by.
   */
  async function closest(
    claude: NonNullable<typeof answerer>,
    jobId: string,
    job: Awaited<ReturnType<JobOpsApi["getJob"]>>,
    resume: ResumeFacts,
    asked: {
      label: string;
      wanted: string;
      options: readonly string[];
      savedOnly?: boolean;
    },
  ): Promise<TellAnswer> {
    const ask = { ...asked, options: withoutHighSchool(asked.options, asked.wanted, (o) => o) };
    const known = ask.wanted.trim() ? rememberedPick(ask.label, ask.wanted) : null;
    const listed = known
      ? ask.options.find((o) => normChoiceText(o) === normChoiceText(known))
      : undefined;
    if (listed) {
      deps.choicePicks?.used(ask.label, ask.wanted);
      trace({
        jobId,
        kind: "choose",
        message: `Reused the earlier pick "${listed.slice(0, 80)}" for "${ask.label.slice(0, 80)}" (your answer: "${ask.wanted.slice(0, 80)}"), no Claude call`,
        data: { ...ask, options: ask.options.length, remembered: listed },
      });
      return { value: listed, why: "picked before for this question and answer", model: "remembered" };
    }
    if (ask.savedOnly) throw new NeedsClaudeError();
    const answer = await claude.tell(
      { ref: "choose", label: ask.label, type: "select", options: ask.options },
      closestInstruction(ask),
      {
        job: {
          title: job.title,
          employer: job.employer,
          description: job.jobDescription,
        },
        resume,
        bank: bankMap(),
      },
      traceUsage(trace, jobId),
    );
    trace({
      jobId,
      kind: "choose",
      message: `Claude picked "${String(answer.value).slice(0, 80)}" for "${ask.label.slice(0, 80)}" (your answer: "${ask.wanted.slice(0, 80)}")`,
      data: { ...ask, options: ask.options.length, answer },
    });
    const picked = typeof answer.value === "string" ? answer.value : null;
    if (picked && ask.wanted.trim() && ask.options.includes(picked))
      rememberPick(ask.label, ask.wanted, picked);
    return answer;
  }

  /**
   * A required "preferred work location" list none of your places is on (a remote role's hubs):
   * Claude's question mapping says "unknown", and its takeover then scrolled the list for a city
   * that isn't there until its turns ran out. Claude picks the closest listed place to your saved
   * cities instead (remembered), to confirm. Never a question about the right to work there.
   */
  async function closestPlace(
    claude: NonNullable<typeof answerer>,
    jobId: string,
    job: Awaited<ReturnType<JobOpsApi["getJob"]>>,
    resume: ResumeFacts,
    entry: PlanEntry,
    field: FormSchema["fields"][number] | undefined,
    savedOnly: boolean,
  ): Promise<PlanEntry> {
    if (
      entry.status !== "needs-you" ||
      !entry.source.startsWith("claude:") ||
      entry.value !== null ||
      !field?.required ||
      !field.options.length ||
      (field.type !== "select" && field.type !== "multiselect") ||
      !PREFERRED_PLACE.test(field.label) ||
      WORK_RIGHTS.test(field.label)
    )
      return entry;
    const bank = bankMap();
    const cities = bank.get("work.preferred_cities")?.trim() || bank.get("location.current_city")?.trim();
    if (!cities) return entry;
    const country = bank.get("location.current_country")?.trim();
    const wanted = country ? `${cities} (${country})` : cities;
    const answer = await closest(claude, jobId, job, resume, {
      label: field.label,
      wanted,
      options: field.options.map((o) => o.label),
      savedOnly,
    }).catch((error: unknown) => {
      if (error instanceof NeedsClaudeError) throw error;
      return null;
    });
    const option = field.options.find((o) => o.label === answer?.value);
    if (!option) return entry;
    return {
      ...entry,
      status: "fill",
      value: field.type === "multiselect" ? [option.label] : option.label,
      optionValues: [option.value],
      actionClass: "confirm",
      reason: `Claude picked the closest to "${wanted}"`,
      check: `None of your places is listed: "${option.label}" picked as the closest`,
    };
  }

  /** What this job's fields took last time, where the plan says what it said then. */
  function withSettled(jobId: string, schema: FormSchema, plan: FillPlan): FillPlan {
    const { settled } = deps;
    if (!settled) return plan;
    const fields = new Map(schema.fields.map((f) => [f.ref, f]));
    const entries = plan.entries.map((e) => settled.entry(jobId, e, fields.get(e.ref)));
    return { ...plan, entries, summary: summarise(entries) };
  }

  /**
   * A dropdown answered from your resume (Degree) or your saved answers whose choices word it
   * differently ("B.com" vs "Bachelors of Commerce", "Immediately" vs "0-15 days"): Claude picks
   * the closest of the form's own choices (a fact only ever as itself or its broader category).
   * Not for Claude's own answers: those were picked from the choices already (a place you prefer
   * that Claude left unanswered goes to closestPlace).
   */
  async function withClosestChoices(
    jobId: string,
    schema: FormSchema,
    plan: FillPlan,
    job: Awaited<ReturnType<JobOpsApi["getJob"]>>,
    resume: ResumeFacts,
    savedOnly = false,
  ): Promise<FillPlan> {
    const claude = answerer;
    if (!claude || claudeOff(claude)) return plan;
    const fields = new Map(schema.fields.map((f) => [f.ref, f]));
    const entries = await Promise.all(
      plan.entries.map(async (entry) => {
        const field = fields.get(entry.ref);
        const wanted = entry.value;
        if (
          entry.status !== "needs-you" ||
          entry.source.startsWith("claude:") ||
          !(entry.source.startsWith("resume:") || NO_CHOICE_MATCH.test(entry.reason ?? "")) ||
          typeof wanted !== "string" ||
          !wanted.trim() ||
          !field?.options.length
        )
          return closestPlace(claude, jobId, job, resume, entry, field, savedOnly);
        const answer = await closest(claude, jobId, job, resume, {
          label: field.label,
          wanted,
          options: field.options.map((o) => o.label),
          savedOnly,
        }).catch((error: unknown) => {
          if (error instanceof NeedsClaudeError) throw error;
          return null;
        });
        const option = field.options.find((o) => o.label === answer?.value);
        if (!option) return entry;
        return {
          ...entry,
          status: "fill" as const,
          value: option.label,
          optionValues: [option.value],
          actionClass: "confirm" as const,
          reason: `Claude picked the closest to "${wanted}"`,
        };
      }),
    );
    return { ...plan, entries, summary: summarise(entries) };
  }

  return {
    /** "Tell agent": Claude's proposal for one field, following your instruction. */
    async tell(
      token: string,
      jobId: string,
      ref: string,
      instruction: string,
      shown?: Omit<Question, "ref">,
    ): Promise<TellAnswer> {
      const field = shown ? { ref, ...shown } : storedQuestion(jobId, ref);
      const off = claudeOff(answerer);
      if (!answerer || off) throw new NotPlannableError(jobId, off ?? "");
      const { job, resume } = await jobAndResume(token, jobId);
      const answer = await answerer.tell(
        field,
        instruction,
        {
          job: {
            title: job.title,
            employer: job.employer,
            description: job.jobDescription,
          },
          resume,
          bank: bankMap(),
        },
        traceUsage(trace, jobId),
      );
      trace({
        jobId,
        kind: "tell-agent",
        message: `Told Claude how to answer "${field.label.slice(0, 80)}"`,
        data: { ref, instruction, answer },
      });
      return answer;
    },

    /**
     * Any company's own form: steps that set a field the extension couldn't fill by itself.
     * Traced with your answer replaced by "{value}".
     */
    async act(jobId: string, request: ActRequest): Promise<ActAnswer> {
      const off = claudeOff(answerer);
      if (!answerer || off) throw new NotPlannableError(jobId, off ?? "");
      const answer = await answerer.act(request, traceUsage(trace, jobId));
      const masked = answer.steps.map((s) => ({
        ...s,
        value: request.wanted
          ? s.value.split(request.wanted).join("{value}")
          : s.value,
      }));
      trace({
        jobId,
        kind: "act",
        message: answer.steps.length
          ? `Claude worked out ${answer.steps.length} step(s) for "${request.label.slice(0, 80)}"`
          : `Claude found no way to set "${request.label.slice(0, 80)}": ${answer.why}`,
        data: {
          label: request.label,
          failure: request.failure,
          steps: masked,
          why: answer.why,
        },
      });
      return answer;
    },

    /**
     * Workday: a field whose choices differ by company (Field of Study, Degree) and none of
     * which matches your answer as such: Claude picks the closest of the choices found.
     */
    /**
     * The pick remembered for this question and answer, without asking Claude: searched for first
     * on a list that only fills as you type. Null when there's none.
     */
    remembered(ask: { label: string; wanted: string }): { value: string | null } {
      return { value: ask.wanted.trim() ? rememberedPick(ask.label, ask.wanted) : null };
    },

    /** A field took something else than planned: the next plan for this job starts from it. */
    settle(jobId: string, field: SettledField): { saved: boolean } {
      deps.settled?.save(jobId, field);
      return { saved: deps.settled !== undefined };
    },

    /** You corrected a field a list pick filled: the pick isn't reused again. */
    forgetPick(jobId: string, ask: { label: string; value: string }): { forgotten: number } {
      let forgotten = deps.choicePicks?.forgetFor(ask.label, ask.value) ?? 0;
      const target = normChoiceText(ask.value);
      for (const [key, choice] of memoryPicks) {
        const [user, label, wanted] = JSON.parse(key) as [string, string, string];
        if (
          user === currentUser() &&
          label === normChoiceText(ask.label) &&
          (wanted === target || normChoiceText(choice) === target)
        ) {
          memoryPicks.delete(key);
          forgotten++;
        }
      }
      if (forgotten)
        trace({
          jobId,
          kind: "choose",
          message: `Forgot the list pick for "${ask.label.slice(0, 80)}" ("${ask.value.slice(0, 80)}"): you corrected it`,
          data: { ...ask, forgotten },
        });
      return { forgotten };
    },

    /** The site refused a page: Claude says which fields to set to what; the extension sets them. */
    async repair(token: string, jobId: string, request: RepairRequest): Promise<RepairAnswer> {
      const off = claudeOff(answerer);
      if (!answerer || off) throw new NotPlannableError(jobId, off ?? "");
      const { job, resume } = await jobAndResume(token, jobId);
      const answer = await answerer.repair(
        request,
        {
          job: {
            title: job.title,
            employer: job.employer,
            description: job.jobDescription,
          },
          resume,
          bank: bankMap(),
        },
        traceUsage(trace, jobId),
      );
      const labelOf = (ref: string) =>
        request.fields.find((f) => f.ref === ref)?.label.slice(0, 80) ?? ref;
      trace({
        jobId,
        kind: "repair",
        message: answer.fixes.length
          ? `The site refused the page; Claude's fixes: ${answer.fixes.map((f) => `"${labelOf(f.ref)}"`).join(", ")} (${answer.why})`
          : `The site refused the page; Claude found no fix: ${answer.why}`,
        data: { errors: request.errors, refs: answer.fixes.map((f) => f.ref) },
      });
      return answer;
    },

    async choose(
      token: string,
      jobId: string,
      ask: { label: string; wanted: string; options: readonly string[] },
    ): Promise<TellAnswer> {
      const off = claudeOff(answerer);
      if (!answerer || off) throw new NotPlannableError(jobId, off ?? "");
      const { job, resume } = await jobAndResume(token, jobId);
      return closest(answerer, jobId, job, resume, ask);
    },

    /**
     * Workday: what to search a list for when your answer's own words found nothing that is
     * it ("Computer Science" for an AI/ML degree). Only the same thing or broader.
     */
    async searchTerms(
      token: string,
      jobId: string,
      ask: { label: string; wanted: string },
    ): Promise<{ terms: string[] }> {
      const off = claudeOff(answerer);
      if (!answerer || off) throw new NotPlannableError(jobId, off ?? "");
      const { job, resume } = await jobAndResume(token, jobId);
      const answer = await answerer.tell(
        { ref: "search", label: ask.label, type: "text", options: [] },
        `My answer is "${ask.wanted}", but searching the form's list for its words found nothing that is it. Give up to ${MAX_SEARCH_TERMS} short search words (one to three words each) that such a list would use for the same thing or the broader field or category containing it, separated by commas. Nothing unrelated.`,
        {
          job: {
            title: job.title,
            employer: job.employer,
            description: job.jobDescription,
          },
          resume,
          bank: bankMap(),
        },
        traceUsage(trace, jobId),
      );
      const terms = [
        ...new Set(
          String(answer.value)
            .split(/[,\n]/)
            .map((t) => t.trim().replace(/^["'-]+|["'.]+$/g, ""))
            .filter((t) => t.length > 1 && t.length <= 40),
        ),
      ].slice(0, MAX_SEARCH_TERMS);
      trace({
        jobId,
        kind: "choose",
        message: `Claude suggested searching for ${terms.map((t) => `"${t}"`).join(", ") || "nothing"} for "${ask.label.slice(0, 80)}" (your answer: "${ask.wanted.slice(0, 80)}")`,
        data: { ...ask, terms },
      });
      return { terms };
    },

    /**
     * Workday: plans the one page you're on from the fields the extension read there (its form
     * only exists after you sign in). Not stored: each page is planned as you reach it.
     */
    async planPage(
      token: string,
      jobId: string,
      page: WorkdayPage,
      /** The form's HTML: Claude reads the page closely first (a field got stuck, or you asked). */
      snapshot?: string,
      /** With it, when you asked: what the page shows now. */
      screenshot?: string,
      /** What you told Claude about this page ("the resume goes in the Resume box"). */
      note?: string,
      /** The run's own closer read (alongside the fill): a kept one for this layout will do. */
      reuse?: boolean,
    ): Promise<WorkdayPagePlan> {
      const { job, resume } = await jobAndResume(token, jobId);
      const generic = page.system === "generic";
      const before = pagesBefore(jobId, page.step);
      // Every page: Claude's map first, filling only what the page reader left out.
      const read = await mapped(
        jobId,
        page,
        before.map((p) => p.step),
        snapshot,
        screenshot,
        note,
        reuse,
      );
      // Jobs and degrees the page shows as cards already (read from your resume): used, so its
      // blocks take the others, and never added again.
      const cards = cardsOnPage(read.cards ?? [], resume);
      const earlier = usedBefore(before);
      const schema = generic
        ? parseGenericPage(read, job.title, resume, {
            experience: new Set([...earlier.experience, ...cards.used.experience]),
            education: new Set([...earlier.education, ...cards.used.education]),
          })
        : parseWorkdayPage(read, job.title);
      remember(
        jobId,
        page.step,
        usedEntries(schema.fields.map((f) => f.canonical)),
      );
      const { plan: planned, fromClaude } = await planSchema(
        jobId,
        schema,
        job,
        resume,
        bankMap(),
      );
      const picked = await withClosestChoices(
        jobId,
        schema,
        withSettled(jobId, schema, planned),
        job,
        resume,
      );
      const closest = withSettled(jobId, schema, picked);
      const plan = generic ? closest : { ...closest, entries: closest.entries.map(leastNotice) };
      const { summary } = plan;
      // Fewer job or degree blocks than on your resume: the site's Add More, then planned again.
      const add = generic
        ? blocksToAdd(read.fields, resume, read.addable, cards.count)
        : entriesToAdd(page, resume);
      trace({
        jobId,
        kind: "plan",
        message: add.length
          ? `${generic ? "Page" : "Workday page"} "${page.step}": adding ${add.map((a) => `${a.count} to ${a.section.replace(/-section$/, "").replace(/-/g, " ")}`).join(", ")} for your resume first`
          : `Plan built for ${generic ? "page" : "Workday page"} "${page.step}": ${summary.fill} to fill, ${summary.needsYou} need you`,
        data: {
          ats: generic ? "generic" : "workday",
          step: page.step,
          summary,
          ...(fromClaude.claudeProblem
            ? { claudeProblem: fromClaude.claudeProblem }
            : {}),
          claudeAnswers: fromClaude.claude?.size ?? 0,
          ...(add.length ? { add } : {}),
        },
      });
      // Fields kept hidden behind a button: the ones Claude's map says, and closed sections.
      const reveal = generic
        ? (read.revealers ?? [])
            .filter((r) => r.reveal || r.collapsed)
            .map((r) => r.ref)
            .slice(0, MAX_REVEAL)
        : [];
      // A date answer in a field that asks for days ("Available To Join (in days)").
      return {
        ...plan,
        entries: generic ? daysForDateAnswers(plan.entries, new Date()) : plan.entries,
        add,
        ...(reveal.length ? { reveal } : {}),
      };
    },

    async build(token: string, jobId: string): Promise<FillPlan> {
      return buildWith(token, jobId, await loadResume(token), bankMap());
    },

    /**
     * Rebuilds every stored plan after a saved answer, from Claude's earlier answers only: asking
     * again for every queued form used up a day's share. A form that needs a new one keeps its
     * plan and gets it once, when it's opened (build).
     */
    async rebuildAll(token: string): Promise<RebuildResult> {
      const jobIds = plans.jobIds();
      if (jobIds.length === 0) return { rebuilt: 0, waiting: 0, failed: [] };
      const resume = await loadResume(token);
      const bank = bankMap();
      let waiting = 0;
      const outcomes = await Promise.all(
        jobIds.map((jobId) =>
          // Each job's Claude calls are logged against it (this route has no job of its own).
          withAiJob({ jobId }, () => buildWith(token, jobId, resume, bank, true)).then(
            () => null,
            (error: unknown) => {
              if (error instanceof NeedsClaudeError) {
                waiting += 1;
                return null;
              }
              return {
                jobId,
                reason: error instanceof Error ? error.message : String(error),
              };
            },
          ),
        ),
      );
      const failed = outcomes.filter((o) => o !== null);
      return {
        rebuilt: jobIds.length - failed.length - waiting,
        waiting,
        failed,
      };
    },
  };
}

export type PlansService = ReturnType<typeof createPlans>;
