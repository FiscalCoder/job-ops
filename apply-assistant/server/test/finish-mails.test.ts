import { describe, expect, it } from "vitest";
import { finishProblems, type MailRow, siteOf, withFinish } from "../src/tools/finish-mails.js";
import type { Problem } from "../src/tools/heal-report.js";

const now = new Date("2026-12-19T12:00:00Z");
const hoursAgo = (h: number) => now.getTime() - h * 3_600_000;
let n = 0;
const mail = (over: Partial<MailRow>): MailRow => ({ id: `m${++n}`, domain: "join.example", sender: "JOIN", subject: "", snippet: "", at: hoursAgo(30), jobId: null, ...over });

describe("emails that ask to finish an application", () => {
  it("one problem per site, counted in applications; reminders are the same application", () => {
    const rows = [
      mail({ subject: "Complete your application to Acme" }),
      mail({ subject: "Reminder: Complete your application to Acme", at: hoursAgo(6) }),
      mail({ subject: "Complete your application to Globex", at: hoursAgo(20) }),
      mail({ domain: "msg.join.example", subject: "Reminder: Complete your application to Initech", at: hoursAgo(5) }),
      mail({ domain: "careers.bigco.example", subject: "Complete your application for Engineer II position", jobId: "job-1" }),
      mail({ domain: "news.example", subject: "Your weekly digest" }),
    ];
    const found = finishProblems(rows, new Set(), now);
    expect(found.map((p) => [p.systems[0], p.count, p.kind])).toEqual([["join.example", 3, "finish"], ["bigco.example", 1, "finish"]]);
    expect(found[0]?.mails.find((m) => /acme/i.test(m.subject))?.reminders).toBe(1);
    expect(found[1]?.jobs).toEqual(["job-1"]);
    // A reminder is no new application: the problem is as recent as its last first email.
    expect(found[0]?.last).toBe(new Date(hoursAgo(20)).toISOString());
  });

  it("not one the site thanked for afterwards, one auto-apply finished, or one just sent", () => {
    const thanked = mail({ subject: "Complete your application to Acme" });
    const rows = [
      thanked,
      mail({ domain: "msg.join.example", sender: "Acme Recruiting Team", subject: "Thank you for your application", at: hoursAgo(29) }),
      mail({ domain: "msg.join.example", sender: "Other Recruiting Team", subject: "Thank you for your application", at: hoursAgo(29) }),
      mail({ id: "done-1", domain: "workday.example", subject: "A Task Awaits You: Complete Questionnaire" }),
      mail({ subject: "Complete your application to Fresh", at: hoursAgo(1) }),
      mail({ subject: "Complete your application to Globex" }),
    ];
    const found = finishProblems(rows, new Set(["done-1"]), now);
    expect(found.map((p) => [p.systems[0], p.count])).toEqual([["join.example", 1]]);
    expect(found[0]?.mails.map((m) => m.subject)).toEqual(["Complete your application to Globex"]);
  });

  it("a task isn't settled by the thanks for applying; without a name only the same sender's thanks count", () => {
    const rows = [
      mail({ domain: "myworkday.example", sender: "Acme HR", subject: "A Task Awaits You: Complete Questionnaire" }),
      mail({ domain: "myworkday.example", sender: "Acme HR", subject: "Thank you for applying", at: hoursAgo(29) }),
      mail({ domain: "careers.bigco.example", sender: "Bigco Talent", subject: "Your application is incomplete" }),
      mail({ domain: "careers.bigco.example", sender: "Other Talent", subject: "Thank you for your interest", at: hoursAgo(29) }),
      mail({ domain: "jobs.initech.example", sender: "Initech Jobs", subject: "Your application is incomplete" }),
      mail({ domain: "jobs.initech.example", sender: "Initech Jobs", subject: "Thank you for your application", at: hoursAgo(29) }),
    ];
    expect(finishProblems(rows, new Set(), now).map((p) => p.systems[0]).sort()).toEqual(["bigco.example", "myworkday.example"]);
  });

  it("hides what the mask hides", () => {
    const [found] = finishProblems([mail({ subject: "Complete your application to Acme, Testy Person" })], new Set(), now, (t) => t.replace("Testy Person", "⟪name⟫"));
    expect(found?.mails[0]?.subject).toBe("Complete your application to Acme, ⟪name⟫");
  });

  it("among what stops applications by how many wait on it, before what only slows them", () => {
    const p = (key: string, kind: Problem["kind"], fixable = true, jobs = 2): Problem => ({ key, kind, count: jobs, systems: [], jobs: Array.from({ length: jobs }, (_, i) => `${key}${i}`), last: "", fixable });
    const keys = (list: Problem[]) => list.map((x) => x.key);
    expect(keys(withFinish([p("fail", "failure"), p("slow", "slow"), p("captcha", "failure", false)], [p("finish", "finish", true, 1)]))).toEqual(["fail", "finish", "slow", "captcha"]);
    expect(keys(withFinish([p("fail", "failure")], [p("finish", "finish", true, 1)]))).toEqual(["fail", "finish"]);
    // As many applications waiting as a failure costs, or more: before it; a nearly finished one wins the tie.
    const failures = [p("six", "failure", true, 6), p("two", "failure", true, 2), p("one", "failure", true, 1)];
    expect(keys(withFinish(failures, [p("join", "finish", true, 3), p("amex", "finish", true, 1)]))).toEqual(["six", "join", "two", "amex", "one"]);
    expect(siteOf("msg.JOIN.com")).toBe("join.com");
  });
});
