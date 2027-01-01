/**
 * The answer-bank keys the planner knows how to use. Values live in the `answer_bank` table;
 * this list gives each key a label, a group for the editor page, its format (kind + example),
 * and whether it is protected. Protected keys are only ever filled from your saved value:
 * no model, no default, no guess.
 */

/**
 * text   free text
 * yesno  "Yes" / "No"
 * list   comma-separated values
 * date   YYYY-MM-DD
 * days   whole number of days
 * number whole number
 * money  "<CUR> <amount>", yearly, e.g. "INR 3000000"
 */
export type BankKind =
  | "text"
  | "yesno"
  | "list"
  | "date"
  | "days"
  | "number"
  | "money";

export interface BankKeyDef {
  readonly key: string;
  readonly label: string;
  readonly group: string;
  readonly kind: BankKind;
  readonly protected: boolean;
  readonly example: string;
  readonly hint?: string;
  /** Several lines (one per employer): edited in a text area. */
  readonly multiline?: boolean;
}

const def = (
  key: string,
  label: string,
  group: string,
  kind: BankKind,
  example: string,
  options: { protected?: boolean; hint?: string; multiline?: boolean } = {},
): BankKeyDef => ({
  key,
  label,
  group,
  kind,
  example,
  protected: options.protected ?? false,
  ...(options.hint ? { hint: options.hint } : {}),
  ...(options.multiline ? { multiline: true } : {}),
});

export const BANK_KEYS: readonly BankKeyDef[] = [
  def("identity.first_name", "First name", "Identity", "text", "Priya"),
  def("identity.last_name", "Last name", "Identity", "text", "S", {
    hint: "An initial is fine; forms only need something here.",
  }),
  def(
    "identity.preferred_name",
    "Preferred first name",
    "Identity",
    "text",
    "Priya",
    {
      hint: "Left empty, your first name is used.",
    },
  ),
  def("identity.legal_name", "Full legal name", "Identity", "text", "Priya", {
    hint: "As on your ID, for forms that ask for your legal name. Left empty, your first and last name.",
  }),
  def(
    "identity.date_of_birth",
    "Date of birth",
    "Identity",
    "date",
    "1995-04-23",
    {
      protected: true,
      hint: "Only used when a form requires it.",
    },
  ),
  def("identity.citizenship", "Citizenship", "Identity", "text", "India", {
    protected: true,
    hint: "Full country name. For citizenship and nationality questions.",
  }),
  def("location.current_city", "Current city", "Location", "text", "Chennai", {
    hint: "For 'where are you based' questions; never put on your resume.",
  }),
  def("location.state", "State / region", "Location", "text", "Tamil Nadu"),
  def(
    "location.address_line1",
    "Street address (line 1)",
    "Location",
    "text",
    "12 Main Road, Adyar",
    { hint: "For forms that ask for your address; never put on your resume." },
  ),
  def("location.postal_code", "Postal / PIN code", "Location", "text", "600020"),
  def(
    "location.current_country",
    "Current country",
    "Location",
    "text",
    "India",
    {
      hint: "Full country name.",
    },
  ),
  def(
    "work.authorized_countries",
    "Countries you can work in without sponsorship",
    "Work authorisation",
    "list",
    "India",
    {
      protected: true,
      hint: "Comma-separated full names. Authorisation and sponsorship questions are answered from this and the job's country.",
    },
  ),
  def(
    "work.notice_period",
    "Notice period (days)",
    "Work authorisation",
    "days",
    "30",
    {
      protected: true,
      hint: "Whole days. 0 = can join immediately. Matched to choices like '1 month' when a form offers them.",
    },
  ),
  def(
    "work.relocation",
    "Willing to relocate",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "work.shifts",
    "Willing to work shifts or other time zones' hours (US: PST/ET)",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "work.onsite",
    "Comfortable working from the office (any days, hybrid or full-time)",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "work.adjustments",
    "Need adjustments or accommodations for interviews or work",
    "Work authorisation",
    "yesno",
    "No",
  ),
  def(
    "work.travel",
    "Comfortable travelling for work or company events",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "work.background_check",
    "Agree to a pre-employment background check",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "work.earliest_start_date",
    "Earliest start date",
    "Work authorisation",
    "date",
    "2026-12-01",
  ),
  def(
    "work.preferred_cities",
    "Cities you can work in",
    "Work authorisation",
    "list",
    "Chennai, Bengaluru, Remote",
    { hint: "For 'which cities are you available to work in'. Your first choice first." },
  ),
  def(
    "comp.current",
    "Current compensation (yearly)",
    "Compensation",
    "money",
    "INR 3000000",
    {
      protected: true,
      hint: "Currency code + yearly amount. '30 LPA' or '₹30,00,000' also work. Shown in LPA when a form asks for LPA.",
    },
  ),
  def(
    "comp.expected",
    "Expected compensation (yearly)",
    "Compensation",
    "money",
    "INR 4000000",
    {
      protected: true,
      hint: "Only used for jobs paid in this currency; for other countries the form asks you.",
    },
  ),
  def(
    "comp.last_hike",
    "Date of your last salary hike",
    "Compensation",
    "date",
    "2025-04-01",
    { hint: "For 'Last hike' / 'last increment' (Keka and others)." },
  ),
  def(
    "history.worked_at_company",
    "Have you worked at the company you're applying to?",
    "History",
    "yesno",
    "No",
    { hint: "Usually No; you can change it on a single application." },
  ),
  def(
    "history.relatives_at_company",
    "A relative or spouse working at the company you're applying to?",
    "History",
    "yesno",
    "No",
  ),
  def(
    "work.other_offers",
    "Other job offers right now?",
    "Work authorisation",
    "yesno",
    "Yes",
  ),
  def(
    "history.public_office",
    "Ever a government official or politically exposed?",
    "History",
    "yesno",
    "No",
    { hint: "For compliance questions about political or public office." },
  ),
  def(
    "history.criminal_record",
    "Ever convicted of a crime, or charges pending?",
    "History",
    "yesno",
    "No",
    { hint: "For background questions. Left empty, such a question waits for you." },
  ),
  def(
    "history.nothing_to_declare",
    "Nothing to declare in your background?",
    "History",
    "yesno",
    "Yes",
    { hint: "Conflicts of interest, disputes, dismissals, investigations and the like: Yes answers such questions with the answer that says there's nothing. Left empty, they wait for you." },
  ),
  def(
    "history.no_ai_in_interviews",
    "Do you agree not to use AI in interviews?",
    "History",
    "yesno",
    "Yes",
    { hint: "A promise about what you'll do later, so only you can make it. Never used for forms that ask whether AI helped with the application." },
  ),
  def(
    "education.counts_as_engineering",
    "Does your education count as an engineering degree?",
    "History",
    "yesno",
    "Yes",
    { hint: "For forms that ask for an engineering degree in general, not for a B.E. or B.Tech by name." },
  ),
  def(
    "education.dates",
    "When you studied at each school",
    "History",
    "text",
    "Example State University | 2015-04-01 | 2019-04-01",
    {
      hint: "One school per line: School | Start | End, as your resume names the school. Forms that ask for education dates get these.",
      multiline: true,
    },
  ),
  def(
    "history.employer_addresses",
    "Your employers' office addresses",
    "History",
    "text",
    "Athenahealth | Global Infocity Park, 40 MGR Road, Perungudi | Chennai | Tamil Nadu | 600096 | India",
    {
      hint: "One employer per line: Company | Street | City | State | PIN | Country. Forms that ask where each job was get these, never your own address.",
      multiline: true,
    },
  ),
  def(
    "history.restrictive_covenants",
    "Bound by a non-compete or other restrictive covenant?",
    "History",
    "yesno",
    "No",
  ),
  def(
    "profile.years_experience",
    "Years of professional experience",
    "Profile",
    "number",
    "6",
  ),
  def(
    "profile.skill_years",
    "Years with particular skills, and managing people",
    "Profile",
    "text",
    "Python 1, Java 1, managing people 3",
    { hint: "For 'how many years of … do you have'." },
  ),
  def(
    "profile.work_notes",
    "Notes on what you did in each job",
    "Profile",
    "text",
    "# Company (role, dates) …",
    { hint: "Claude uses them, with your resume, to write answers to open questions." },
  ),
  def(
    "profile.languages",
    "Languages you speak fluently",
    "Profile",
    "list",
    "English, Tamil",
  ),
  def(
    "profile.github",
    "GitHub or code samples (when your resume has no GitHub link)",
    "Profile",
    "text",
    "My repositories are private",
  ),
  def(
    "misc.heard_about",
    "How did you hear about us",
    "Other",
    "text",
    "LinkedIn",
  ),
  def("eeo.gender", "Gender (EEO)", "Voluntary disclosures", "text", "Male", {
    hint: "Left empty, the form's 'decline to answer' choice is proposed for your click.",
  }),
  def(
    "eeo.race",
    "Race / ethnicity (EEO)",
    "Voluntary disclosures",
    "text",
    "Asian",
  ),
  def(
    "eeo.veteran",
    "Veteran status (EEO)",
    "Voluntary disclosures",
    "text",
    "I am not a protected veteran",
  ),
  def(
    "eeo.disability",
    "Disability status (EEO)",
    "Voluntary disclosures",
    "text",
    "No, I don't have a disability",
  ),
  def("eeo.pronouns", "Pronouns", "Voluntary disclosures", "text", "he/him"),
];

const BY_KEY = new Map(BANK_KEYS.map((k) => [k.key, k]));

export const bankKeyDef = (key: string): BankKeyDef | undefined =>
  BY_KEY.get(key);

export const isProtectedKey = (key: string): boolean =>
  BY_KEY.get(key)?.protected === true;

/** List entries are stored as one comma- or newline-separated string. */
export const splitList = (value: string): string[] =>
  value
    .split(/[,\n;]/)
    .map((v) => v.trim())
    .filter(Boolean);
