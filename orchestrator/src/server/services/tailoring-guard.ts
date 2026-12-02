import { logger } from "@infra/logger";
import { factSources, unverifiedFacts } from "@shared/fact-guard.js";
import type { ResumeProfile } from "@shared/types";
import {
  generateTailoring as generateUnguarded,
  type TailoredData,
  type TailoringResult,
} from "./summary";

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

/** "ReactJS", "React.js" and "react" are one skill; "C++" and "C#" keep their symbols. */
const skillForm = (skill: string) =>
  skill
    .toLowerCase()
    .replace(/[^a-z0-9+#]/g, "")
    .replace(/js$/, "");

/** Every 1–3 word phrase of the resume, in skill form. */
function resumePhrases(text: string): Set<string> {
  const words = text.split(/[\s,;:/()|[\]{}"'•·–—]+/).filter(Boolean);
  const phrases = new Set<string>();
  for (let i = 0; i < words.length; i++)
    for (let n = 1; n <= 3 && i + n <= words.length; n++)
      phrases.add(skillForm(words.slice(i, i + n).join(" ")));
  phrases.delete("");
  return phrases;
}

const SENIORITY = /\b(senior|lead|staff|principal|head|director|architect)\b/gi;

export function guardTailoring(
  data: TailoredData,
  profile: ResumeProfile,
  job: TailoringJob = {},
): { data: TailoredData; report: GuardReport } {
  const resume = resumeText(profile).join("\n");
  const phrases = resumePhrases(resume);
  const backed = (keyword: string) => phrases.has(skillForm(keyword));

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

  const sources = factSources([resume, job.employer ?? "", job.title ?? ""]);
  const sentences = data.summary.split(/(?<=[.!?])\s+/).filter(Boolean);
  const droppedSentences = sentences.filter(
    (sentence) => unverifiedFacts(sentence, sources).length > 0,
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
export async function generateTailoring(
  jobDescription: string,
  profile: ResumeProfile,
  job?: TailoringJob,
): Promise<TailoringResult> {
  const result = await generateUnguarded(jobDescription, profile);
  if (!result.success || !result.data) return result;
  try {
    const guarded = guardTailoring(result.data, profile, job);
    if (hasFindings(guarded.report))
      logger.info(
        TAILORING_GUARD_ENFORCED
          ? "Tailoring guard removed unbacked claims"
          : "Tailoring guard (log only): would remove unbacked claims",
        { jobId: job?.id, ...guarded.report },
      );
    return TAILORING_GUARD_ENFORCED
      ? { ...result, data: guarded.data }
      : result;
  } catch (error) {
    // The guard must never cost you the tailoring itself.
    logger.warn("Tailoring guard failed; kept the tailoring as generated", {
      jobId: job?.id,
      error,
    });
    return result;
  }
}
