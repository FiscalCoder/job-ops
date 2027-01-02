import { describe, expect, it } from "vitest";
import { confirmations, type InboxMessage } from "../../auto-apply/confirm.js";
import { claudeSpentToday, type Attempt, companyOf, LIMITS, moreToday, type PickInput, pickJob, type QueuedJob, summary, systemOf, type Tried } from "../../auto-apply/pick.js";
import { candidateHome, choiceFor, taskKind, workdayTasks } from "../../auto-apply/tasks.js";
import { endedOnHomePage, notOurs } from "../src/links.js";

const NOON = new Date("2026-12-21T06:30:00Z"); // 12:00 in India
const job = (jobId: string, more: Partial<QueuedJob> = {}): QueuedJob => ({
  jobId, title: "Engineer", employer: `${jobId} Inc`, score: 80, jobUrl: `https://careers.${jobId}.example/1`, applicationLink: null, target: {}, ...more,
});
const tried = (jobId: string, outcome: Tried["outcome"], more: Partial<Tried> = {}): Tried => ({
  at: "2026-12-21T05:00:00Z", jobId, employer: `${jobId} Inc`, title: "Engineer", system: "greenhouse", outcome, reason: "It stopped responding", ...more,
});
const attempt = (jobId: string, status: Attempt["status"], updatedAt = "2026-12-21 05:00:00"): Attempt => ({ jobId, status, reason: "", updatedAt });
const pick = (more: Partial<PickInput>) =>
  pickJob({ now: NOON, timeZone: "Asia/Kolkata", queue: [job("acme")], attempts: [], applied: [], tried: [], ...more });

describe("which job the server applies to", () => {
  it("the best score first, never under 70, never one only on LinkedIn", () => {
    const queue = [job("low", { score: 69 }), job("ok"), job("best", { score: 91 }), job("li", { score: 99, jobUrl: "https://www.linkedin.com/jobs/view/1" }), job("none", { score: null })];
    expect(pick({ queue }).job?.jobId).toBe("best");
    expect(pick({ queue: [queue[0] as QueuedJob, queue[3] as QueuedJob] }).job).toBeNull();
  });

  it("never a freehire link to a job board, unless the employer's own posting was found", () => {
    const jobUrl = "https://freehire.me/api/v1/go/a?src=web";
    const via = (listingType: string | null, more: Partial<QueuedJob> = {}) => pick({ queue: [job("fh", { jobUrl, applicationLink: jobUrl, listingType, ...more })] }).job?.jobId;
    expect(via("aggregator:linkedin")).toBeUndefined();
    expect(via("social:telegram")).toBeUndefined();
    expect(via("ats:workday")).toBe("fh");
    expect(via(null)).toBe("fh");
    expect(via("aggregator:himalayas", { applicationLink: "https://acme.wd5.myworkdayjobs.com/1" })).toBe("fh");
    expect(via("aggregator:himalayas", { target: { ats: "greenhouse", status: "matched", postingUrl: "https://job-boards.greenhouse.io/acme/jobs/1" } })).toBe("fh");
  });

  it("proven systems first; a site moves back only after three captchas in a row, until one gets through or a week", () => {
    const workday = job("workday", { score: 75, applicationLink: "https://workday.wd5.myworkdayjobs.com/1" });
    expect(pick({ queue: [job("direct"), workday] }).job?.jobId).toBe("workday");
    const queue = [job("behind", { score: 85, jobUrl: "https://freehire.me/r/1" }), job("direct")];
    const walls = (n: number, at = "2026-12-20T05:00:00Z") => Array.from({ length: n }, (_, i) => tried(`w${i}`, "held", { at, system: `freehire.me w${i}`, reason: "The site shows a security check (a captcha)" }));
    expect(pick({ queue, tried: walls(2) }).job?.jobId).toBe("behind");
    expect(pick({ queue, tried: walls(3) }).job?.jobId).toBe("direct");
    expect(pick({ queue, tried: [...walls(3), tried("ok", "submitted", { at: "2026-12-20T06:00:00Z", system: "freehire.me ok" })] }).job?.jobId).toBe("behind");
    expect(pick({ queue, tried: walls(3, "2026-12-12T05:00:00Z") }).job?.jobId).toBe("behind");
  });

  it("until the trip five tries a day on companies' own sites not met before, then the usual order", () => {
    const now = new Date("2026-12-18T06:30:00Z");
    const at = "2026-12-18T05:00:00Z";
    const queue = [job("workday", { score: 95, applicationLink: "https://workday.wd5.myworkdayjobs.com/1" }), job("behind", { score: 99, jobUrl: "https://freehire.me/r/1" }), job("own")];
    expect(pick({ now, queue }).job?.jobId).toBe("own");
    expect(pick({ queue }).job?.jobId).toBe("workday");
    expect(pick({ now, queue, tried: [tried("x", "held", { at, system: "own.example" })] }).job?.jobId).toBe("workday");
    expect(pick({ now, queue, tried: Array.from({ length: 5 }, (_, i) => tried(`t${i}`, "held", { at, system: `site${i}.example` })) }).job?.jobId).toBe("workday");
  });

  it("a second copy of a job that was tried is left alone", () => {
    const queue = [job("one", { employer: "Acme", title: "Engineer - Web" }), job("two", { employer: "Acme Inc.", title: "Engineer, Web" }), job("other", { employer: "Acme", title: "Analyst", score: 71 })];
    expect(pick({ queue, attempts: [attempt("one", "held")] }).job?.jobId).toBe("other");
  });

  it("the ones you finished in the browser left open for you don't count for the day", () => {
    const attempts = Array.from({ length: LIMITS.sentPerDay }, (_, i) => ({ ...attempt(`j${i}`, "submitted"), reason: "Finished by you" }));
    expect(pick({ attempts }).job).not.toBeNull();
  });

  it("a run by hand may go over the day's 15", () => {
    const attempts = Array.from({ length: LIMITS.sentPerDay }, (_, i) => attempt(`j${i}`, "submitted"));
    expect(pick({ attempts }).job).toBeNull();
    expect(pick({ attempts, extra: 2 }).job).not.toBeNull();
    expect(pick({ extra: 2, now: new Date("2026-12-15T18:00:00Z") }).job).not.toBeNull();
  });

  it("a run by hand may also go over the day's 100 tries, by as many as it was given", () => {
    const closed = (n: number) => Array.from({ length: n }, (_, i) => tried(`j${i}`, "closed"));
    expect(pick({ tried: closed(LIMITS.startedPerDay), extra: 2 }).job).not.toBeNull();
    expect(pick({ tried: closed(LIMITS.startedPerDay + 2), extra: 2 })).toEqual({ job: null, why: `${LIMITS.startedPerDay + 2} jobs were tried today` });
  });

  it("Claude's week behind its pace: more applications today, never outside the hours", () => {
    const attempts = Array.from({ length: LIMITS.sentPerDay }, (_, i) => attempt(`j${i}`, "submitted"));
    expect(pick({ attempts, more: 3 }).job).not.toBeNull();
    expect(pick({ more: 3, now: new Date("2026-12-15T18:00:00Z") }).job).toBeNull();
    expect(moreToday({ go: true, weeklyTarget: 60 }, 40)).toBe(10);
    expect(moreToday({ go: true, weeklyTarget: 90 }, 10)).toBe(LIMITS.sentPerDay);
    expect(moreToday({ go: false, weeklyTarget: 60 }, 40)).toBe(0);
    expect(moreToday(undefined, 40)).toBe(0);
  });

  it("with several Claude accounts, more applications for all their spare weeks, up to a day's worth per plan", () => {
    expect(moreToday({ go: true, weeklyTarget: 60 }, 58, { behind: 50, weight: 2 })).toBe(25);
    expect(moreToday({ go: true, weeklyTarget: 60 }, 58, { behind: 200, weight: 2 })).toBe(LIMITS.sentPerDay * 2);
    expect(moreToday({ go: true, weeklyTarget: 60 }, 58, { behind: 200, weight: 1.5 })).toBe(Math.round(LIMITS.sentPerDay * 1.5));
    expect(moreToday({ go: false, weeklyTarget: 60 }, 40, { behind: 50, weight: 2 })).toBe(0);
  });

  it("only between 9:00 and 22:00 your time", () => {
    const at = (iso: string) => pick({ now: new Date(iso) }).job;
    expect(at("2026-12-21T03:29:00Z")).toBeNull();
    expect(at("2026-12-21T03:31:00Z")).not.toBeNull();
    expect(at("2026-12-21T16:29:00Z")).not.toBeNull();
    expect(at("2026-12-21T16:31:00Z")).toBeNull();
  });

  it("never a job with an outcome, also one that only may have been sent", () => {
    for (const status of ["sending", "submitted", "unconfirmed", "held"] as const)
      expect(pick({ attempts: [attempt("acme", status)] }).job).toBeNull();
  });

  it("at most 15 a day; held ones don't count, nor yesterday's", () => {
    const many = (status: Attempt["status"], when?: string) => Array.from({ length: LIMITS.sentPerDay }, (_, i) => attempt(`j${i}`, status, when));
    expect(pick({ attempts: many("submitted") }).job).toBeNull();
    expect(pick({ attempts: many("held") }).job).not.toBeNull();
    expect(pick({ attempts: many("submitted", "2026-12-20 18:00:00") }).job).not.toBeNull();
  });

  it("a job self-heal just fixed goes first, by every other rule", () => {
    const queue = [job("best", { score: 95 }), job("fixed", { score: 75 }), job("low", { score: 60 })];
    expect(pick({ queue }).job?.jobId).toBe("best");
    expect(pick({ queue, first: ["fixed"] }).job?.jobId).toBe("fixed");
    expect(pick({ queue, first: ["low"] }).job?.jobId).toBe("best");
    expect(pick({ queue, first: ["fixed"], attempts: [attempt("fixed", "held")] }).job?.jobId).toBe("best");
  });

  it("one a month at a big employer, also after one you sent by hand; any number elsewhere", () => {
    const queue = [job("goog", { employer: "Google LLC" })];
    const applied = (appliedAt: string) => [{ employer: "Alphabet Inc.", appliedAt }];
    expect(pick({ queue, applied: applied("2026-12-01T00:00:00Z") }).job).toBeNull();
    expect(pick({ queue, applied: applied("2026-10-01T00:00:00Z") }).job).not.toBeNull();
    expect(pick({ queue, tried: [tried("other", "submitted", { employer: "Google" })] }).job).toBeNull();
    expect(pick({ applied: [{ employer: "ACME Technologies Pvt. Ltd.", appliedAt: "2026-12-20T00:00:00Z" }] }).job).not.toBeNull();
    expect(pick({ tried: [tried("other", "submitted", { employer: "Acme" })] }).job).not.toBeNull();
    expect(pick({ queue: [job("ap", { employer: "Applied Materials" })], applied: [{ employer: "Apple", appliedAt: "2026-12-20T00:00:00Z" }] }).job).not.toBeNull();
    expect(companyOf("Global Payments")).not.toBe(companyOf("Global Logic"));
    expect(companyOf("Technologies Group")).toBe("technologies group");
  });

  it("a system that got stuck three times in a row rests until tomorrow; questions about you don't count", () => {
    const queue = [job("acme", { target: { ats: "greenhouse", postingUrl: "https://job-boards.greenhouse.io/acme/jobs/1" } })];
    const three = (more: Partial<Tried> = {}) => ["a", "b", "c"].map((id) => tried(id, "held", more));
    expect(pick({ queue, tried: three() }).job).toBeNull();
    expect(pick({ queue, tried: three({ reason: '"Expected salary" has no saved answer of yours' }) }).job).not.toBeNull();
    expect(pick({ queue, tried: three({ at: "2026-12-20T05:00:00Z" }) }).job).not.toBeNull();
    expect(pick({ queue, tried: [...three(), tried("d", "submitted")] }).job).not.toBeNull();
    expect(pick({ queue: [job("lever", { target: { ats: "lever" } })], tried: three() }).job).not.toBeNull();
  });

  it("the system is the one that's opened: a Workday job isn't Greenhouse's because a board was looked for there", () => {
    expect(systemOf(job("a", { applicationLink: "https://a.wd5.myworkdayjobs.com/1", target: { ats: "greenhouse", postingUrl: null } }))).toBe("myworkdayjobs.com");
    // Behind freehire's links can be any system: one stuck says nothing about the others.
    expect(systemOf(job("a", { jobUrl: "https://freehire.me/r/1" }))).not.toBe(systemOf(job("b", { jobUrl: "https://freehire.me/r/2" })));
  });

  it("never a posting known to be closed, or only maybe the right one", () => {
    const at = (status: string) => pick({ queue: [job("acme", { target: { ats: "greenhouse", status, postingUrl: "https://job-boards.greenhouse.io/acme/jobs/1" } })] }).job;
    expect(at("matched")).not.toBeNull();
    expect(at("closed")).toBeNull();
    expect(at("possible")).toBeNull();
  });

  it("a posting that sends you to the home page is gone", () => {
    const link = "https://job-boards.greenhouse.io/acme/jobs/1";
    expect(endedOnHomePage(link, "https://join.acme.example/")).toBe(true);
    expect(["https://acme.example/jobs/1", "https://acme.example/?gh_jid=1", "https://acme.example/#/job/1", "about:blank"].some((u) => endedOnHomePage(link, u))).toBe(false);
    expect(endedOnHomePage("https://acme.example/", "https://acme.example/")).toBe(false);
  });

  it("knows a job board, also where a link led", () => {
    expect(["https://in.indeed.com/viewjob?jk=1", "https://www.linkedin.com/jobs"].every(notOurs)).toBe(true);
    // Where freehire's links land: a bot check or the board's own sign-up, never the employer's form.
    expect(["https://himalayas.app/companies/acme/jobs/x?utm_source=freehire.me", "https://startup.jobs/x-1", "https://www.hirist.tech/j/x", "https://in.whatjobs.com/x"].every(notOurs)).toBe(true);
    expect(["https://careers.example.com/indeed", "https://jobs.lever.co/himalayas/1", "https://startup.example/jobs", "about:blank", ""].some(notOurs)).toBe(false);
  });

  it("three without a confirmation in a row: nothing more today", () => {
    const three = ["a", "b", "c"].map((id) => tried(id, "unconfirmed"));
    expect(pick({ tried: three }).job).toBeNull();
    expect(pick({ tried: [...three, tried("d", "submitted")] }).job).not.toBeNull();
  });

  it("a captcha at Submit isn't sent and isn't a fault: the day goes on, its site moves back, the job is never retried", () => {
    const reason = "No confirmation after Submit: a captcha on the page isn't solved";
    const three = ["a", "b", "c"].map((id) => tried(id, "unconfirmed", { reason, system: "lever" }));
    const attempts = Array.from({ length: LIMITS.sentPerDay }, (_, i) => ({ ...attempt(`j${i}`, "unconfirmed"), reason }));
    expect(pick({ tried: three, attempts }).job?.jobId).toBe("acme");
    expect(pick({ attempts: [{ ...attempt("acme", "unconfirmed"), reason }] }).job).toBeNull();
  });

  it("a form the site refused at Submit wasn't sent: it isn't one of the day's, and the job is never retried", () => {
    const reason = "The site refused the page: Required and still empty: Phone";
    const attempts = Array.from({ length: LIMITS.sentPerDay }, (_, i) => ({ ...attempt(`j${i}`, "unconfirmed"), reason }));
    expect(pick({ attempts }).job?.jobId).toBe("acme");
    expect(pick({ attempts: [{ ...attempt("acme", "unconfirmed"), reason }] }).job).toBeNull();
  });

  it("the day's Claude limit: waited out until midnight UTC, and only that limit", () => {
    const reason = "Claude: Daily Claude limit reached (3,000,000 tokens); it resets at midnight UTC.";
    const spent = [tried("acme", "offline", { reason, at: "2026-12-21T18:16:00Z" })];
    expect(claudeSpentToday(spent, new Date("2026-12-21T23:59:00Z"))).toBe(true);
    expect(claudeSpentToday(spent, new Date("2026-12-22T00:01:00Z"))).toBe(false);
    expect(claudeSpentToday([tried("acme", "held", { reason: "This application's budget is used" })], NOON)).toBe(false);
  });

  it("a job cut off by the connection is tried three times at most, and doesn't use up the day", () => {
    const cut = (n: number) => Array.from({ length: n }, () => tried("acme", "offline"));
    expect(pick({ tried: cut(2) }).job?.jobId).toBe("acme");
    expect(pick({ tried: cut(3) }).job).toBeNull();
    expect(pick({ tried: Array.from({ length: 40 }, (_, i) => tried(`j${i}`, "offline")) }).job).not.toBeNull();
    const closed = (n: number) => Array.from({ length: n }, (_, i) => tried(`j${i}`, "closed"));
    // Held and closed ones don't count towards the 15; only a hundred tries end the day.
    expect(pick({ tried: closed(50) }).job).not.toBeNull();
    expect(pick({ tried: closed(LIMITS.startedPerDay) }).job).toBeNull();
  });
});

describe("the day's summary", () => {
  it("says what was sent, held and why, and what's left", () => {
    const text = summary([tried("a", "submitted"), tried("b", "held", { reason: "Captcha" }), tried("old", "submitted", { at: "2026-12-19T05:00:00Z" })], NOON, "Asia/Kolkata", 7);
    expect(text).toBe("Sent 1: a Inc\nHeld 1: b Inc (Captcha)\nStill to go: 7");
    expect(summary([], NOON, "Asia/Kolkata", 0)).toContain("Nothing sent today");
  });
});

describe("confirmations", () => {
  const at = "2026-12-21T05:00:00Z";
  const now = new Date("2026-12-21T12:00:00Z");
  const t = (jobId: string, employer: string, reason = "No confirmation after Submit"): Tried =>
    ({ at, jobId, employer, title: "Engineer", system: "lever", outcome: "unconfirmed", reason });
  const mail = (id: string, more: Partial<InboxMessage>): InboxMessage => ({
    id, fromDomain: "acmelabs.com", senderName: "Acme Labs Talent", subject: "Thank you for applying to Acme Labs", snippet: "",
    receivedAt: Date.parse("2026-12-21T05:10:00Z"), messageType: "update", ...more,
  });

  it("matches the employer's thanks-for-applying after the click, each email once", () => {
    const found = confirmations([t("a", "Acme Labs Pvt Ltd"), t("b", "Acme Labs")], [mail("m1", {})], now);
    expect(found).toEqual([{ jobId: "a", messageId: "m1" }]);
  });

  it("an email goes to the latest try before it, not an older one at the same company", () => {
    const older = { ...t("old", "Acme Labs"), at: "2026-12-20T09:00:00Z" };
    expect(confirmations([older, t("new", "Acme Labs")], [mail("m1", {})], now)).toEqual([{ jobId: "new", messageId: "m1" }]);
  });

  it("a rejection proves it was sent too", () => {
    expect(confirmations([t("a", "Acme Labs")], [mail("m1", { subject: "Your application", messageType: "rejection" })], now)).toHaveLength(1);
  });

  it("not another company's email, one from before the click, a newsletter, or a try that wasn't sent", () => {
    expect(confirmations([t("a", "Initech")], [mail("m1", {})], now)).toEqual([]);
    expect(confirmations([t("a", "Acme Labs")], [mail("m1", { receivedAt: Date.parse("2026-12-21T03:30:00Z") })], now)).toEqual([]);
    expect(confirmations([t("a", "Acme Labs")], [mail("m1", { subject: "Acme Labs is hiring: 5 new roles" })], now)).toEqual([]);
    expect(confirmations([t("a", "Acme Labs", "No confirmation after Submit: a captcha on the page isn't solved")], [mail("m1", {})], now)).toEqual([]);
    expect(confirmations([t("a", "Acme Labs", "The site refused the page: CAPTCHA on the page: solve it there")], [mail("m1", {})], now)).toEqual([]);
  });

  it("JOIN's thank-you, sent under the company's name, also in German", () => {
    const join = (subject: string): Partial<InboxMessage> => ({ fromDomain: "msg.join.com", senderName: "Rockstardevelopers GmbH Recruiting Team", subject });
    for (const subject of [
      "Wir haben deine Bewerbung für die Position bei Rockstardevelopers GmbH erhalten",
      "Vielen Dank für Ihre Bewerbung bei Rockstardevelopers GmbH",
      "We received your application for a position at Rockstardevelopers GmbH",
    ])
      expect(confirmations([t("a", "Rockstardevelopers GmbH")], [mail("m1", join(subject))], now)).toHaveLength(1);
    // JOIN's own "Complete your application" isn't a thank-you.
    const pending = { fromDomain: "join.com", senderName: null, subject: "Complete your application to Rockstardevelopers GmbH" };
    expect(confirmations([t("a", "Rockstardevelopers GmbH")], [mail("m1", pending)], now)).toEqual([]);
  });

  it("an email a little before the try was logged (it's logged when the run ends), and a refused form the site took after all", () => {
    const early = mail("m1", { receivedAt: Date.parse("2026-12-21T04:58:00Z") });
    expect(confirmations([t("a", "Acme Labs")], [early], now)).toHaveLength(1);
    expect(confirmations([t("a", "Acme Labs", "The site refused the page: Required and still empty: Phone")], [mail("m1", {})], now)).toHaveLength(1);
  });
});

describe("Workday questionnaire tasks", () => {
  const now = new Date("2026-12-19T06:00:00Z");
  const mail = (id: string, over: Partial<InboxMessage> = {}): InboxMessage => ({
    id, fromDomain: "myworkday.com", senderName: "Acme Human Resources", subject: "A Task Awaits You: Complete Questionnaire - Review Candidate for Job Application", snippet: "Please log into the Workday system to complete this action.",
    receivedAt: now.getTime() - 2 * 3600_000, messageType: "update", matchedJobId: `job-${id}`, ...over,
  });
  it("takes a matched task email, not one done, unmatched, old, or about something else", () => {
    const items = [mail("a"), mail("done"), mail("free", { matchedJobId: null }), mail("old", { receivedAt: now.getTime() - 40 * 86_400_000 }), mail("other", { subject: "Thank you for applying" })];
    expect(workdayTasks(items, new Set(["done"]), now)).toEqual([{ messageId: "a", jobId: "job-a" }]);
  });
  it("looks also when the company's own email asks, or the task is another kind", () => {
    const items = [mail("q", { subject: "A Task Awaits You: Acknowledge Anti-Nepotism Policy" }), mail("p", { fromDomain: "acme.example", subject: "ACTION NEEDED – Acme Online Assessment (R1)" })];
    expect(workdayTasks(items, new Set(), now).map((t) => t.messageId)).toEqual(["q", "p"]);
  });
  it("does questionnaires and policies to acknowledge; tests, offers and the unknown are yours", () => {
    expect(["Complete Questionnaire", "Acknowledge Anti-Nepotism Policy", "Take Candidate Assessment", "Review Offer", "Acknowledge Offer Letter", "Background Check Questionnaire", "Something new"].map(taskKind)).toEqual(["questionnaire", "acknowledge", "yours", "yours", "yours", "yours", "yours"]);
  });
  it("picks the list's choice that is the answer: the same words first, then one containing the other", () => {
    const options = ["Bachelor's Degree", "Master's Degree", "No"];
    expect(choiceFor(options, "master's degree")).toBe(1);
    expect(choiceFor(options, "Master's")).toBe(1);
    expect(choiceFor(["Not now", "No"], "No")).toBe(1);
    expect(choiceFor(options, "PhD")).toBe(-1);
    expect(choiceFor(options, "")).toBe(-1);
  });
  it("finds the Candidate Home from the run's trail, the last Workday site it was on", () => {
    expect(candidateHome([
      "Autopilot opened https://jobs.acme.com/job/pune/1",
      'Clicked "Apply" → opened a new tab (https://acme.wd5.myworkdayjobs.com/2/job/Pune/Engineer_1/apply)',
      "On https://acme.wd5.myworkdayjobs.com/en-US/2/job/Pune/Engineer_1/apply/applyManually: the form is here",
    ])).toBe("https://acme.wd5.myworkdayjobs.com/2/userHome");
    expect(candidateHome(["On https://acme.wd3.myworkdayjobs.com/en-GB/External_Careers/login: signing in"])).toBe("https://acme.wd3.myworkdayjobs.com/External_Careers/userHome");
    expect(candidateHome(["On https://boards.greenhouse.io/acme/jobs/1: the form is here"])).toBeNull();
  });
});
