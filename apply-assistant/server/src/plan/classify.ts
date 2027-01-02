import { bankKeyDef, isProtectedKey } from "../bank/catalogue.js";
import type { FormField } from "./gh-schema.js";

/**
 * Decides where each form field's answer comes from: plain rules on Greenhouse's stable field
 * names and on the question text. Anything not recognised is a "question" for the question
 * map / model step, or for you.
 */

export type ProfileFact =
  | "email"
  | "phone"
  | "linkedin"
  | "github"
  | "website"
  | "recent_employer"
  | "recent_title";

export type FieldRule =
  | { kind: "bank"; key: string; fallbackKey?: string }
  /** One "Name" field (Ashby): first and last name from the bank. */
  | { kind: "full-name" }
  | { kind: "profile"; fact: ProfileFact }
  | { kind: "work-auth"; ask: "authorized" | "sponsorship" }
  | { kind: "resume-file" }
  | { kind: "cover-letter" }
  /** An upload that isn't for the resume ("Supporting documents"): yours to pick. */
  | { kind: "attachment" }
  | { kind: "education"; part: "school" | "degree" | "discipline" }
  /** `key`: agreed to only when that saved answer is Yes. */
  | { kind: "consent"; key?: string }
  | { kind: "eeo"; key: string }
  /** A Yes/No "Are you located in <place>?": answered from your saved location. */
  | { kind: "located-in"; place: string }
  /** "Are you a citizen or permanent resident of …?": from your saved citizenship, which Claude never sees. */
  | { kind: "citizen-of" }
  /** A declaration signed by typing your name, the date, or both. */
  | { kind: "signature"; name: boolean; date: boolean; initials?: boolean }
  /** Sanctions and export control: from your saved country and citizenship. */
  | { kind: "sanctions" }
  /** Always the same answer (Workday's "Phone Device Type": Mobile). */
  | { kind: "fixed"; value: string }
  /** One part of the n-th job / degree on your resume (Workday's work history and education). */
  | {
      kind: "history";
      section: "experience" | "education";
      index: number;
      part: string;
    }
  /** Your resume's skills (Workday's "Type to Add Skills"). */
  | { kind: "skills" }
  | { kind: "hidden" }
  /** Yours alone (opt-ins, ID numbers): your remembered answer, else left for you; never Claude. */
  | { kind: "yours"; reason: string }
  | { kind: "question" };

export type ActionClass = "auto" | "confirm" | "protected";

export interface Classification {
  readonly rule: FieldRule;
  readonly actionClass: ActionClass;
}

const bank = (key: string): FieldRule => ({ kind: "bank", key });
const profile = (fact: ProfileFact): FieldRule => ({ kind: "profile", fact });

const BY_REF: Record<string, FieldRule> = {
  first_name: bank("identity.first_name"),
  full_name: { kind: "full-name" },
  last_name: bank("identity.last_name"),
  preferred_name: {
    kind: "bank",
    key: "identity.preferred_name",
    fallbackKey: "identity.first_name",
  },
  email: profile("email"),
  country: bank("location.current_country"),
  phone: profile("phone"),
  resume: { kind: "resume-file" },
  cover_letter: { kind: "cover-letter" },
  attachment: { kind: "attachment" },
  gender: { kind: "eeo", key: "eeo.gender" },
  race: { kind: "eeo", key: "eeo.race" },
  hispanic_ethnicity: { kind: "eeo", key: "eeo.race" },
  veteran_status: { kind: "eeo", key: "eeo.veteran" },
  disability_status: { kind: "eeo", key: "eeo.disability" },
  "school--0": { kind: "education", part: "school" },
  "degree--0": { kind: "education", part: "degree" },
  "discipline--0": { kind: "education", part: "discipline" },
  location: bank("location.current_city"),
  // Shared names other systems' parsers give their standard fields (Ashby, Lever).
  linkedin: profile("linkedin"),
  github: profile("github"),
  website: profile("website"),
  current_company: profile("recent_employer"),
  last_hike: bank("comp.last_hike"),
  // Claude's page map, where a label says nothing (Zoho's fields named "rec-form_2111…").
  street_address: bank("location.address_line1"),
  state: bank("location.state"),
  postal_code: bank("location.postal_code"),
  current_salary: bank("comp.current"),
  expected_salary: bank("comp.expected"),
  // Workday ("Have you worked for <company>...?", "Phone Device Type").
  worked_here: bank("history.worked_at_company"),
  phone_type: { kind: "fixed", value: "Mobile" },
  skills: { kind: "skills" },
  // Extra links (Lever): never filled with your website again; required ones go to Claude/you.
  other_link: { kind: "question" },
  twitter: { kind: "question" },
};

const CONSENT_VERB =
  /\b(agree|consent|acknowledge|certify|confirm|understand|accept)\b/;
const CONSENT_OBJECT =
  /(privacy|personal data|data protection|processing|notice|policy|terms|true|accurate|correct|complete|use of your data|(artificial intelligence|machine learning).{0,200}(analy[sz]|screen|process|your (application|data|resume)))/;
/**
 * Opt-ins worded like consent (talent pools, marketing, texts, checks): never ticked for you. Nor
 * that no AI helped with the application: it did.
 */
const NOT_CONSENT =
  /futur|talent (pool|community|network)|marketing|newsletter|\bsms\b|text messages?|promotion|background check|criminal|(?<!\bwe (do |did |will )?)\b(not|without|no|never|didn't|haven't)\b.{0,40}\b(use[ds]?|using|utili[sz](e|ed|ing)|help|aid|assistance|generated|written|rely|relied)\b.{0,40}\b(ai|artificial intelligence|chatgpt)\b|\b(no|without) (any )?(ai|artificial intelligence|chatgpt)\b/;
/** Agreeing to a check, never saying what one would find. */
const BACKGROUND_CHECK =
  /\b(agree|consent|acknowledge|understand|willing|comfortable|authori[sz]e)\b.{0,160}\bbackground (check|verification|screening)/;
const CHECK_FINDINGS = /reveal|disclos|anything|adverse|fail|criminal|convict/;
/** A check told about first, only an acknowledgement asked last: "… will run background checks. Please acknowledge." */
const CHECK_TOLD = /\bbackground (checks?|verifications?|screening)\b/;
const ACK_LAST =
  /(^|[.!:]\s+)(please |kindly )?(acknowledge|confirm (that )?you (understand|acknowledge|agree)|(do )?you (acknowledge|understand|agree)|i (acknowledge|understand|agree))( (this|that|the above))?\s*[.!?]?$/;
/** …and nothing asked about what it would find. */
const CHECK_ASKED =
  /\?.|criminal|convict|offen[cs]e|arrest|reveal|anything|whether|futur|marketing|\b(do|have|has|did) you (have|had|ever|been)\b|\bis there\b/;
/** Asks for a written answer, whatever words are in it ("data lineage and t-race-ability"). */
const WRITING =
  /^(please )?(describe|explain|discuss|suppose|imagine|walk (us|me)|tell (us|me) (about|how|why|more)|share (an?|your) (example|experience|time|story)|give (us )?an example|why\b|outline)|\b(describe|explain) (a|an|the|how|your|in)\b|\bhow (did|do|would|have|has) you(r)?\b(?! (hear|find|learn|come across|know))|\bwhat (are|is|was|were|did|would|do|components|services) (you|your)\b.{0,40}\b(approach|preferred(?! (first |full )?name| pronouns?| location| city)|techniques?|process|proudest|biggest|greatest|consider)\b/;
export const asksForWriting = (label: string): boolean =>
  label.trim().length > 25 && WRITING.test(label.toLowerCase().replace(/’/g, "'").trim());
/** "If you answered Yes, …": about another answer, so no saved fact is its answer. */
const FOLLOW_UP = /^if (you )?(have )?(selected|answered|chose|chosen|ticked|responded|said|yes|so)\b/;
/** "If yes, will you require us to file a petition for a visa?": a whole question of its own. */
const FOLLOW_UP_VISA = /^if (yes|so)[,: ]+(do|are|will|would)\b.*(sponsor|petition.{0,60}visa)/;
const YES_NO_ASK = /^(are|do|did|does|would|will|have|has|can|could|is|were|was)\b|\b(are|do|did|would|will|have|can) you\b/;
const SIGN_NAME =
  /\btype your (full |legal |full legal )?name\b|\b(electronic|digital|typed|applicant'?s?|candidate'?s?|your) signature\b|^(e-?)?signature\s*\*?$/;
const SIGN_DATE = /\btoday's date\b|\bdate signed\b|\b(signature|signing) date\b|\bdate of signature\b/;
/** "Applicant Initial:", "Your initials": a declaration signed with your initials (not a middle initial). */
const SIGN_INITIALS = /^((applicant|candidate|employee)'?s? |your |please (type|enter|provide|add) your )?initials?\s*[:*]*\s*$/;
const SANCTIONS = /\bsanction(s|ed)\b|export control|embargoed countr|\bcuba\b.*\b(iran|syria|north korea)\b|\biran\b.*\b(cuba|syria|north korea)\b/;
/** Willing to work from an office; not an interview there, where you live, or work rights. */
const OFFICE = /\b(office|on-?site|hybrid)\b/;
const WILLING = /\b(willing|able|available|open|comfortable|ok|okay)\b/;
const NOT_OFFICE =
  /interview|\b(based|live|living|located|reside)\b|legally|authori[sz]|sponsor|visa|\bonly\b|remote/;
/** Government and tax ID numbers: typed by you, never drafted by Claude. */
const IDENTITY_NUMBER =
  /\bssn\b|social security|aadhaa?r|\bpan (card|number|no)\b|^pan\b|passport (no|num)|national id|tax id/;

/** Ordered label rules: the first match wins. */
const LABEL_RULES: readonly [RegExp, FieldRule][] = [
  [
    /^(what is )?(your )?(full )?legal (full )?(first and last )?name\s*[?*]*$/,
    { kind: "full-name" },
  ],
  [/^preferred (last|family) name|^preferred surname/, bank("identity.last_name")],
  // "Are you at least 18 years of age?", "Are you over the age of 18?": you are.
  [
    /\b(at least|over|above|older than)( the age of)? 18\b|\b18 (years )?(of age )?or (older|above)|\bage of 18\b/,
    { kind: "fixed", value: "Yes" },
  ],
  // "Will you require Emerson to help you obtain an employment visa?"; not "the right to work without needing help …".
  [
    /^(?!.*\bwithout\b).*\b(require|need)\b.{0,60}\b(help|assist)\b.{0,30}\b(obtain|get|secure)\b.{0,30}\b(visa|work permit)\b/,
    { kind: "work-auth", ask: "sponsorship" },
  ],
  [/sponsor|\bpetition\b.{0,60}\bvisa\b/, { kind: "work-auth", ask: "sponsorship" }],
  // Before "current employer": "...employment agreements and/or post-employment restrictions with
  // your current employer...".
  [
    /restrictive covenant|non-?compete|non-?solicit|post-employment restriction|employment agreements?/,
    bank("history.restrictive_covenants"),
  ],
  [
    /^(street( address)?|address( line)? ?1|address|mailing address)\s*\*?$/,
    bank("location.address_line1"),
  ],
  [
    /postal code|\bzip( code)?\b|\bpin ?code\b|postcode/,
    bank("location.postal_code"),
  ],
  [
    /(authori[sz]ed to work|work authori[sz]ation|legally (authori[sz]ed|eligible|allowed|permitted)|right to work|eligible to work|work permit)/,
    { kind: "work-auth", ask: "authorized" },
  ],
  [/(date of birth|\bdob\b|birth ?date)/, bank("identity.date_of_birth")],
  [
    /(preferred (first )?name|name (you'?d|you would) (prefer|like)|prefer(red)? to be called|what should we call you)/,
    {
      kind: "bank",
      key: "identity.preferred_name",
      fallbackKey: "identity.first_name",
    },
  ],
  [/linked\s?in/, profile("linkedin")],
  [/\bgithub\b(?!,? (copilot|actions))/, profile("github")],
  // Only labels asking for the link itself: "Do you have publications (blog posts…)?" isn't.
  [
    /^(personal )?(website|portfolio|blog)\b|(website|portfolio|blog) (url|link)|link to (your )?(personal )?(website|portfolio|blog)|personal (site|website)/,
    profile("website"),
  ],
  [
    // Not "available to work in shifts".
    /(cities|locations).{0,40}(available|willing|open|work)|available to work in(?! (shifts?|nights?|weekends?))/,
    bank("work.preferred_cities"),
  ],
  [/citizenship|nationality/, bank("identity.citizenship")],
  [/country/, bank("location.current_country")],
  [/^(state|province|region)\b|state of residence/, bank("location.state")],
  [
    /(\bcity\b|where .{0,20}(based|located|live|reside)|current location|^location\b)/,
    bank("location.current_city"),
  ],
  // Not "with or without reasonable accommodation", nor an immigration "adjustment of status".
  [
    /^(?!.*(with or without|adjustment of status)).*\b(require|need|request)\b.{0,80}\b(adjustments?|accommodations?)\b/,
    bank("work.adjustments"),
  ],
  // Before "current employer": "How much notice do you need to give your current employer?"
  [/notice period|how much notice/, bank("work.notice_period")],
  [
    /(current|present).{0,20}\b(salary|ctc|compensation|pay)\b/,
    bank("comp.current"),
  ],
  [/\b(salary|ctc|compensation|pay)\b/, bank("comp.expected")],
  [/relocat/, bank("work.relocation")],
  [
    /(start date|when can you (start|join)|earliest.{0,20}(start|join)|available to (start|join))/,
    bank("work.earliest_start_date"),
  ],
  // Before "worked here": "Is an immediate family member ... ever been employed by <company>?"
  [
    /\b(relatives?|family members?|spouse)\b.{0,200}\b(work(s|ing|ed)?|employed) (with|for|at|by)\b/,
    bank("history.relatives_at_company"),
  ],
  [
    /\bknow (anyone|anybody|someone)\b.{0,60}\b(works?|working|employed)\b|\b(relatives?|family members?|personal relationships?)\b.{0,60}\bat\b/,
    bank("history.relatives_at_company"),
  ],
  // Not "if I receive an offer" or "upon signing an offer letter".
  [
    /\b(hold|holding|have|considering)\b.{0,20}\b(other|any|competing|outstanding|active|pending|existing)( other)?( job| employment)? offers?\b(?! letter)/,
    bank("work.other_offers"),
  ],
  [
    /politically exposed|(political|public) (office|party)|(government|public) official/,
    bank("history.public_office"),
  ],
  [
    /^(have you|do you|are you)\b.{0,60}\b(convicted|criminal (record|conviction|history|charges?|offen[cs]es?)|felony|pending charges)/,
    bank("history.criminal_record"),
  ],
  [
    // Only interviews: that AI didn't help with the application is never promised.
    /^(?!.*\b(applications?|resume|cv|cover letter|written|this form|these (answers|questions))\b).*\b(agree|confirm|commit|acknowledge|certify|understand|promise|pledge)\b.{0,80}\b(not|never|without|refrain|won't|no)\b.{0,60}\b(ai|artificial intelligence|chatgpt)\b.{0,80}\binterview/,
    bank("history.no_ai_in_interviews"),
  ],
  // shortcut: any "been employed by <company>" counts as worked-here (Lowe's asks about Deloitte,
  // its auditor); a company that's on your resume would need its own rule.
  [
    /(ever|previously|currently|formerly|before).{0,40}(employed|work(ed|ing)?) (by|at|for)\b|\bbeen employed by (?!(a|an|any|the) )/,
    bank("history.worked_at_company"),
  ],
  [
    /(most recent|current|latest) (employer|company)/,
    profile("recent_employer"),
  ],
  [
    /(most recent|current|latest) (job )?(title|role|position)/,
    profile("recent_title"),
  ],
  [
    /(how did you (hear|find|learn)|hear about|referral source|source of application)/,
    bank("misc.heard_about"),
  ],
  [
    /^(how many |what (are|is) your )?(total )?years of (professional |relevant |work |industry )?experience( do you have)?\??$/,
    bank("profile.years_experience"),
  ],
  [
    /languages?.{0,40}(speak|fluent)|which languages/,
    bank("profile.languages"),
  ],
  [/\b(gender|sex)\b/, { kind: "eeo", key: "eeo.gender" }],
  [/\b(race|racial|ethnic(ity)?)\b/, { kind: "eeo", key: "eeo.race" }],
  [/veteran/, { kind: "eeo", key: "eeo.veteran" }],
  [/\bdisab/, { kind: "eeo", key: "eeo.disability" }],
  [/pronoun/, { kind: "eeo", key: "eeo.pronouns" }],
  [/(sexual orientation|lgbt|transgender)/, { kind: "eeo", key: "eeo.other" }],
];

/** A choice of Yes / No (optionally "Yes, …"), and nothing else. */
const isYesNo = (field: FormField): boolean =>
  (field.type === "select" || field.type === "multiselect") &&
  field.options.length >= 2 &&
  field.options.length <= 3 &&
  field.options.every((o) => /^(yes|no)\b/i.test(o.label.trim()));

/** "Are you a citizen, permanent resident … of <country>?", in any country; not "other than", "non-US". */
const CITIZEN_OF =
  /^(\d+[.)] ?)?are you (currently |either |any of the following:? ?|one of the following:? ?)*(an? |the )?(?!.*\b(non|not(?! limited)|other than|except|outside|unless)\b)[^?]{0,60}\b(citizens?|nationals? of|permanent residents?|green card holders?)\b/;

const LOCATED_IN =
  /^(are|do) you (currently )?(located|based|living|live|residing|reside) (in|within) (the )?(.+?)\s*\??$/;

/** Rules that can answer a Yes/No question; the rest give a value (a city, a company name). */
function answersYesNo(rule: FieldRule): boolean {
  switch (rule.kind) {
    case "work-auth":
    case "consent":
    case "eeo":
      return true;
    case "bank":
      return bankKeyDef(rule.key)?.kind === "yesno";
    case "fixed":
      return /^(yes|no)$/i.test(rule.value);
    default:
      return false;
  }
}

/** Greenhouse's education dates, when its form shows them ("start-year--0"). */
const STUDY_DATE_REF = /^#?(start|end)-(year|month)--(\d+)$/;
const HISTORY_NAME = /^history\.(experience|education)\.(\d+)\.(\w+)$/;
/** "Address Line 2", "Address 3": its own line, never a copy of line 1. */
const LATER_ADDRESS_LINE = /^(street )?address( line)? ?([2-9])\s*\*?$/;

function ruleFor(field: FormField): FieldRule {
  if (field.type === "hidden") return { kind: "hidden" };
  const laterLine = LATER_ADDRESS_LINE.exec(
    field.label.toLowerCase().trim(),
  )?.[3];
  if (laterLine) return bank(`location.address_line${laterLine}`);
  const history = HISTORY_NAME.exec(field.canonical ?? "");
  if (history)
    return {
      kind: "history",
      section: history[1] as "experience" | "education",
      index: Number(history[2]),
      part: history[3] ?? "",
    };
  const studied = STUDY_DATE_REF.exec(field.ref);
  if (studied)
    return {
      kind: "history",
      section: "education",
      index: Number(studied[3]),
      part: `${studied[1]}${studied[2] === "year" ? "Year" : "Month"}`,
    };
  const byRef = BY_REF[field.canonical ?? field.ref];
  if (byRef) return byRef;

  const label = field.label.toLowerCase().replace(/’/g, "'").trim();
  const isChoice = field.type === "select" || field.type === "multiselect";
  // A list of the resumes the site has, beside its upload: the upload fills it. Its label went on to
  // "… remove your date of birth", so your birth date was typed in (Microsoft).
  if (field.type !== "file" && /^(upload|attach) (a |your |my )?(new )?(resume|cv|curriculum vitae)\b/.test(label)) return { kind: "hidden" };
  if (IDENTITY_NUMBER.test(label))
    return { kind: "yours", reason: "An ID number: type it yourself" };
  if (
    isChoice &&
    BACKGROUND_CHECK.test(label) &&
    !CHECK_FINDINGS.test(label) &&
    !/futur|marketing/.test(label)
  )
    return { kind: "consent", key: "work.background_check" };
  // The same agreement asked after the check is described, still answered only from what you saved.
  if (isChoice && CHECK_TOLD.test(label) && ACK_LAST.test(label) && !CHECK_ASKED.test(label))
    return { kind: "consent", key: "work.background_check" };
  if (field.type === "text" || field.type === "textarea") {
    const date = SIGN_DATE.test(label);
    const name = SIGN_NAME.test(label) && !/^(signature|signing) date/.test(label);
    if (name || date)
      return { kind: "signature", name, date: date || /\band (the )?date\b/.test(label) };
    // Claude never sees your name, so initials come from it here or not at all.
    if (SIGN_INITIALS.test(label)) return { kind: "signature", name: true, date: false, initials: true };
  }
  const isText = field.type === "text" || field.type === "textarea";
  if (FOLLOW_UP_VISA.test(label)) return { kind: "work-auth", ask: "sponsorship" };
  if (FOLLOW_UP.test(label)) {
    // After a sanctions question nothing applied to: the choice that says just that.
    const none = field.options.find((o) => /^(not applicable|n\/a)\b/i.test(o.label.trim()));
    return none && /none of the above/.test(label) && field.options.some((o) => /asylum|refugee/i.test(o.label))
      ? { kind: "fixed", value: none.label }
      : { kind: "question" };
  }
  if (isText && asksForWriting(label)) return { kind: "question" };
  if (SANCTIONS.test(label)) return { kind: "sanctions" };
  // "Processing of Personal Data", with "Acknowledge/Confirm" as its only choice.
  const agrees =
    CONSENT_VERB.test(label) ||
    (field.options.length === 1 &&
      CONSENT_VERB.test(field.options[0]?.label.toLowerCase() ?? ""));
  if (isChoice && agrees && CONSENT_OBJECT.test(label))
    return NOT_CONSENT.test(label)
      ? { kind: "yours", reason: "An opt-in, not just consent: your call" }
      : { kind: "consent" };
  if ((isYesNo(field) || (isChoice && !field.options.length)) && CITIZEN_OF.test(label)) return { kind: "citizen-of" };
  if (isYesNo(field)) {
    const place = LOCATED_IN.exec(label)?.[6];
    if (place) return { kind: "located-in", place };
    // Only a Yes/No on willingness: not "Which shifts?", "Have you worked shifts?", "restrictions on shifts".
    if (/\b(willing|able|available|open|comfortable|ok|okay)\b.{0,30}\bshifts?\b/.test(label))
      return bank("work.shifts");
    if (OFFICE.test(label) && WILLING.test(label) && !NOT_OFFICE.test(label))
      return bank("work.onsite");
    const rule = LABEL_RULES.find(([pattern]) => pattern.test(label))?.[1];
    return rule && answersYesNo(rule) ? rule : { kind: "question" };
  }
  const rule = LABEL_RULES.find(([pattern]) => pattern.test(label))?.[1];
  // A saved Yes or No is no answer to "What is the address you'd work from? If you'd relocate, …".
  if (
    rule?.kind === "bank" &&
    isText &&
    label.length > 40 &&
    bankKeyDef(rule.key)?.kind === "yesno" &&
    !YES_NO_ASK.test(label)
  )
    return { kind: "question" };
  return rule ?? { kind: "question" };
}

function actionClassFor(rule: FieldRule): ActionClass {
  switch (rule.kind) {
    case "work-auth":
      return "protected";
    case "bank":
      return isProtectedKey(rule.key) ? "protected" : "auto";
    case "consent":
    case "eeo":
    case "question":
    case "located-in":
    case "citizen-of":
    case "sanctions":
    case "signature":
    case "cover-letter":
    case "attachment":
      return "confirm";
    case "education":
      return rule.part === "school" ? "confirm" : "auto";
    default:
      return "auto";
  }
}

export function classifyField(field: FormField): Classification {
  const rule = ruleFor(field);
  return { rule, actionClass: actionClassFor(rule) };
}
