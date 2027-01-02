import { describe, expect, it } from "vitest";
import { type Attempt, pickJob, type PickInput, type QueuedJob, type Tried } from "../../auto-apply/pick.js";
import { withoutSentCopies } from "../../auto-apply/sent-copies.js";

// 14:00 in India: applications go out.
const NOW = new Date("2027-01-02T08:30:00Z");
const link = "https://board.example/go/senior-software-engineer-acme";
// A job board's copy of the company's own posting, which was sent four hours earlier and so left the queue.
const copy: QueuedJob = { jobId: "copy", title: "Senior Software Engineer", employer: "Acme", score: 88, jobUrl: link, applicationLink: link, target: {} };
const other: QueuedJob = { ...copy, jobId: "other", title: "Data Analyst", score: 75, jobUrl: "https://careers.acme.example/2", applicationLink: null };
const sentTry = (more: Partial<Tried> = {}): Tried => ({
  at: "2027-01-02T04:05:41Z", jobId: "own", employer: "Acme Inc.", title: "Senior Software Engineer", system: "myworkdayjobs.com", outcome: "submitted", reason: "", ...more,
});
const attempts: Attempt[] = [{ jobId: "own", status: "submitted", reason: "", updatedAt: "2027-01-02 04:05:41" }];

const pick = (input: Pick<PickInput, "queue" | "applied" | "tried">, filtered: boolean) =>
  pickJob({
    now: NOW, timeZone: "Asia/Kolkata", attempts, ...input,
    queue: filtered ? withoutSentCopies(input.queue, input.applied, input.tried, NOW).queue : input.queue,
  }).job?.jobId ?? null;

describe("a copy of a job already sent", () => {
  it("is picked by the picker alone once its twin left the queue, and left alone with the filter", () => {
    const input = { queue: [copy], applied: [], tried: [sentTry()] };
    expect(pick(input, false)).toBe("copy");
    expect(pick(input, true)).toBeNull();
    expect(withoutSentCopies([copy], [], [sentTry()], NOW).left).toEqual([{ jobId: "copy", of: "own" }]);
  });

  it("also when only Job Ops knows it was sent, as when it was sent by hand", () => {
    const applied = [{ employer: "ACME", title: "Senior Software Engineer!", appliedAt: "2027-01-01T10:00:00Z" }];
    expect(pick({ queue: [copy], applied, tried: [] }, true)).toBeNull();
    expect(withoutSentCopies([copy], applied, [], NOW).left).toEqual([{ jobId: "copy", of: "Job Ops" }]);
  });

  it("one that may have been sent counts too", () => {
    expect(pick({ queue: [copy], applied: [], tried: [sentTry({ outcome: "unconfirmed" })] }, true)).toBeNull();
  });

  it("another job at the same company is still applied to", () => {
    expect(pick({ queue: [copy, other], applied: [], tried: [sentTry()] }, true)).toBe("other");
  });

  it("a try that wasn't sent, one over 30 days ago, or an applied job without a title changes nothing", () => {
    for (const outcome of ["held", "closed", "offline", "nothing"] as const)
      expect(pick({ queue: [copy], applied: [], tried: [sentTry({ outcome })] }, true)).toBe("copy");
    expect(pick({ queue: [copy], applied: [], tried: [sentTry({ at: "2026-11-20T04:05:41Z" })] }, true)).toBe("copy");
    expect(pick({ queue: [copy], applied: [{ employer: "Acme", appliedAt: "2027-01-01T10:00:00Z" }], tried: [] }, true)).toBe("copy");
  });
});
