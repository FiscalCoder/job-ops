import { format } from "date-fns";
import { bankKeyDef, isProtectedKey, splitList } from "../bank/catalogue.js";
import { factSources, unverifiedFacts } from "../claude/fact-guard.js";
import { type ClaudeAnswer, resumeForPrompt } from "../claude/questions.js";
import type { LearnedAnswer } from "../store/learned-answers-repo.js";
import { formatBankValue } from "./bank-format.js";
import { type ActionClass, asksForWriting, classifyField, type FieldRule } from "./classify.js";
import { citizenshipsIn, countryOf } from "./country.js";
import { EMPLOYER_ADDRESSES_KEY, employerAddress } from "./employer-address.js";
import type { FieldType, FormField, FormSchema } from "./gh-schema.js";
import { findDeclineOption, pickOption, pickOptions } from "./options.js";
import type { DegreeLevel, ResumeFacts, YearMonth } from "./resume-facts.js";

/**
 * Builds a fill plan: for every field, the proposed value, where it came from, its action class
 * (how it is gated during the supervised run) and whether it needs you. Plain code decides
 * everything it can; questions it doesn't recognise use Claude's checked answers when given
 * (always gated on your click). Nothing is guessed: a missing answer becomes "needs you".
 */

export type EntryStatus = "fill" | "needs-you" | "skip";

export interface PlanEntry {
  readonly ref: string;
  readonly label: string;
  readonly section: FormField["section"];
  /** The page's heading for the group it sits in ("Professional Experience (2)"). */
  readonly group?: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly actionClass: ActionClass;
  readonly status: EntryStatus;
  /** What to type, or the chosen option labels for selects. */
  readonly value: string | readonly string[] | null;
  /** Greenhouse option values for selects (what the form submits). */
  readonly optionValues: readonly string[] | null;
  readonly source: string;
  readonly reason?: string;
  readonly bankKey?: string;
  /** What kind of input it really is, from Claude's page map (the driver's hint). */
  readonly widget?: FormField["widget"];
  /** A searched list without your answer: what else to search for, in order ("Other"). */
  readonly alternatives?: readonly string[];
  /** Filled, but worth a look at review (Claude was unsure). */
  readonly check?: string;
}

export interface PlanSummary {
  readonly fill: number;
  readonly auto: number;
  readonly confirm: number;
  readonly protected: number;
  readonly needsYou: number;
  readonly skipped: number;
  readonly estMinutes: number;
}

export interface FillPlan {
  readonly schemaHash: string;
  readonly jobCountry: string | null;
  readonly entries: readonly PlanEntry[];
  readonly summary: PlanSummary;
}

export interface PlanInput {
  readonly schema: FormSchema;
  readonly resume: ResumeFacts;
  readonly bank: ReadonlyMap<string, string>;
  /** Job Ops' location text, used when the Greenhouse posting's location names no country. */
  readonly jobLocation?: string | null;
  /** Claude's answers to unrecognised questions, by field ref (see claude/answerer.ts). */
  readonly claude?: ReadonlyMap<string, ClaudeAnswer>;
  /** Why there are no Claude answers (no key, or the call failed), shown on those questions. */
  readonly claudeProblem?: string;
  /** Your earlier answer to the same question on another form, if any (before Claude). */
  readonly learned?: (label: string) => LearnedAnswer | null;
}

interface Resolved {
  readonly value: string | readonly string[] | null;
  readonly source: string;
  readonly reason?: string;
  readonly bankKey?: string;
  /** Equivalent phrasings to try against a select's choices ("1 month" for 30 days). */
  readonly alternatives?: readonly string[];
  /** For selects: an option already chosen by the rule (decline / consent). */
  readonly option?: { label: string; value: string };
  /** Overrides the field's class (a Claude answer that points to a protected saved answer). */
  readonly actionClass?: ActionClass;
  /** Filled, but worth a look at review (Claude was unsure). */
  readonly check?: string;
}

const DEGREE_LABEL: Record<DegreeLevel, string> = {
  high_school: "High School",
  associate: "Associate's Degree",
  bachelor: "Bachelor's Degree",
  master: "Master's Degree",
  doctorate: "Doctorate",
};

/** Other ways forms name each level (Walmart's Workday: "Bachelors", "Masters"). */
const DEGREE_WORDS: Record<DegreeLevel, readonly string[]> = {
  high_school: ["High School", "Secondary School"],
  associate: ["Associates", "Associate"],
  bachelor: ["Bachelors", "Bachelor", "Undergraduate"],
  master: ["Masters", "Master", "Postgraduate"],
  doctorate: ["Doctorate", "PhD", "Doctoral"],
};

const AFFIRMATIVE =
  /^(yes|i agree|agree|i confirm|confirm|i acknowledge|acknowledge|i accept|accept|i understand|i certify|i have read)/i;
/** "I do not agree", "I don't consent": never taken as the agreeing choice. */
const NEGATIVE = /\b(not|no|decline|disagree)\b|n't\b/i;

const missing = (
  source: string,
  reason: string,
  bankKey?: string,
): Resolved => ({
  value: null,
  source,
  reason,
  ...(bankKey ? { bankKey } : {}),
});

/** A start date that has passed means "any time": today. */
function notPast(stored: string): string {
  const today = format(new Date(), "yyyy-MM-dd");
  return /^\d{4}-\d{2}-\d{2}$/.test(stored) && stored < today ? today : stored;
}

/** "…in your country of residence", "…where you're planning to work from": where you live. */
const WHERE_YOU_ARE =
  /country of residence|your current (location|country)|(country|location) (where|in which) you('re| are)?\b.{0,20}\b(live|living|reside|residing|located|based|plan|planning)\b/;

function fromBank(
  key: string,
  stored: string,
  field: FormField,
  jobCountry: string | null,
  bankKey: string,
): Resolved {
  const formatted = formatBankValue(
    bankKeyDef(key)?.kind ?? "text",
    key === "work.earliest_start_date" ? notPast(stored) : stored,
    field,
    jobCountry,
  );
  if ("needsYou" in formatted)
    return missing(`bank:${key}`, formatted.needsYou, bankKey);
  return {
    value: formatted.value,
    alternatives: formatted.alternatives,
    source: `bank:${key}`,
    bankKey,
  };
}

function resolveBank(
  rule: { key: string; fallbackKey?: string },
  bank: PlanInput["bank"],
  field: FormField,
  jobCountry: string | null,
): Resolved {
  const own = bank.get(rule.key)?.trim();
  if (own) return fromBank(rule.key, own, field, jobCountry, rule.key);
  const fallback = rule.fallbackKey
    ? bank.get(rule.fallbackKey)?.trim()
    : undefined;
  if (fallback && rule.fallbackKey)
    return fromBank(rule.fallbackKey, fallback, field, jobCountry, rule.key);
  return missing(
    `bank:${rule.key}`,
    "No saved answer in your answer bank",
    rule.key,
  );
}

function resolveProfile(
  fact: string,
  resume: ResumeFacts,
  bank: PlanInput["bank"],
  required: boolean,
): Resolved {
  const recent = resume.experience[0];
  const values: Record<string, string | null | undefined> = {
    email: resume.email,
    phone: resume.phone,
    linkedin: resume.links.linkedin,
    github: resume.links.github,
    website: resume.links.website ?? resume.links.linkedin,
    recent_employer: recent?.company,
    recent_title: recent?.title,
  };
  const value = values[fact];
  if (value) return { value, source: `resume:${fact}` };
  // No GitHub on your resume: what you say instead. A sentence ("my repositories are private")
  // only where the form insists; an optional field takes a link or stays empty.
  const instead = fact === "github" ? bank.get("profile.github")?.trim() : "";
  return instead && (required || !/\s/.test(instead))
    ? { value: instead, source: "bank:profile.github" }
    : missing(`resume:${fact}`, "Not on your Job Ops resume");
}

function resolveWorkAuth(
  ask: "authorized" | "sponsorship",
  label: string,
  input: PlanInput,
  jobCountry: string | null,
): Resolved {
  const key = "work.authorized_countries";
  const countries = splitList(input.bank.get(key) ?? "");
  if (countries.length === 0)
    return missing(
      `bank:${key}`,
      "Add the countries you can work in without sponsorship",
      key,
    );
  // The job names no country ("Remote job"): the one the question asks about, if it names one
  // ("…to work in Germany/the EU?"). Lowercase "us" is a pronoun there, not the country.
  const home = WHERE_YOU_ARE.test(label.toLowerCase().replace(/’/g, "'"))
    ? countryOf(input.bank.get("location.current_country") ?? "")
    : null;
  // A country the question names comes before the job's: "eligible to work in Mexico?" on a job
  // in India (a form shared by all offices) was answered for India.
  const asked = countryOf(label.replace(/\([^)]*\)/g, " ").replace(/\bus\b/g, " "));
  const country = home ?? asked ?? jobCountry;
  if (!country)
    return missing(`bank:${key}`, "Couldn't tell which country this job is in");
  const authorized = countries.some(
    (c) =>
      countryOf(c) === country ||
      c.toLowerCase() === country.toLowerCase(),
  );
  const yes = ask === "authorized" ? authorized : !authorized;
  return {
    value: yes ? "Yes" : "No",
    source: home
      ? `bank:${key} (where you live: ${country})`
      : asked
      ? `bank:${key} (the question asks about ${country})`
      : `bank:${key} (job in ${country})`,
    bankKey: key,
  };
}

/** Country names (or US / UK / UAE), not cities: "Bengaluru" names a city, not India. */
const COUNTRY_SHORT = new Set([
  "us",
  "usa",
  "uk",
  "uae",
  "united states of america",
]);
const placeName = (s: string) =>
  s
    .toLowerCase()
    .replace(/^the /, "")
    .replace(/[^a-z ]/g, "")
    .trim();

function asCountry(place: string): string | null {
  const country = countryOf(place);
  return country &&
    (placeName(place) === placeName(country) ||
      COUNTRY_SHORT.has(placeName(place)))
    ? country
    : null;
}

/**
 * "Are you located in <place>?": Yes when it's your saved country, city or state; No only when
 * it's clearly another country. Anything else (a region, another city) goes to Claude.
 */
/** The answer your saved location gives, or null when it can't settle the question. */
function locatedIn(place: string, bank: PlanInput["bank"]): Resolved | null {
  const key = "location.current_country";
  const country = bank.get(key)?.trim() ?? "";
  const city = bank.get("location.current_city")?.trim() ?? "";
  const state = bank.get("location.state")?.trim() ?? "";
  if (!country && !city)
    return missing(`bank:${key}`, "Add your current country and city", key);
  const source = `bank:location (asked about ${place})`;
  const asked = asCountry(place);
  const mine = country ? countryOf(country) : null;
  if (asked && mine)
    return { value: asked === mine ? "Yes" : "No", source, bankKey: key };
  if ([city, state].some((v) => v && placeName(v) === placeName(place)))
    return { value: "Yes", source, bankKey: "location.current_city" };
  return null;
}

/** True when your saved location settles "Are you located in <place>?" (no Claude needed). */
export const locationSettles = (
  place: string,
  bank: PlanInput["bank"],
): boolean => locatedIn(place, bank) !== null;

/** "…of the country you are applying to?", "…in which this job is based?": the job's own country. */
const JOB_COUNTRY_ASKED =
  /\bcountry (?:(?:that|which|where|in which) )?(?:you(?:'re| are)? (?:currently )?apply(?:ing)?\b|(?:this|the) (?:job|role|position|vacancy) is (?:based|located)\b)/i;

/** Yes or No from your saved citizenship; null when it can't settle the question. */
export function citizenOf(label: string, bank: PlanInput["bank"], jobCountry?: string | null): "Yes" | "No" | null {
  const mine = countryOf(bank.get("identity.citizenship") ?? "");
  // An Overseas Citizen of India is another country's citizen: never India's own.
  const others = label.replace(/\boverseas citizens?(ship)? of india\b/gi, "");
  const named = citizenshipsIn(others);
  if (others !== label && !named.size) return mine === "India" ? "No" : null;
  // No country named, but the job's ("a citizen of the country you are applying to?").
  const asked =
    !named.size && jobCountry && JOB_COUNTRY_ASKED.test(label.replace(/’/g, "'"))
      ? new Set([jobCountry])
      : named;
  if (!mine || !asked.size || asked.has("European Union")) return null;
  if (asked.has(mine)) return "Yes";
  // The right to work there could be a green card: that one is yours to answer.
  const authorized = citizenshipsIn(bank.get("work.authorized_countries") ?? "");
  return authorized.size && ![...asked].some((c) => authorized.has(c)) ? "No" : null;
}

function resolveLocatedIn(
  place: string,
  field: FormField,
  input: PlanInput,
  jobCountry: string | null,
): Resolved | "skip" {
  return (
    locatedIn(place, input.bank) ?? resolveClaude(field, input, jobCountry)
  );
}

function resolveEducation(
  part: "school" | "degree" | "discipline",
  resume: ResumeFacts,
): Resolved {
  const top = resume.education[0];
  if (!top)
    return missing("resume:education", "No education on your Job Ops resume");
  const value =
    part === "school"
      ? top.school
      : part === "degree"
        ? top.level
          ? DEGREE_LABEL[top.level]
          : top.degree
        : top.area;
  return value
    ? {
        value,
        source: `resume:education.${part}`,
        alternatives:
          part === "degree" && top.level && top.degree
            ? [top.degree, ...DEGREE_WORDS[top.level]]
            : educationFallbacks(part, value),
      }
    : missing("resume:education", `No ${part} on your resume`);
}

/**
 * What to search for when a school or discipline list doesn't have yours (Greenhouse's fixed
 * lists): a discipline's shorter wording ("Information System Management" finds "Information
 * Systems"), then "Other", as you'd pick yourself.
 */
export function educationFallbacks(
  part: string,
  value: string,
): readonly string[] {
  // A college or university the list doesn't have: its "Other" (or "Others") as a last resort.
  if (part === "school") return ["Other", "Others"];
  if (part !== "discipline" && part !== "fieldOfStudy") return [];
  const words = value.split(/\s+/).filter(Boolean);
  const shorter = [];
  for (let n = words.length - 1; n >= 2; n--)
    shorter.push(words.slice(0, n).join(" "));
  return [...shorter, "Other"];
}

/** A resume month as Workday types it: "09/2025" (null when the month isn't known). */
const monthYear = (point: YearMonth | null) =>
  point?.month ? `${String(point.month).padStart(2, "0")}/${point.year}` : null;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A resume month as a dropdown may list it: "December", "Dec", "12". */
function monthAnswer(point: YearMonth | null, source: string): Resolved | null {
  const name = point?.month ? MONTHS[point.month - 1] : undefined;
  if (!point?.month || !name) return null;
  return {
    value: name,
    alternatives: [
      name.slice(0, 3),
      String(point.month).padStart(2, "0"),
      String(point.month),
    ],
    source,
  };
}

/**
 * One part of a split date (iCIMS: month and day dropdowns, a year box). Resumes have no day,
 * so the 1st stands in for it.
 */
function datePart(
  point: YearMonth | null,
  part: string,
  source: string,
): Resolved | null {
  if (!point) return null;
  if (part.endsWith("Month")) return monthAnswer(point, source);
  if (part.endsWith("Day")) return point.month ? { value: "1", source } : null;
  if (part.endsWith("Year")) return { value: String(point.year), source };
  return null;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A field asking for days ("Available To Join (in days)") planned with a date (your earliest
 * start date): the number of days from today to it, never below 0. Other entries as they are.
 */
export function daysForDateAnswers<T extends PlanEntry>(
  entries: readonly T[],
  today: Date,
): T[] {
  return entries.map((entry) => {
    const date =
      typeof entry.value === "string" ? ISO_DATE.exec(entry.value) : null;
    if (!date || !/\bdays?\b/i.test(entry.label)) return entry;
    const at = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    const from = Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );
    const days = Math.max(0, Math.round((at - from) / DAY_MS));
    return {
      ...entry,
      value: String(days),
      ...(entry.optionValues ? { optionValues: [String(days)] } : {}),
      source: `${entry.source} (in days from today)`,
    };
  });
}

/** Where the job was: your saved address for that employer, else the city on your resume. */
function employerPlace(
  part: string,
  job: ResumeFacts["experience"][number],
  bank: PlanInput["bank"],
): string | null {
  const saved = employerAddress(bank.get(EMPLOYER_ADDRESSES_KEY), job.company);
  switch (part) {
    case "employerAddress":
      return saved?.street || null;
    case "employerCity":
      return saved?.city || job.location || null;
    case "employerZip":
      return saved?.postalCode || null;
    case "employerState":
      return saved?.state || null;
    case "employerCountry":
      return saved?.country || null;
    default:
      return null;
  }
}

/** One part of the n-th job / degree on your resume; "skip" when it doesn't apply. */
function resolveHistory(
  rule: Extract<FieldRule, { kind: "history" }>,
  field: FormField,
  resume: ResumeFacts,
  bank: PlanInput["bank"],
): Resolved | "skip" {
  const source = `resume:${rule.section}.${rule.index}.${rule.part}`;
  const answer = (value: string | null | undefined): Resolved | "skip" =>
    value
      ? { value, source }
      : field.required
        ? missing(source, `No ${field.label.toLowerCase()} on your resume`)
        : "skip";
  if (rule.section === "experience") {
    const job = resume.experience[rule.index];
    // More entries on the page than jobs on your resume: those are yours.
    if (!job) return "skip";
    if (/^start(Month|Day|Year)$/.test(rule.part))
      return datePart(job.start, rule.part, source) ?? answer(null);
    if (/^end(Month|Day|Year)$/.test(rule.part))
      return job.current
        ? "skip"
        : (datePart(job.end, rule.part, source) ?? answer(null));
    if (rule.part.startsWith("employer")) {
      const place = employerPlace(rule.part, job, bank);
      // Not saved for this employer: left empty, never your own address.
      return place
        ? { value: place, source: `${source} (${EMPLOYER_ADDRESSES_KEY})` }
        : "skip";
    }
    switch (rule.part) {
      case "jobTitle":
        return answer(job.title);
      case "companyName":
        return answer(job.company);
      case "location":
        return answer(job.location);
      case "currentlyWorkHere":
        return job.current
          ? answer(field.options[0]?.label ?? field.label)
          : "skip";
      case "startDate":
        return answer(monthYear(job.start));
      case "endDate":
        return job.current ? "skip" : answer(monthYear(job.end));
      case "roleDescription":
        return answer(job.description);
      default:
        return "skip";
    }
  }
  const degree = resume.education[rule.index];
  if (!degree) return "skip";
  const split = /^(start|end)(Month|Day|Year)$/.exec(rule.part);
  if (split) {
    const start = split[1] === "start";
    const year = start ? degree.startYear : degree.endYear;
    const point = (start ? degree.start : degree.end) ?? (year ? { year, month: null } : null);
    return datePart(point, rule.part, source) ?? answer(null);
  }
  switch (rule.part) {
    // A search on some sites ("school"), a text box on others (Walmart's "schoolName").
    case "school":
    case "schoolName":
      return degree.school
        ? {
            value: degree.school,
            source,
            alternatives: educationFallbacks("school", degree.school),
          }
        : answer(null);
    case "degree":
      return degree.level
        ? {
            value: DEGREE_LABEL[degree.level],
            // Your own degree right after the level: which subject (BS, BA, B.Com, BBA…) a list
            // means is your degree's call, not a guess from the level.
            alternatives: [degree.degree, ...DEGREE_WORDS[degree.level]],
            source,
          }
        : answer(degree.degree);
    case "fieldOfStudy":
      return degree.area
        ? {
            value: degree.area,
            source,
            alternatives: educationFallbacks("fieldOfStudy", degree.area),
          }
        : answer(null);
    case "graduated":
      return degree.endYear && degree.endYear > new Date().getFullYear()
        ? { value: "No", source }
        : { value: "Yes", source };
    case "startDate":
      return answer(monthYear(degree.start ?? null));
    case "endDate":
      return answer(monthYear(degree.end ?? null));
    case "firstYearAttended":
      return answer(degree.startYear ? String(degree.startYear) : null);
    case "lastYearAttended":
      return answer(degree.endYear ? String(degree.endYear) : null);
    default:
      return "skip";
  }
}

/** Skills to add one by one: each skill group's keywords (or its name when it has none). */
const MAX_SKILLS = 20;

function resolveSkills(resume: ResumeFacts): Resolved {
  const skills = [
    ...new Set(
      resume.skills.flatMap((s) => (s.keywords.length ? s.keywords : [s.name])),
    ),
  ].filter(Boolean);
  return skills.length
    ? { value: skills.slice(0, MAX_SKILLS), source: "resume:skills" }
    : missing("resume:skills", "No skills on your Job Ops resume");
}

function resolveRule(
  rule: FieldRule,
  field: FormField,
  input: PlanInput,
  jobCountry: string | null,
): Resolved | "skip" {
  switch (rule.kind) {
    case "hidden":
      return "skip";
    case "bank": {
      // "Canada Province/Territory" asks people in Canada only.
      const place = rule.key === "location.state" ? countryOf(field.label) : null;
      const home = input.bank.get("location.current_country") ?? "";
      if (place && home && place !== countryOf(home) && !field.required) return "skip";
      return resolveBank(rule, input.bank, field, jobCountry);
    }
    case "full-name": {
      const legal = input.bank.get("identity.legal_name")?.trim();
      if (legal && /\blegal\b/i.test(field.label))
        return {
          value: legal,
          source: "bank:identity.legal_name",
          bankKey: "identity.legal_name",
        };
      const first = input.bank.get("identity.first_name")?.trim();
      const last = input.bank.get("identity.last_name")?.trim();
      return first
        ? {
            value: [first, last].filter(Boolean).join(" "),
            source: "bank:identity.first_name+last_name",
            bankKey: "identity.first_name",
          }
        : missing(
            "bank:identity.first_name",
            "No saved answer in your answer bank",
            "identity.first_name",
          );
    }
    case "profile":
      return resolveProfile(rule.fact, input.resume, input.bank, field.required);
    case "work-auth":
      return resolveWorkAuth(rule.ask, field.label, input, jobCountry);
    case "resume-file":
      return {
        value: "Tailored resume (PDF from Job Ops)",
        source: "jobops:tailored-pdf",
      };
    case "cover-letter":
      return field.required
        ? missing("draft", "A cover letter is required")
        : "skip";
    case "attachment":
      return field.required
        ? missing(
            "you",
            "An upload that isn't your resume: attach the file yourself",
          )
        : "skip";
    case "education":
      return resolveEducation(rule.part, input.resume);
    case "consent": {
      if (rule.key && !/^yes\b/i.test(input.bank.get(rule.key)?.trim() ?? ""))
        return missing(
          `bank:${rule.key}`,
          "No saved answer in your answer bank",
          rule.key,
        );
      const agreeing =
        field.options.length === 1
          ? field.options
          : field.options.filter(
              (o) =>
                AFFIRMATIVE.test(o.label.trim()) && !NEGATIVE.test(o.label),
            );
      // Two choices that both agree ("I agree", "I agree and want job alerts"): don't guess.
      if (agreeing.length > 1)
        return missing("rule:consent", "More than one 'agree' choice");
      const option = agreeing[0];
      return option
        ? { value: option.label, source: "rule:consent", option }
        : missing("rule:consent", "No 'agree' choice found");
    }
    case "eeo": {
      const saved = input.bank.get(rule.key)?.trim();
      if (saved)
        return { value: saved, source: `bank:${rule.key}`, bankKey: rule.key };
      const decline = findDeclineOption(field.options);
      return decline
        ? {
            value: decline.label,
            source: "rule:decline-to-answer",
            option: decline,
          }
        : missing(
            `bank:${rule.key}`,
            "No 'decline to answer' choice; pick an answer",
            rule.key,
          );
    }
    case "signature": {
      const typed = (key: string) => input.bank.get(key)?.trim();
      const name = typed("identity.legal_name") || [typed("identity.first_name"), typed("identity.last_name")].filter(Boolean).join(" ");
      if (rule.name && !name)
        return missing("bank:identity.first_name", "No saved answer in your answer bank", "identity.first_name");
      if (rule.initials) {
        // Your first and last name's initials; a saved legal name's words when those aren't saved.
        const words = typed("identity.first_name")
          ? [typed("identity.first_name"), typed("identity.last_name")]
          : name.split(/\s+/);
        const initials = words.map((w) => [...(w ?? "")][0] ?? "").join("").toUpperCase();
        return { value: initials, source: "rule:signature" };
      }
      // Beside a name the month is spelled out; alone, as every other date is given.
      const date = rule.date && format(new Date(), rule.name ? "d MMMM yyyy" : "yyyy-MM-dd");
      return { value: [rule.name && name, date].filter(Boolean).join(", "), source: "rule:signature" };
    }
    case "sanctions":
      return resolveSanctions(field, input);
    case "fixed":
      return { value: rule.value, source: "rule:fixed" };
    case "history":
      return resolveHistory(rule, field, input.resume, input.bank);
    case "skills":
      return resolveSkills(input.resume);
    case "located-in":
      return resolveLocatedIn(rule.place, field, input, jobCountry);
    case "citizen-of": {
      const value = citizenOf(field.label, input.bank, jobCountry);
      return value ? { value, source: "bank:identity.citizenship" } : resolveClaude(field, input, jobCountry);
    }
    case "question":
      return resolveClaude(field, input, jobCountry);
    case "yours":
      return (
        fromLearned(field, input.learned, input) ??
        (field.required ? missing("you", rule.reason) : "skip")
      );
  }
}

const NONE_APPLIES = /^(none|no,? none|not applicable|n\/a)\b/i;

/** "None of the above" when the question names neither your country nor your citizenship. */
function resolveSanctions(field: FormField, input: PlanInput): Resolved {
  const saved = (key: string) => input.bank.get(key)?.trim().toLowerCase() ?? "";
  const country = saved("location.current_country");
  const citizenship = saved("identity.citizenship");
  // A long label is shortened in the middle (its list of countries): the whole of it is looked in.
  const asked = [field.fullLabel ?? field.label, ...field.options.map((o) => o.label)].join(" ").toLowerCase();
  if (!country || !citizenship || asked.includes(country) || asked.includes(citizenship))
    return missing("rule:sanctions", "A sanctions question your saved country and citizenship don't settle");
  // Even the whole label was cut: its list may go on past what was read.
  if ((field.fullLabel?.length ?? 0) >= 8000)
    return missing("rule:sanctions", "A sanctions question too long to read whole");
  const none = field.options.filter(
    (o) =>
      NONE_APPLIES.test(o.label.trim()) ||
      // "I confirm that I am not subject to sanctions": I confirm.
      (/\b(confirm|certify|declare)\b.*\bnot\b/i.test(field.label) && AFFIRMATIVE.test(o.label.trim()) && !NEGATIVE.test(o.label)),
  );
  const aboutYou =
    /\b(are|do|have) you\b.*\b(citizens?|nationals?|residents?|resid(e|ing)|located|live|living)\b/i.test(field.label);
  const option =
    none.length === 1
      ? none[0]
      : aboutYou
        ? field.options.find((o) => /^no\b/i.test(o.label.trim()))
        : undefined;
  if (option) return { value: option.label, source: "rule:sanctions", option };
  // The choices show only once the list is open.
  if (!field.options.length && /\b(any|which) of the (below|following|above)\b/i.test(field.label))
    return { value: "None of the above", source: "rule:sanctions" };
  return !field.options.length && aboutYou
    ? { value: "No", source: "rule:sanctions" }
    : missing("rule:sanctions", "No choice says that none of it applies");
}

/** Below this, Claude's answer is still filled, and listed at review for you to check. */
const MIN_CONFIDENCE = 0.5;
const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;
const unsure = (confidence: number, what: string) =>
  `Claude was unsure (${percent(confidence)}) about ${what}`;
const shortModel = (model: string) =>
  model.replace(/^claude-/, "").replace(/-\d.*$/, "");

const LEARNED_HOW = {
  typed: "typed this answer",
  edited: "gave this answer",
  accepted: "kept Claude's answer in an application you submitted",
} as const;

/**
 * What a reused Claude answer claims that your resume and saved answers don't back: it was
 * checked for another job, and may name that employer or borrow that posting's claims.
 */
function recheck(text: string, input: PlanInput): string | undefined {
  const unverified = unverifiedFacts(
    text,
    factSources([
      resumeForPrompt(input.resume),
      input.schema.title,
      ...input.bank.values(),
    ]),
  );
  return unverified.length
    ? `Claude's earlier answer, not in your resume: ${unverified.slice(0, 6).join(", ")}`
    : undefined;
}

/** Your remembered answer, when it still fits this form's choices. */
function fromLearned(
  field: FormField,
  lookup: PlanInput["learned"],
  input?: PlanInput,
): Resolved | null {
  const learned = lookup?.(field.label);
  if (!learned) return null;
  const values = Array.isArray(learned.value)
    ? (learned.value as readonly string[])
    : [learned.value as string];
  if (field.type === "select" && !pickOption(field.options, values[0] ?? ""))
    return null;
  if (
    field.type === "multiselect" &&
    pickOptions(field.options, values).missing.length > 0
  )
    return null;
  const when = learned.updatedAt.slice(0, 10);
  const value = field.type === "multiselect" ? values : values.join(", ");
  const check =
    input && learned.how === "accepted" && typeof value === "string"
      ? recheck(value, input)
      : undefined;
  return {
    value,
    source: `learned: you ${LEARNED_HOW[learned.how]} on ${when}`,
    ...(check ? { check } : {}),
  };
}

/** True when the plan will use your remembered answer (so Claude needn't be asked). */
export const hasRememberedAnswer = (
  field: FormField,
  lookup: PlanInput["learned"],
): boolean => fromLearned(field, lookup) !== null;

/** An end-date part of a job ("End date month", "To year", "End Date"). */
const END_DATE_LABEL =
  /^(end|to|until|finish)( date)?( (month|year|day))?\b|\bend date\b|^(month|year) (ended|to)\b/i;
/** Claude's reason for not answering is that the job is the one you're in now. */
const CURRENT_ROLE =
  /\b(present|current(ly)?|ongoing|still (work|employed)|no end date)\b/i;

/**
 * An optional end date for the job you're still in: nothing to give, so it's left empty.
 * Before, this went to Claude's takeover, which could only conclude the same thing.
 */
export const currentRoleEndDate = (field: FormField, why: string): boolean =>
  !field.required &&
  END_DATE_LABEL.test(field.label.trim()) &&
  CURRENT_ROLE.test(why);

function resolveClaude(
  field: FormField,
  input: PlanInput,
  jobCountry: string | null,
): Resolved | "skip" {
  const remembered = fromLearned(field, input.learned, input);
  if (remembered) return remembered;
  const answer = input.claude?.get(field.ref);
  if (!answer)
    return missing(
      "question",
      input.claudeProblem ?? "No saved answer for this question yet",
    );
  const by = `claude:${shortModel(answer.model)}`;
  switch (answer.kind) {
    case "unknown":
      if (currentRoleEndDate(field, answer.why)) return "skip";
      return missing(by, `Claude: ${answer.why}`);
    case "bank": {
      const resolved = resolveBank(
        { key: answer.key },
        input.bank,
        field,
        jobCountry,
      );
      return {
        ...resolved,
        source: `${by} → bank:${answer.key} (${percent(answer.confidence)})`,
        actionClass: isProtectedKey(answer.key) ? "protected" : "confirm",
        ...(answer.confidence < MIN_CONFIDENCE
          ? { check: unsure(answer.confidence, `your saved ${answer.key}`) }
          : {}),
      };
    }
    case "answer": {
      const shown =
        typeof answer.value === "string"
          ? answer.value
          : answer.value.join(", ");
      return {
        value: answer.value,
        source: `${by} (${percent(answer.confidence)}): ${answer.why}`,
        ...(answer.confidence < MIN_CONFIDENCE
          ? { check: unsure(answer.confidence, shown) }
          : {}),
      };
    }
    case "draft":
      // Better no answer to an optional question than one with a claim nothing backs.
      if (!field.required && answer.unverified?.length) return "skip";
      return {
        value: answer.value,
        source: `${by} draft`,
        ...(answer.unverified?.length
          ? {
              check: `Not in your resume or saved answers: ${answer.unverified.slice(0, 6).join(", ")}`,
            }
          : {}),
      };
  }
}

interface Typed {
  readonly status: EntryStatus;
  readonly value: PlanEntry["value"];
  readonly optionValues: PlanEntry["optionValues"];
  readonly reason?: string;
  readonly alternatives?: readonly string[];
}

/** Fits a resolved value to the field type (option matching for selects). */
function fitToField(field: FormField, resolved: Resolved): Typed {
  const { value } = resolved;
  if (value === null)
    return {
      status: "needs-you",
      value: null,
      optionValues: null,
      reason: resolved.reason ?? "No answer",
    };
  if (field.type === "unknown")
    return {
      status: "needs-you",
      value,
      optionValues: null,
      reason: "This field type isn't supported yet",
    };

  if (field.type === "select") {
    if (resolved.option)
      return {
        status: "fill",
        value: resolved.option.label,
        optionValues: [resolved.option.value],
      };
    const text = Array.isArray(value) ? (value[0] ?? "") : (value as string);
    // Choices found by searching on the page: what to search for when yours isn't listed.
    if (field.options.length === 0)
      return {
        status: "fill",
        value: text,
        optionValues: null,
        ...(resolved.alternatives?.length
          ? { alternatives: resolved.alternatives }
          : {}),
      };
    const option = [text, ...(resolved.alternatives ?? [])]
      .map((candidate) => pickOption(field.options, candidate))
      .find((found) => found !== null);
    return option
      ? { status: "fill", value: option.label, optionValues: [option.value] }
      : {
          status: "needs-you",
          value: text,
          optionValues: null,
          reason: `Your answer "${text}" matches none of the form's choices`,
        };
  }

  if (field.type === "multiselect") {
    const wanted = Array.isArray(value) ? value : splitList(value as string);
    // Search-and-pick fields (Workday) list nothing up front: each is searched for on the page.
    if (field.options.length === 0)
      return { status: "fill", value: wanted, optionValues: null };
    const { picked, missing: unplaced } = pickOptions(field.options, wanted);
    if (picked.length === 0)
      return {
        status: "needs-you",
        value: wanted,
        optionValues: null,
        reason: "None of your answers match the form's choices",
      };
    return {
      status: "fill",
      value: picked.map((o) => o.label),
      optionValues: picked.map((o) => o.value),
      ...(unplaced.length
        ? { reason: `Not offered by the form: ${unplaced.join(", ")}` }
        : {}),
    };
  }

  return {
    status: "fill",
    value: Array.isArray(value) ? value.join(", ") : value,
    optionValues: null,
    // A school list that reads as a text box: "Other" is tried when yours isn't listed.
    ...(SCHOOL_SOURCE.test(resolved.source) && resolved.alternatives?.length
      ? { alternatives: resolved.alternatives }
      : {}),
  };
}

const SCHOOL_SOURCE = /^resume:education\.(\d+\.)?school$/;

/** A question asked for a yes or a no ("Are you …?", "Have you …?"), in its first sentence. */
const YES_NO_QUESTION =
  /^\s*(are|is|do|does|did|have|has|had|will|would|can|could|were|was|should)\b[^?]{0,200}\?/i;
/** …unless it asks for more than that ("If yes, how many days?", "If not, where?", "Can you provide your range?"). */
const ASKS_MORE =
  /\b(if (yes|so|not|no)|please (specify|provide|mention|state|list|share|enter|input|type|write)|(can|could|would|will) you (please )?(provide|give|share|list|specify|mention|state|enter|input|describe|tell)|tell (me|us)|how (many|much|long|soon)|which|what|when|where|why|explain|describe|details?)\b/i;
const YES_OR_NO = /^\s*(yes|no|y|n|true|false)\b/i;

/** A saved answer that can't go into this field as it is ("India" for "Are you a US citizen?"), so it has to be answered from it. */
export function cantTake(label: string, choices: readonly string[], key: string, saved: string): boolean {
  if (!saved.trim() || pickOption(choices.map((c) => ({ label: c, value: c })), saved)) return false;
  const yesNo = !YES_OR_NO.test(saved) && YES_NO_QUESTION.test(label) && !ASKS_MORE.test(label);
  if (!choices.length) return yesNo;
  // Amounts, dates and lists are matched to choices by their own rules.
  if (yesNo ? choices.some((c) => YES_OR_NO.test(c)) : bankKeyDef(key)?.kind === "text") return true;
  // A field whose only choices are Yes and No, however it's worded ("Expected Salary"): no saved
  // answer but a yes or a no fits it, so it's worked out from them.
  return !YES_OR_NO.test(saved) && choices.every((c) => YES_OR_NO.test(c));
}

/**
 * A yes/no question isn't filled with a saved answer that isn't a yes or a no (your city list
 * for "Are you comfortable working from Hyderabad?", your expected salary for "Are you a
 * previous employee?" when the page's labels were read one off): it goes to Claude, or you.
 */
function answersYesNo(field: FormField, resolved: Resolved): Resolved {
  const values =
    resolved.value === null
      ? []
      : Array.isArray(resolved.value)
        ? (resolved.value as readonly string[])
        : [resolved.value as string];
  const yesNoChoices =
    field.options.length === 0 ||
    field.options.some((o) => YES_OR_NO.test(o.label));
  if (
    values.length === 0 ||
    resolved.option ||
    !/\b(bank|learned)\b/.test(resolved.source) ||
    !yesNoChoices ||
    !YES_NO_QUESTION.test(field.label) ||
    ASKS_MORE.test(field.label) ||
    values.every((v) => YES_OR_NO.test(v))
  )
    return resolved;
  return {
    value: null,
    source: resolved.source,
    reason: `Your saved answer "${values.join(", ").slice(0, 60)}" doesn't answer this yes/no question`,
  };
}

/** Answers that are yours: your answer bank, remembered answers, resume, Job Ops' tailored PDF. */
const YOURS = /^(bank|learned|resume|jobops|rule:fixed)\b/;

function planField(
  field: FormField,
  input: PlanInput,
  jobCountry: string | null,
): PlanEntry {
  const { rule, actionClass } = classifyField(field);
  const base = {
    ref: field.ref,
    label: field.label,
    section: field.section,
    ...(field.group ? { group: field.group } : {}),
    ...(field.widget ? { widget: field.widget } : {}),
    type: field.type,
    required: field.required,
    actionClass,
  };
  const ruled = resolveRule(rule, field, input, jobCountry);
  const resolved = ruled === "skip" ? ruled : answersYesNo(field, ruled);
  if (resolved === "skip")
    return {
      ...base,
      status: "skip",
      value: null,
      optionValues: null,
      source: rule.kind,
      reason:
        rule.kind === "hidden" ||
        (rule.kind === "history" && rule.part === "kept")
          ? "Filled by the page"
          : "Optional",
    };

  const typed = fitToField(field, resolved);
  // An optional field we can't answer is left empty rather than asking you. Not a question for
  // a written answer Claude couldn't get to: Databricks' six went out blank.
  const waitsForClaude =
    input.claudeProblem !== undefined && rule.kind === "question" && asksForWriting(field.label);
  const status =
    typed.status === "needs-you" && !field.required && !waitsForClaude
      ? "skip"
      : typed.status;
  // Your own answers go in without a click; Claude's (and a consent) wait for you.
  const finalClass =
    status === "fill" && YOURS.test(resolved.source)
      ? "auto"
      : (resolved.actionClass ?? actionClass);
  return {
    ...base,
    actionClass: finalClass,
    status,
    value: typed.value,
    optionValues: typed.optionValues,
    source: resolved.source,
    ...(typed.reason ? { reason: typed.reason } : {}),
    ...(resolved.bankKey ? { bankKey: resolved.bankKey } : {}),
    ...(typed.alternatives ? { alternatives: typed.alternatives } : {}),
    ...(resolved.check && status === "fill" ? { check: resolved.check } : {}),
  };
}

const MINUTES = { base: 1, needsYou: 0.75, confirm: 0.15, auto: 0.05 };

export function summarise(entries: readonly PlanEntry[]): PlanSummary {
  const filled = entries.filter((e) => e.status === "fill");
  const count = (cls: ActionClass) =>
    filled.filter((e) => e.actionClass === cls).length;
  const needsYou = entries.filter((e) => e.status === "needs-you").length;
  const confirm = count("confirm");
  const auto = count("auto");
  const estMinutes =
    MINUTES.base +
    needsYou * MINUTES.needsYou +
    (confirm + count("protected")) * MINUTES.confirm +
    auto * MINUTES.auto;
  return {
    fill: filled.length,
    auto,
    confirm,
    protected: count("protected"),
    needsYou,
    skipped: entries.filter((e) => e.status === "skip").length,
    estMinutes: Math.round(estMinutes * 10) / 10,
  };
}

/**
 * Greenhouse's phone input has its own Country dropdown that the API doesn't list. It must be
 * set before the number (M0), so it is planned right before the phone, from your bank.
 */
const PHONE_COUNTRY: FormField = {
  ref: "country",
  label: "Phone country",
  type: "select",
  required: false,
  options: [],
  section: "main",
};

const withPhoneCountry = (fields: readonly FormField[]): FormField[] =>
  fields.flatMap((field) =>
    field.ref === "phone" && !fields.some((f) => f.ref === "country")
      ? [PHONE_COUNTRY, field]
      : [field],
  );

export function buildPlan(input: PlanInput): FillPlan {
  const jobCountry =
    countryOf(input.schema.location) ?? countryOf(input.jobLocation ?? "");
  const fields = input.schema.phoneCountry
    ? withPhoneCountry(input.schema.fields)
    : input.schema.fields;
  const entries = fields.map((field) => planField(field, input, jobCountry));
  return {
    schemaHash: input.schema.hash,
    jobCountry,
    entries,
    summary: summarise(entries),
  };
}
