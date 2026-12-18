import { logger } from "@infra/logger";
import { factSources, unverifiedFacts } from "@shared/fact-guard.js";
import type { ResumeProfile } from "@shared/types";
import {
  generateTailoring as generateUnguarded,
  type TailoredData,
  type TailoringResult,
} from "./summary";
import { loadWorkNotes } from "./work-notes";

/**
 * Fork: tailoring may only claim what your base resume backs (freehire's evidence gate, cut
 * down to what Job Ops writes: headline, summary, skills). Evidence is the resume plus the
 * job's employer and title, never the job description, which would vouch for exactly the
 * skills you lack.
 * - Skills: a keyword the resume doesn't show is dropped; the category is refilled from the
 *   same base category up to its size.
 * - Summary: a sentence with an unbacked name, number or credential is dropped; if none
 *   survive, the base summary is used.
 * - Headline: exempt (it copies the posting's title on purpose); an unbacked seniority word
 *   is only logged.
 * Your own edits to a job bypass this: only generated tailoring passes through here.
 */

/** Log-only until a review of real tailored jobs shows the stripping is right. */
export const TAILORING_GUARD_ENFORCED = false;

export interface TailoringJob {
  readonly id?: string;
  readonly employer?: string | null;
  readonly title?: string | null;
}

export interface GuardReport {
  readonly droppedSkills: string[];
  readonly droppedSentences: string[];
  readonly usedBaseSummary: boolean;
  readonly headlineSeniority: string[];
}

/** Every string in the resume, as plain text. */
function resumeText(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(resumeText);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(resumeText);
  return [];
}

/**
 * One form per skill: "ReactJS"/"React.js" → "react", "HTML5" → "html", "APIs" → "api".
 * "C++" and "C#" keep their symbols.
 */
const skillForm = (skill: string) => {
  const form = skill
    .toLowerCase()
    .replace(/[^a-z0-9+#]/g, "")
    .replace(/js$/, "")
    .replace(/\d+$/, "");
  // "JWTs" → "jwt", but "CSS" and "AWS" stay whole.
  return form.length > 3 && !form.endsWith("ss")
    ? form.replace(/s$/, "")
    : form;
};

/** Wordings a resume backs without saying them (skill forms): "SQL" when it names MySQL. */
const SKILL_ALIASES: Record<string, readonly string[]> = {
  sql: ["mysql", "postgresql", "rdbm"],
  sqldatabase: ["mysql", "postgresql", "rdbm"],
  relationaldatabase: ["mysql", "postgresql", "rdbm"],
  nosql: ["mongodb", "redi"],
  unittesting: ["jest"],
  automatedtesting: ["jest", "playwright"],
  testing: ["jest", "playwright"],
  openapi: ["oas"],
  swagger: ["oas"],
  git: ["github", "githubaction"],
  apidesign: ["restapi", "rest"],
  infrastructureascode: ["terraform"],
  iac: ["terraform"],
  svelte: ["sveltekit"],
  dataanalytic: ["dataanalysi"],
  exploratorydataanalysi: ["dataanalysi"],
  nlu: ["rasa"],
  eventstreaming: ["kafka"],
  asynchronousmessaging: ["rabbitmq", "kafka"],
  shellscripting: ["bash"],
  scripting: ["bash"],
};

/**
 * Writing variants that claim nothing new: "Docker-based" is Docker, "RESTful" is REST,
 * "WebSockets" is WebSocket.
 */
const VARIANTS: ReadonlyArray<[RegExp, string]> = [
  [
    /\b([\w.+#/]+)-(based|powered|driven|backed|assisted|native|enabled|first|style|integrated|managed|audited|facing|generated|aligned|centric|heavy|grade|ready|focused|deployed|hosted|scale)\b/gi,
    "$1",
  ],
  [/\brestful\b/gi, "REST"],
  [/\b(react|node|next|express|vue)\.?js\b/gi, "$1"],
  [/\bwebsockets\b/gi, "WebSocket"],
  [/\boauth\s?2(\.0)?\b/gi, "OAuth"],
  [/\bci-cd\b/gi, "CI/CD"],
  // "Claude-API": two names joined, each checked on its own.
  [/\b(\p{Lu}[\w.+#]*)-(\p{Lu}[\w.+#]*)\b/gu, "$1 $2"],
];
const plain = (text: string) =>
  VARIANTS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);

/** Ways of working, not claims about a stack (shortcut: a fixed list; extend it from logs). */
const VOCABULARY = "Agile Scrum Kanban SDLC Testing SPA SPAs";

/** Every 1–5 word phrase of the resume, in skill form. */
function resumePhrases(text: string): Set<string> {
  const words = plain(text)
    .split(/[\s,;:/()|[\]{}"'•·–—]+/)
    .filter(Boolean);
  const phrases = new Set<string>();
  for (let i = 0; i < words.length; i++)
    for (let n = 1; n <= 5 && i + n <= words.length; n++)
      phrases.add(skillForm(words.slice(i, i + n).join(" ")));
  phrases.delete("");
  return phrases;
}

/** Words that add no claim of their own: "Microservices Architecture" is Microservices. */
const FILLER =
  /\b(apache|web|software|cloud|services?|architectures?|design|development|integrations?|workflows?|version control|lifecycle|management|specifications?|frameworks?|concepts|principles|patterns|programming|databases?)\b/gi;

/** "Unit Testing (Jest)" is one skill said two ways; "Java/JavaScript" is two skills. */
const saidAs = (keyword: string) =>
  plain(keyword)
    .split(/[()]/)
    .filter((part) => part.trim());
const skillsIn = (part: string) =>
  part.split(/[/,&]|\band\b/i).filter((skill) => skill.trim());

const SENIORITY = /\b(senior|lead|staff|principal|head|director|architect)\b/gi;

export function guardTailoring(
  data: TailoredData,
  profile: ResumeProfile,
  job: TailoringJob = {},
  notes: readonly string[] = [],
): { data: TailoredData; report: GuardReport } {
  // Fork: your work notes back a claim as well as the resume does.
  const resume = [...resumeText(profile), ...notes].join("\n");
  const phrases = resumePhrases(resume);
  // Whole phrases only: "Scala" must not pass on "scalable".
  const named = (skill: string) =>
    [skill, skill.replace(FILLER, " ")]
      .map(skillForm)
      .some(
        (form) =>
          form.length >= 2 &&
          (phrases.has(form) ||
            (SKILL_ALIASES[form] ?? []).some((alias) => phrases.has(alias))),
      );
  const backed = (keyword: string) =>
    named(keyword) ||
    saidAs(keyword).some((part) => named(part) || skillsIn(part).every(named));

  const droppedSkills: string[] = [];
  const baseCategories = profile.sections?.skills?.items ?? [];
  const skills = data.skills.map((category) => {
    const kept = category.keywords.filter((keyword) => {
      if (backed(keyword)) return true;
      droppedSkills.push(keyword);
      return false;
    });
    const base = baseCategories.find(
      (item) =>
        item.name.trim().toLowerCase() === category.name.trim().toLowerCase(),
    );
    const refill = (base?.keywords ?? []).filter(
      (keyword) => !kept.some((k) => skillForm(k) === skillForm(keyword)),
    );
    const size = category.keywords.length;
    return {
      ...category,
      keywords: [...kept, ...refill].slice(0, Math.max(size, kept.length)),
    };
  });

  const noSql = /mongodb|redis|dynamodb|cassandra/i.test(resume) ? "NoSQL" : "";
  // Fork: other names for what the resume shows ("Generative AI" for GenAI, "IaC" for Terraform).
  const sameThing = [
    /\bgenai\b|\bllm/i.test(resume) ? "Generative" : "",
    /terraform/i.test(resume) ? "IaC" : "",
    /\boas\b/i.test(resume) ? "OpenAPI Swagger" : "",
  ].join(" ");
  const sources = factSources([
    plain(resume),
    job.employer ?? "",
    job.title ?? "",
    VOCABULARY,
    noSql,
    sameThing,
  ]);
  const sentences = data.summary.split(/(?<=[.!?])\s+/).filter(Boolean);
  const droppedSentences = sentences.filter(
    (sentence) => unverifiedFacts(plain(sentence), sources).length > 0,
  );
  const kept = sentences.filter((s) => !droppedSentences.includes(s));
  const baseSummary =
    profile.sections?.summary?.content?.trim() ||
    profile.basics?.summary?.trim() ||
    "";
  const usedBaseSummary = kept.length === 0 && sentences.length > 0;
  const summary = usedBaseSummary ? baseSummary : kept.join(" ");

  const resumeLower = resume.toLowerCase();
  const headlineSeniority = [
    ...new Set(
      [...data.headline.matchAll(SENIORITY)]
        .map((match) => match[1]?.toLowerCase() ?? "")
        .filter((word) => word && !resumeLower.includes(word)),
    ),
  ];

  return {
    data: { ...data, skills, summary },
    report: {
      droppedSkills,
      droppedSentences,
      usedBaseSummary,
      headlineSeniority,
    },
  };
}

const hasFindings = (report: GuardReport) =>
  report.droppedSkills.length > 0 ||
  report.droppedSentences.length > 0 ||
  report.headlineSeniority.length > 0;

/**
 * Drop-in for summary.ts's generateTailoring (pipeline/orchestrator.ts imports this one):
 * the same call, with the evidence gate applied (or, while log-only, reported).
 */
const PLACEHOLDER_TEXT = /^\s*test\b|\btest summary\b|placeholder|lorem ipsum|schema validation/i;
const MIN_SUMMARY_WORDS = 8;

/**
 * Fork: a trial answer the model sent to try the reply format ("Test summary.", skills "A" and
 * "B"; three resumes on 2026-12-18), never a real one. Real one-letter skills (C, R) pass.
 */
export function looksLikePlaceholder(data: TailoredData): boolean {
  const words = data.summary.split(/\s+/).filter(Boolean).length;
  const names = data.skills.flatMap((s) => [s.name, ...s.keywords]);
  return (
    words < MIN_SUMMARY_WORDS ||
    PLACEHOLDER_TEXT.test(data.summary) ||
    (names.length > 0 && names.every((n) => n.trim().length <= 1))
  );
}

const placeholder = (result: TailoringResult) =>
  result.success && !!result.data && looksLikePlaceholder(result.data);

export async function generateTailoring(
  jobDescription: string,
  profile: ResumeProfile,
  job?: TailoringJob,
): Promise<TailoringResult> {
  let result = await generateUnguarded(jobDescription, profile);
  if (placeholder(result)) {
    logger.warn("Tailoring came back as a placeholder; asking once more", {
      jobId: job?.id,
      summary: result.data?.summary.slice(0, 80),
    });
    result = await generateUnguarded(jobDescription, profile);
    // Failing keeps the job out of Ready: no resume with "Test summary." is ever made.
    if (placeholder(result))
      return {
        success: false,
        error: `Tailoring came back as a placeholder twice ("${result.data?.summary.slice(0, 40)}")`,
      };
  }
  if (!result.success || !result.data) return result;
  try {
    const notes = loadWorkNotes().map((note) => note.text);
    // Fork: enforced for whoever has work notes (their owner), log-only for everyone else.
    const enforced = TAILORING_GUARD_ENFORCED || notes.length > 0;
    const guarded = guardTailoring(result.data, profile, job, notes);
    if (hasFindings(guarded.report))
      logger.info(
        enforced
          ? "Tailoring guard removed unbacked claims"
          : "Tailoring guard (log only): would remove unbacked claims",
        { jobId: job?.id, ...guarded.report },
      );
    return enforced ? { ...result, data: guarded.data } : result;
  } catch (error) {
    // The guard must never cost you the tailoring itself.
    logger.warn("Tailoring guard failed; kept the tailoring as generated", {
      jobId: job?.id,
      error,
    });
    return result;
  }
}
