import { z } from "zod";
import type { FieldType, FormField, FormSchema } from "./form-schema.js";
import { schemaHash } from "./form-schema.js";
import { mappedMeaning } from "./generic-schema.js";
import type { ResumeFacts } from "./resume-facts.js";

/**
 * Workday (PHASE1_GREENHOUSE_PLAN.md §12G): its application form only exists after you sign
 * in, one page at a time, so the extension reads the page you're on and the server plans just
 * that page. This turns the page's fields into a FormSchema the usual planner understands.
 *
 * Fields are found by Workday's stable markers: a container `data-automation-id="formField-<key>"`
 * around each field (key below), with the question as its label.
 */

export const workdayPageSchema = z.object({
  /** Workday, or any company's own page read generically (absent: Workday). */
  system: z.enum(["workday", "generic"]).optional(),
  /** The wizard step ("My Information", "Application Questions", ...). */
  step: z.string().max(200),
  fields: z
    .array(
      z.object({
        /** The control's DOM id: how the driver finds it again. */
        ref: z.string().min(1).max(300),
        /** What follows "formField-" in the field container's data-automation-id. */
        key: z.string().max(200),
        label: z.string().max(500),
        /** The whole question when `label` keeps only its start and end (a long questionnaire label). */
        fullLabel: z.string().max(8000).optional(),
        kind: z.enum([
          "text",
          "textarea",
          "dropdown",
          "search",
          "radio",
          "checkbox",
          "date",
          "file",
        ]),
        required: z.boolean(),
        // Country dropdowns list ~250 choices.
        options: z.array(z.string().max(300)).max(500),
        /** Company pages: the repeated group it sits in ("Professional Experience (2)"). */
        block: z
          .object({ id: z.string().max(200), heading: z.string().max(200) })
          .optional(),
        /** Company pages: what it shows now (a block filled from your uploaded resume). */
        value: z.string().max(300).optional(),
        /** Company pages: its placeholder, name and the heading above it (for Claude's map). */
        context: z.string().max(300).optional(),
        /** Company pages: the most characters the text box takes (its maxlength). */
        maxLength: z.number().int().positive().max(100_000).optional(),
        /** Set by Claude's page map: what it takes, when the label alone says nothing. */
        meaning: z.string().max(40).optional(),
        /** Set when Claude mapped the page with your instruction: its meaning comes first. */
        meaningByYou: z.boolean().optional(),
        /** Set by Claude's page map: what kind of input it really is. */
        widget: z
          .enum(["tags", "date", "search", "captcha", "autocomplete", "phone-country", "rich-text"])
          .optional(),
      }),
    )
    .max(200),
  /** Company pages: entries shown as summaries already (a card with an Edit), not as fields. */
  cards: z
    .array(z.object({ heading: z.string().max(200), text: z.string().max(600) }))
    .max(40)
    .optional(),
  /** Company pages: buttons that show hidden fields (an entry's Edit, a collapsed section). */
  revealers: z
    .array(
      z.object({
        ref: z.string().max(60),
        label: z.string().max(200),
        heading: z.string().max(200),
        collapsed: z.boolean(),
        /** Set by Claude's page map: click it, fields that need filling are behind it. */
        reveal: z.boolean().optional(),
      }),
    )
    .max(30)
    .optional(),
  /** My Experience's sections with an Add button, and how many entries each has now. */
  sections: z
    .array(
      z.object({
        /** The section's heading id ("Work-Experience-section"). */
        id: z.string().max(200),
        label: z.string().max(200),
        entries: z.number().int().min(0).max(100),
      }),
    )
    .max(30)
    .optional(),
  /**
   * Company pages: sections the page offers to add an entry to ("+ Add Education Details"),
   * by their name, even with no entry yet.
   */
  addable: z.array(z.string().max(100)).max(10).optional(),
});

export type WorkdayPage = z.infer<typeof workdayPageSchema>;
type PageField = WorkdayPage["fields"][number];

/** Workday's own field keys with a known meaning (the classifier's shared names). */
const CANONICAL: Record<string, string> = {
  "legalName--firstName": "first_name",
  "legalName--lastName": "last_name",
  email: "email",
  phoneNumber: "phone",
  // Search-and-pick: your country's name finds its "India (+91)".
  countryPhoneCode: "country",
  phoneType: "phone_type",
  country: "country",
  city: "location",
  candidateIsPreviousWorker: "worked_here",
  // Search-and-pick, one skill at a time: from your Job Ops resume.
  skills: "skills",
};

/** Optional extras, left to you. */
const LEFT_ALONE =
  /^(legalName--\w+Local|legalName--middleName|preferredCheck|extension|websites?|url|certification\w*|language\w*)$/;
/**
 * Local-script names a tenant made required ("Local Given Name(s)"): your own name, as the
 * page refuses them empty. Optional ones are still left alone.
 */
const REQUIRED_LOCAL_NAME: Record<string, string> = {
  "legalName--firstNameLocal": "first_name",
  "legalName--lastNameLocal": "last_name",
};
const requiredLocalName = (field: PageField): string | undefined =>
  field.required ? REQUIRED_LOCAL_NAME[field.key] : undefined;

/**
 * Work history and education entries ("workExperience-129--jobTitle"): the n-th entry on the
 * page is filled from the n-th on your Job Ops resume (most recent job, highest degree first).
 */
const HISTORY = /^(workExperience|education)-([^-]+)--/;
/** Other repeated sections (certifications, languages, websites): left to you. */
const REPEATED = /^(certification|language|website)s?-/i;
/**
 * A language entry the page refuses empty: asked in words that say what it's about ("Overall"
 * alone doesn't), and answered from the languages you speak.
 */
const requiredLanguage = (field: PageField): string | null =>
  field.required && /^languages?-/i.test(field.ref)
    ? field.key === "language"
      ? "Which languages do you speak fluently?"
      : `Language proficiency: ${field.label.replace(/\*$/, "").trim()}`
    : null;

/** "history.experience.0.jobTitle" for each work history / education field, by entry order. */
function historyNames(fields: readonly PageField[]): Map<string, string> {
  const entries = new Map<string, number>();
  const names = new Map<string, string>();
  for (const field of fields) {
    const match = HISTORY.exec(field.ref);
    if (!match) continue;
    const section = match[1] === "workExperience" ? "experience" : "education";
    const entry = `${match[1]}-${match[2]}`;
    if (!entries.has(entry))
      entries.set(
        entry,
        [...entries.keys()].filter((e) => e.startsWith(`${match[1]}-`)).length,
      );
    names.set(
      field.ref,
      `history.${section}.${entries.get(entry)}.${field.ref.slice(match[0].length)}`,
    );
  }
  return names;
}

function typeOf(field: PageField, history: boolean): FieldType {
  const language = requiredLanguage(field) !== null;
  if (REPEATED.test(field.ref) && !language) return "hidden";
  // Dates are typed ("09/2025", "2019"), but only work history and education have answers.
  // A required one elsewhere ("When are you available to start?") is planned too: left out,
  // the page refuses it ("Required and still empty: Month / Day / Year").
  if (field.kind === "date") return history || field.required ? "text" : "hidden";
  if (!history && field.kind === "text" && requiredLocalName(field)) return "text";
  if (!history && !language && LEFT_ALONE.test(field.key) && !CANONICAL[field.key])
    return "hidden";
  if (field.key === "skills") return "multiselect";
  switch (field.kind) {
    case "textarea":
      return "textarea";
    case "file":
      return "file";
    case "dropdown":
    case "search":
    case "radio":
    case "checkbox":
      return "select";
    default:
      return "text";
  }
}

const SECTION: Record<string, FormField["section"]> = {
  "Voluntary Disclosures": "demographic",
  "Self Identify": "demographic",
};

export function parseWorkdayPage(page: WorkdayPage, title: string): FormSchema {
  const history = historyNames(page.fields);
  const fields: FormField[] = page.fields.map((f) => {
    const type = typeOf(f, history.has(f.ref));
    const canonical =
      f.kind === "file"
        ? "resume"
        : // Claude's page map only where Workday's own keys say nothing.
          (history.get(f.ref) ??
          CANONICAL[f.key] ??
          (f.kind === "text" ? requiredLocalName(f) : undefined) ??
          mappedMeaning(f));
    return {
      ref: f.ref,
      ...(canonical ? { canonical } : {}),
      label: requiredLanguage(f) ?? f.label.replace(/\*$/, "").trim(),
      ...(f.fullLabel ? { fullLabel: f.fullLabel } : {}),
      type,
      required: f.required,
      // A lone checkbox is a one-choice question ("I consent to the terms").
      options: (f.kind === "checkbox" && f.options.length === 0
        ? [f.label]
        : f.options
      ).map((o) => {
        const label = o.replace(/\*$/, "").trim();
        return { label, value: label };
      }),
      section: SECTION[page.step] ?? "main",
    };
  });
  return {
    postingId: page.step,
    title,
    location: "",
    education: null,
    fields,
    hash: schemaHash({ step: page.step, fields }),
  };
}

/** A number box of Workday's takes 0 as empty ("is required and must have a value"): one day, the least it takes. */
export const leastNotice = <T extends { readonly label: string; readonly type: string; readonly value: unknown }>(entry: T): T =>
  entry.type === "text" && entry.value === "0" && /notice/i.test(entry.label) ? { ...entry, value: "1" } : entry;

/** Workday's section headings for the entries your resume has. */
const SECTION_IDS: readonly [RegExp, (resume: ResumeFacts) => number][] = [
  [/^work-experience-section$/i, (r) => r.experience.length],
  [/^education-section$/i, (r) => r.education.length],
];
/**
 * Fallback when a tenant renames the section ("Work History (Optional)" at Salesforce):
 * matched on the heading's words, with "(Optional)" and similar dropped.
 */
const SECTION_WORDS: readonly [RegExp, (resume: ResumeFacts) => number][] = [
  [
    /^(work (experience|history)|employment( history)?|professional experience|experience)$/i,
    (r) => r.experience.length,
  ],
  [/^education( history)?$/i, (r) => r.education.length],
];
/** Never add more than this many entries to one section. */
const MAX_ADDED = 10;

function headingWords(section: { id: string; label: string }): string[] {
  const clean = (s: string) =>
    s
      .replace(/-section$/i, "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return [clean(section.label), clean(section.id)].filter(Boolean);
}

function wantedFor(
  section: { id: string; label: string },
  resume: ResumeFacts,
): number | undefined {
  const exact = SECTION_IDS.find(([id]) => id.test(section.id));
  if (exact) return exact[1](resume);
  const words = headingWords(section);
  return SECTION_WORDS.find(([re]) => words.some((w) => re.test(w)))?.[1](
    resume,
  );
}

/** Entries to add (Add button clicks) so each section has one per entry on your resume. */
export function entriesToAdd(
  page: WorkdayPage,
  resume: ResumeFacts,
): { section: string; count: number }[] {
  return (page.sections ?? []).flatMap((section) => {
    const wanted = wantedFor(section, resume);
    const count = Math.min((wanted ?? 0) - section.entries, MAX_ADDED);
    return count > 0 ? [{ section: section.id, count }] : [];
  });
}
