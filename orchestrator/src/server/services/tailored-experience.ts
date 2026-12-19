import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { logger } from "@infra/logger";
import { factSources, unverifiedFacts } from "@shared/fact-guard.js";
import { stripHtmlTags } from "@shared/utils/string";
import { callJsonWithFallback } from "./llm/fallback";
import type { JsonSchemaDefinition } from "./llm/types";
import { createConfiguredLlmService, resolveLlmModel } from "./modelSelection";
import { getTenantPdfDir } from "./pdf-storage";
import {
  loadWorkNotes,
  type WorkNote,
  workNotesTailoringOn,
} from "./work-notes";

/**
 * Fork: each job gets its own experience bullets, chosen and reworded for that posting from your
 * base resume and work notes (Resume-Matcher's bullet selection, done our way). Companies, titles
 * and dates never change. A bullet with a name or number its employer's sources don't show is
 * dropped; an employer left with too few keeps its base bullets.
 */

export interface BaseRole {
  readonly id: string;
  readonly company: string;
  readonly position: string;
  readonly period: string;
  readonly bullets: readonly string[];
}

/** Bullets per experience entry id. */
export type TailoredExperience = Record<string, string[]>;

const MAX_WORDS = 45;
const MAX_JD_CHARS = 12_000;

const SCHEMA: JsonSchemaDefinition = {
  name: "experience_bullets",
  schema: {
    type: "object",
    properties: {
      experience: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            bullets: { type: "array", items: { type: "string" } },
          },
          required: ["id", "bullets"],
          additionalProperties: false,
        },
      },
    },
    required: ["experience"],
    additionalProperties: false,
  },
};

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
};
const plain = (html: string) =>
  stripHtmlTags(html)
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name] ?? "")
    .trim();

/** "<ul><li>a</li><li>b</li></ul>" → ["a", "b"]; a plain paragraph is one bullet. */
export function bulletsOf(html: string): string[] {
  const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) =>
    plain(m[1] ?? ""),
  );
  const list = items.length ? items : [plain(html)];
  return list.filter(Boolean);
}

/** The base resume's visible experience entries. */
export function baseRoles(resume: unknown): BaseRole[] {
  const items = (resume as { sections?: { experience?: { items?: unknown } } })
    ?.sections?.experience?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && !item.hidden && item.visible !== false)
    .map((item) => ({
      id: String(item.id ?? ""),
      company: String(item.company ?? ""),
      position: String(item.position ?? ""),
      period: String(item.period ?? item.date ?? ""),
      bullets: bulletsOf(String(item.description ?? item.summary ?? "")),
    }))
    .filter((role) => role.id && role.company && role.bullets.length);
}

const companyKey = (company: string) =>
  (company.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "").trim();

/** A note named after one of your employers backs only that employer; any other note backs all. */
function notesFor(
  role: BaseRole,
  roles: readonly BaseRole[],
  notes: readonly WorkNote[],
): WorkNote[] {
  const keys = roles.map((r) => companyKey(r.company)).filter(Boolean);
  const own = companyKey(role.company);
  return notes.filter((note) => {
    const name = note.name.toLowerCase();
    const owner = keys.find((key) => name.includes(key));
    return !owner || owner === own;
  });
}

/** "5X", "50ms", "13–15s": numbers fact-guard skips because a unit is glued on. */
const UNIT_NUMBER = /\d+(?:\.\d+)?\s*(?:x|ms|s|min|hrs?|h)\b/gi;

/** Openings that undersell a senior engineer's work. */
const WEAK_OPENING =
  /^(helped|worked on|assisted|participated|was responsible|responsible for|utilized|made|did)\b/i;

/** Why a bullet can't be used, or null when its employer's sources back it. */
export function bulletProblem(
  bullet: string,
  sourcesText: string,
): string | null {
  const words = bullet.split(/\s+/).filter(Boolean).length;
  if (words < 6 || words > MAX_WORDS) return `${words} words`;
  const weak = bullet.match(WEAK_OPENING)?.[0];
  if (weak) return `weak opening verb: ${weak}`;
  // "LLM-based", "GenAI-powered": the name is what needs backing, not the suffix.
  const named = bullet.replace(
    /-(based|powered|driven|first|native)\b/gi,
    " $1",
  );
  const unbacked = unverifiedFacts(named, factSources([sourcesText]));
  const lower = sourcesText.toLowerCase().replace(/\s+/g, "");
  for (const unit of bullet.match(UNIT_NUMBER) ?? [])
    if (!lower.includes(unit.toLowerCase().replace(/\s+/g, "")))
      unbacked.push(unit);
  return unbacked.length ? `unbacked: ${unbacked.join(", ")}` : null;
}

/** Keeps only backed bullets per role; a role left with too few keeps its base bullets. */
export function guardExperience(
  proposed: TailoredExperience,
  roles: readonly BaseRole[],
  notes: readonly WorkNote[],
): { experience: TailoredExperience; dropped: string[] } {
  const experience: TailoredExperience = {};
  const dropped: string[] = [];
  for (const role of roles) {
    const sources = [
      role.company,
      role.position,
      ...role.bullets,
      ...notesFor(role, roles, notes).map((note) => note.text),
    ].join("\n");
    const kept: string[] = [];
    for (const bullet of proposed[role.id] ?? []) {
      const clean = plain(bullet).replace(/\s+/g, " ").trim();
      const problem = bulletProblem(clean, sources);
      if (problem) dropped.push(`${role.company}: ${problem}: ${clean}`);
      else kept.push(clean);
    }
    const enough = Math.min(3, role.bullets.length);
    if (kept.length >= enough)
      experience[role.id] = kept.slice(0, role.bullets.length);
  }
  return { experience, dropped };
}

/**
 * The rules, base resume and work notes are the same for every job: they go first, as the
 * system message the Claude CLI caches (a tenth of the cost on the next job), the posting after.
 */
function buildPrompt(
  roles: readonly BaseRole[],
  notes: readonly WorkNote[],
): string {
  const rolesText = roles
    .map(
      (role) =>
        `### id: ${role.id}\n${role.position} at ${role.company} (${role.period})\n${role.bullets
          .map((b) => `- ${b}`)
          .join("\n")}`,
    )
    .join("\n\n");
  const notesText = notes
    .map((note) => `<note name="${note.name}">\n${note.text}\n</note>`)
    .join("\n\n");
  return `You rewrite the experience bullets of a resume for one job posting.

Rules:
- Use only facts from BASE RESUME and WORK NOTES. Never invent a tool, number, team size, client, award or result.
- A fact belongs to the employer it was done at: a note named after a company is about that company only. Never move a project or number to another employer.
- When you use a number, copy it exactly as the sources give it.
- Every reader must see how good each point is: an HR screener with no technical background, a tech manager and a developer. Put the result early, in plain words (what changed for the business, users or team), then how. Name each tool inside the sentence where it did the work ("by moving Kubernetes to Karpenter autoscaling"), never as a bracketed list.
- Prefer numbers in units anyone understands: money, minutes, days, revenue, people, before and after. Leave out evaluation statistics, sample counts, percentiles, model and prompt internals and step-by-step method; the notes are detailed interview prep, not resume text.
- One headline result per bullet, at most two numbers.
- Return every id below. Do not change companies, titles or dates.
- For each id write between 3 bullets and as many as it has now (never more, so the resume keeps its length), the ones most relevant to the posting first. Prefer work that matches the posting's skills and responsibilities; use the posting's wording for a skill only when the sources show that skill was used.
- Each bullet is one sentence of 25 to 40 words. Put the two strongest bullets for the posting first in each role.
- Keep the signs of seniority the sources show: design docs you authored (HLD, LLD), who you partnered with, and scale (high-volume, multi-tenant). Shorter must not mean weaker.
- Start each bullet with a strong past-tense verb that fits a senior software engineer: Led, Architected, Designed, Built, Engineered, Re-engineered, Migrated, Automated, Optimized, Scaled, Reduced, Cut, Doubled, Shipped, Launched, Diagnosed, Mentored. Never start with weak verbs such as Helped, Worked on, Assisted, Participated, Was responsible for, Utilized or Made. Vary them so no two bullets in a role start alike.
- The verb must match what the sources show: use Led, Architected or Owned only where the sources say you led, designed or owned it.
- Plain text only: no markdown, no bullet characters, no first person.
- The job posting comes in the user's message.

# BASE RESUME (experience)
${rolesText}

# WORK NOTES
${notesText}

Reply with JSON: {"experience":[{"id":"...","bullets":["..."]}]}`;
}

/** Asks the tailoring model for bullets and guards them; null when there's nothing to do or it fails. */
export async function generateTailoredExperience(
  jobDescription: string,
  resume: unknown,
  notes: readonly WorkNote[] = loadWorkNotes(),
): Promise<{ experience: TailoredExperience; dropped: string[] } | null> {
  const roles = baseRoles(resume);
  if (!notes.length || !roles.length || !jobDescription.trim()) return null;
  const [model, llm] = await Promise.all([
    resolveLlmModel("tailoring"),
    createConfiguredLlmService("tailoring"),
  ]);
  const result = await callJsonWithFallback<{
    experience: Array<{ id: string; bullets: string[] }>;
  }>(llm, {
    model,
    messages: [
      { role: "system", content: buildPrompt(roles, notes) },
      {
        role: "user",
        content: `# JOB POSTING\n${jobDescription.slice(0, MAX_JD_CHARS)}`,
      },
    ],
    jsonSchema: SCHEMA,
  });
  if (!result.success) {
    logger.warn("Experience tailoring failed; base bullets stay", {
      error: result.error,
    });
    return null;
  }
  const proposed: TailoredExperience = {};
  for (const entry of result.data.experience ?? [])
    if (entry?.id && Array.isArray(entry.bullets))
      proposed[entry.id] = entry.bullets.map(String);
  return guardExperience(proposed, roles, notes);
}

const storedPath = (jobId: string) =>
  join(getTenantPdfDir(), `experience_${jobId}.json`);

/** Writes a job's bullets beside its PDF; a failure costs only the bullets, never the job. */
export async function tailorExperienceForJob(
  jobId: string,
  jobDescription: string,
  resume: unknown,
  force = false,
): Promise<void> {
  if (!workNotesTailoringOn()) return;
  try {
    const path = storedPath(jobId);
    if (!force && existsSync(path)) return;
    const result = await generateTailoredExperience(jobDescription, resume);
    if (!result) return;
    if (result.dropped.length)
      logger.info("Experience guard dropped unbacked bullets", {
        jobId,
        dropped: result.dropped,
      });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(result.experience));
  } catch (error) {
    logger.warn("Experience tailoring failed; base bullets stay", {
      jobId,
      error,
    });
  }
}

/** Whether a job already has its own bullets. */
export const hasTailoredExperience = (jobId: string): boolean =>
  existsSync(storedPath(jobId));

/** Sites auto-apply never opens (mirrors NOT_OURS in apply-assistant/server/src/links.ts). */
const JOB_BOARD =
  /(^|\.)((linkedin|indeed|naukri|glassdoor|monster|foundit|shine|instahyre)\.(com|co\.in|in)|himalayas\.app|startup\.jobs|jobgether\.com|hirist\.(com|tech)|cutshort\.io|jobmesh\.in|naukrigulf\.com|unstop\.com|whatjobs\.com|cake\.me)$/i;

/** Could auto-apply open this job: a web link that isn't a job board. */
export function openable(job: {
  applicationLink?: string | null;
  jobUrl?: string | null;
}): boolean {
  try {
    const url = job.applicationLink || job.jobUrl;
    const parsed = new URL(url ?? "");
    return (
      /^https?:$/.test(parsed.protocol) && !JOB_BOARD.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** A job's stored bullets, while the feature is on. */
export function readTailoredExperience(
  jobId: string,
): TailoredExperience | null {
  if (!workNotesTailoringOn()) return null;
  try {
    const path = storedPath(jobId);
    return existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as TailoredExperience)
      : null;
  } catch {
    return null;
  }
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Puts a job's bullets into its working copy of the resume, by experience entry id. */
export function applyTailoredExperience(
  resumeData: Record<string, unknown>,
  experience: TailoredExperience | null | undefined,
): void {
  if (!experience) return;
  const items = (
    resumeData.sections as { experience?: { items?: unknown } } | undefined
  )?.experience?.items;
  if (!Array.isArray(items)) return;
  for (const item of items as Array<Record<string, unknown>>) {
    const bullets = experience[String(item.id)];
    if (bullets?.length)
      item.description = `<ul>${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`;
  }
}
