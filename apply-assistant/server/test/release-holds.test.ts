import { expect, it } from "vitest";
import { openStore } from "../src/store/db.js";
import { releaseHolds } from "../src/tools/release-holds.js";

const now = new Date("2026-12-14T12:00:00Z");
const start = () => {
  const db = openStore(":memory:");
  const attempt = (job: string, status: string, reason = "No Next or Submit button found", at = "2026-12-14 09:00:00", user = "u1") =>
    db.prepare("insert into apply_attempts (user_id, job_id, run_id, status, reason, updated_at) values (?, ?, 'r', ?, ?, ?)").run(user, job, status, reason, at);
  const event = (job: string, ts: string, message: string) =>
    db.prepare("insert into trace_events (user_id, job_id, ts, source, kind, message) values ('u1', ?, ?, 'extension', 'manual-step', ?)").run(job, ts, message);
  const left = () => (db.prepare("select job_id id from apply_attempts order by id").all() as { id: string }[]).map((r) => r.id);
  return { db, attempt, event, left };
};

it("puts a job back once what held it is fixed, never one that may have been sent", () => {
  const { db, attempt, event, left } = start();
  for (const job of ["fixed", "by-hand", "other"]) attempt(job, "held");
  for (const status of ["sending", "submitted", "unconfirmed"]) attempt(status, status);
  attempt("theirs", "held", "x", "2026-12-14 09:00:00", "u2");
  // Before the hold that's autopilot's own click on the way in; after it, the user sent it.
  event("fixed", "2026-12-14T08:59:00Z", 'You clicked "Apply Now" with 0 fields filled');
  event("by-hand", "2026-12-14T09:10:00Z", 'You clicked "Submit application" with 9 fields filled');
  const jobs = ["fixed", "by-hand", "sending", "submitted", "unconfirmed", "theirs", "x'; drop"];
  expect(releaseHolds(db, { userId: "u1", jobs, why: "fixed", now })).toEqual(["fixed"]);
  expect(left()).toEqual(["by-hand", "other", "sending", "submitted", "theirs", "unconfirmed"]);
});

it("a form left open for you isn't applied to again meanwhile: it could be sent twice", () => {
  const { db, attempt } = start();
  const handed = (job: string, ts: string) => {
    attempt(job, "held");
    db.prepare("insert into trace_events (user_id, job_id, ts, source, kind, message) values ('u1', ?, ?, 'extension', 'handed-over', 'Left open for you')").run(job, ts);
  };
  handed("open", "2026-12-14T10:30:00Z");
  handed("over", "2026-12-14T09:30:00Z");
  expect(releaseHolds(db, { userId: "u1", jobs: ["open", "over"], why: "fixed", now })).toEqual(["over"]);
});

it("a job that keeps being held is put back twice at most", () => {
  const { db, attempt } = start();
  const again = () => {
    attempt("a", "held");
    return releaseHolds(db, { userId: "u1", jobs: ["a"], why: "fixed", now }).length;
  };
  expect([again(), again(), again()]).toEqual([1, 1, 0]);
});

it("a hold that passes by itself ends after a day", () => {
  const { db, attempt } = start();
  const budget = '"Describe a project" is still blank: Claude has used this application\'s budget (250,000 tokens in 24 hours)';
  attempt("yesterday", "held", budget, "2026-12-13 11:00:00");
  attempt("today", "held", budget);
  attempt("captcha", "held", "The form shows a captcha", "2026-12-12 09:00:00");
  expect(releaseHolds(db, { userId: "u1", why: "passed", now })).toEqual(["yesterday"]);
});
