/**
 * Submit was clicked but no thank-you page showed: the employer's own email settles it. Job Ops
 * only matches emails to jobs marked Applied, so a "thanks for applying" for one of these waits
 * unmatched in its inbox. One from the same company, after the click, marks the job Applied.
 */
import { companyOf, type Tried } from "./pick.ts";

export interface InboxMessage {
  readonly id: string;
  readonly fromDomain: string | null;
  readonly senderName: string | null;
  readonly subject: string;
  readonly snippet: string;
  readonly receivedAt: number;
  readonly messageType: string;
  /** The job Job Ops matched it to, if any. */
  readonly matchedJobId?: string | null;
}

export interface Confirmation {
  readonly jobId: string;
  readonly messageId: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Emails later than this after the click are about something else. */
const WITHIN_MS = 3 * DAY_MS;
/** Submit was clicked and nothing said it was taken; a captcha in the way means it wasn't sent. */
const MAYBE_SENT = /^(No confirmation after Submit|The site refused the page)/;
const NOT_SENT = /captcha/i;
/** The try is logged when the run ends, minutes after Submit: an email can come before that. */
const BEFORE_LOG_MS = 60 * 60 * 1000;
const THANKS =
  /thank(s| you) for (applying|your application|your interest)|application (was |has been )?(received|submitted)|(we('ve| have)|we) received your application|received your application|application confirmation|(vielen )?dank für (ihre|deine) bewerbung|(ihre|deine) bewerbung .{0,60}erhalten/i;

/** The company's own words, as a sender or subject would carry them ("acme labs" → acme, labs). */
const wordsOf = (employer: string): string[] => companyOf(employer).split(" ").filter((w) => w.length >= 4);

const fromCompany = (m: InboxMessage, words: readonly string[]): boolean => {
  const from = `${m.fromDomain ?? ""} ${m.senderName ?? ""} ${m.subject}`.toLowerCase();
  return words.length > 0 && words.every((w) => from.includes(w));
};

/** Each unconfirmed try with its employer's "thanks for applying" since; each email used once. */
export function confirmations(tried: readonly Tried[], inbox: readonly InboxMessage[], now: Date): Confirmation[] {
  const used = new Set<string>();
  const found: Confirmation[] = [];
  // Newest first: an email belongs to the latest try before it, not to an older one at the same company.
  for (const t of [...tried].sort((x, y) => y.at.localeCompare(x.at))) {
    const at = Date.parse(t.at);
    if (t.outcome !== "unconfirmed" || !MAYBE_SENT.test(t.reason) || NOT_SENT.test(t.reason) || now.getTime() - at > WITHIN_MS) continue;
    const words = wordsOf(t.employer);
    const email = inbox.find(
      (m) =>
        !used.has(m.id) &&
        m.receivedAt >= at - BEFORE_LOG_MS &&
        m.receivedAt - at <= WITHIN_MS &&
        (m.messageType === "rejection" || THANKS.test(`${m.subject} ${m.snippet}`)) &&
        fromCompany(m, words),
    );
    if (!email) continue;
    used.add(email.id);
    found.push({ jobId: t.jobId, messageId: email.id });
  }
  return found;
}
