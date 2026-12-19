import type { Problem } from "./heal-report.js";

/**
 * Emails that ask to finish an application ("Complete your application", "A Task Awaits You") that
 * nothing finished: no thank-you from that site came after, and auto-apply didn't do it. One
 * problem per site, for self-heal to make auto-apply finish them by itself. Read from Job Ops'
 * inbox (self-heal/finish-mails.ts).
 */

export interface MailRow {
  readonly id: string;
  readonly domain: string | null;
  readonly sender: string | null;
  readonly subject: string;
  readonly snippet: string | null;
  readonly at: number;
  readonly jobId?: string | null;
}

export interface FinishMail {
  /** Job Ops' id of the email: auto-apply's look run opens its link (self-heal/finish-link.ts). */
  readonly id: string;
  readonly subject: string;
  readonly snippet: string;
  readonly sender: string;
  readonly at: string;
  readonly reminders: number;
}
export type FinishProblem = Problem & { readonly mails: readonly FinishMail[] };

const FINISH =
  /complete your application|finish your application|application (is )?(still )?incomplete|a task awaits you|finali[sz]e (it|your application)|verify your account to finali[sz]e|action required:? .{0,40}application/i;
/** A task in the candidate's account: the "thanks for applying" sent with it doesn't settle it. */
const TASK = /a task awaits you/i;
const REMINDER = /^\s*(reminder|re|fwd?)\s*:|still incomplete/i;
const THANKS =
  /thank(s| you) for (your )?(applying|application|interest)|application (was |has been )?(received|submitted)|received your application|(vielen )?dank für (ihre|deine) bewerbung/i;
/** The run that sent it uses the emailed link within minutes; after this it's waiting. */
const GRACE_MS = 2 * 3_600_000;
const SAMPLES = 5;

/** msg.join.com and join.com are one site. */
export const siteOf = (domain: string): string => domain.toLowerCase().split(".").slice(-2).join(".");
const thread = (subject: string) => subject.replace(REMINDER, "").replace(/\s+/g, " ").trim().toLowerCase();
const company = (subject: string) => /(?:application|bewerbung) (?:to|at|for|bei) (.+?)(?:\s+[-–|(]|$)/i.exec(thread(subject))?.[1]?.trim() ?? "";

export function finishProblems(rows: readonly MailRow[], done: ReadonlySet<string>, now: Date, mask: (text: string) => string = (t) => t): FinishProblem[] {
  const asks = rows.filter((r) => r.domain && FINISH.test(r.subject));
  const thanks = rows.filter((r) => r.domain && THANKS.test(`${r.subject} ${r.snippet ?? ""}`));
  const threads = new Map<string, MailRow[]>();
  for (const r of asks) {
    const key = `${siteOf(r.domain as string)}\n${thread(r.subject)}`;
    threads.set(key, [...(threads.get(key) ?? []), r]);
  }
  const waiting = [...threads.values()].filter((mails) => {
    const first = mails[0] as MailRow;
    const site = siteOf(first.domain as string);
    const name = company(first.subject);
    // Without a name in the subject, only the same sender's thanks: one Workday address mails for many employers.
    const thanked =
      !TASK.test(first.subject) &&
      thanks.some(
        (t) => siteOf(t.domain as string) === site && t.at > first.at && (name ? `${t.sender ?? ""} ${t.subject}`.toLowerCase().includes(name) : !!t.sender && t.sender === first.sender),
      );
    return !thanked && !mails.some((m) => done.has(m.id)) && now.getTime() - first.at > GRACE_MS;
  });
  const bySite = new Map<string, MailRow[][]>();
  for (const mails of waiting) {
    const site = siteOf((mails[0] as MailRow).domain as string);
    bySite.set(site, [...(bySite.get(site) ?? []), mails]);
  }
  // A reminder isn't a new application: after a fix only a new one opens this again.
  const lastOf = (all: readonly MailRow[][]) => {
    const firsts = all.flatMap((mails) => mails.find((m) => !REMINDER.test(m.subject))?.at ?? []);
    return new Date(firsts.length ? Math.max(...firsts) : Math.min(...all.map((mails) => (mails[0] as MailRow).at))).toISOString();
  };
  return [...bySite]
    .map(([site, all]) => ({
      key: `finish: emails from ${site} ask to finish the application`,
      kind: "finish" as const,
      count: all.length,
      systems: [site],
      jobs: [...new Set(all.flatMap((mails) => mails.map((m) => m.jobId).filter((id): id is string => !!id)))],
      last: lastOf(all),
      fixable: true,
      mails: all.slice(-SAMPLES).map((mails) => {
        const first = mails[0] as MailRow;
        return { id: first.id, subject: mask(first.subject), snippet: mask(first.snippet ?? ""), sender: mask(first.sender ?? ""), at: new Date(first.at).toISOString(), reminders: mails.length - 1 };
      }),
    }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Among the failures by how many applications wait on it (a nearly finished one wins a tie), always before
 * what only slows applications: placed after every failure, it never came up.
 */
export function withFinish(problems: readonly Problem[], finish: readonly Problem[]): Problem[] {
  return finish.reduce<Problem[]>((placed, f) => {
    const waiting = Math.max(f.count, f.jobs.length);
    const at = placed.findIndex((p) => p.kind === "slow" || !p.fixable || (p.kind === "failure" && p.jobs.length <= waiting));
    return at < 0 ? [...placed, f] : [...placed.slice(0, at), f, ...placed.slice(at)];
  }, [...problems]);
}
