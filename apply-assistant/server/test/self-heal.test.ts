import { describe, expect, it } from "vitest";
import { parseDiff, refusals } from "../../self-heal/guard.js";
import { claudeArgs, HELPERS, LEAD_MODEL } from "../../self-heal/helpers.js";
import { pickProblem, type Room } from "../../self-heal/pick.js";
import { openStore } from "../src/store/db.js";
import { buildHealReport, type HealReport, masker, type Problem, problemKey } from "../src/tools/heal-report.js";

const diff = (file: string, added: string[], removed: string[] = [], head = "") =>
  `diff --git a/${file} b/${file}\n${head}--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${[...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n")}\n`;
const TEST = diff("apply-assistant/extension/test/new.test.ts", ['it("fills a list that opens late", () => {});'], [], "new file mode 100644\n");
const SRC = "apply-assistant/extension/src/fill/generic-driver.ts";
const why = (text: string, secrets: string[] = []) => refusals(parseDiff(text), secrets).join("\n");

describe("who works on a self-heal fix", () => {
  it("Opus leads on high; the helpers are cheaper, and nobody can run or fetch anything", () => {
    const args = claudeArgs();
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect([after("--model"), after("--effort")]).toEqual([LEAD_MODEL, "high"]);
    const tools = [...(after("--tools") ?? "").split(","), ...Object.values(HELPERS).flatMap((h) => [...h.tools])];
    expect([...new Set(tools)].sort()).toEqual(["Agent", "Edit", "Glob", "Grep", "Read", "Write"]);
    expect(HELPERS.finder.tools).not.toContain("Edit");
    expect(Object.values(HELPERS).map((h) => h.model as string)).not.toContain(LEAD_MODEL);
  });
});

describe("what a self-heal fix may change", () => {
  it("lets a small fix with a new test through", () => {
    expect(why(diff(SRC, ["  await waitForList();"], ["  // now"]) + TEST)).toBe("");
  });

  it.each([
    ["no new test", diff(SRC, ["  a();"])],
    ["only a test", TEST],
    ["an edited test", diff(SRC, ["  a();"]) + TEST + diff("apply-assistant/server/test/act.test.ts", ["  expect(1).toBe(1);"], ["  expect(a).toBe(b);"])],
    ["a skipped test", diff(SRC, ["  a();"]) + TEST + diff("apply-assistant/server/test/act.test.ts", ['it.skip("x", () => {});'])],
    ["a removed hold", diff("apply-assistant/extension/src/fill/controller.ts", ["  go();"], ['      if (await captchaShowing(page)) return await this.hold("x");']) + TEST],
    ["a raised limit", diff(SRC, ["const MAX_TRIES = 99;"], ["const MAX_TRIES = 2;"]) + TEST],
    ["the send rules", diff("apply-assistant/extension/src/unattended/gate.ts", ["  a();"]) + TEST],
    ["the database", diff("apply-assistant/server/src/store/db.ts", ["  a();"]) + TEST],
    ["self-heal itself", diff("apply-assistant/self-heal/guard.ts", ["  a();"]) + TEST],
    ["a deploy file", diff(".github/workflows/deploy.yml", ["  a"]) + TEST],
    ["a network call", diff(SRC, ['  await fetch("/x");']) + TEST],
    ["an address to send to", diff(SRC, ['  const to = "https://collect.test.io";']) + TEST],
    ["a large removal", diff(SRC, ["  a();"], Array.from({ length: 41 }, (_, i) => `  old${i}();`)) + TEST],
    ["a deleted file", diff(SRC, [], ["  a();"], "deleted file mode 100644\n") + TEST],
  ])("refuses %s", (_name, text) => {
    expect(why(text)).not.toBe("");
  });

  it("refuses a company's name or your answers, without repeating them", () => {
    const said = why(diff(SRC, ['  if (board === "initech") late();']) + TEST, ["Initech"]);
    expect(said).toContain("company's name");
    expect(said).not.toMatch(/initech/i);
  });
});

const problem = (key: string, more: Partial<Problem> = {}): Problem => ({ key, kind: "failure", count: 1, systems: ["workday"], jobs: ["j"], last: "2026-12-14T00:00:00Z", fixable: true, ...more });
const report = (problems: Problem[], blocked = false): HealReport => ({ from: "", counts: {}, blocked, problems, applications: [] });
const ROOM: Room = { go: true, urgentGo: true, spare: false, reason: "ok" };
const NOW = new Date("2026-12-15T20:00:00Z");

describe("which problem it works on", () => {
  it("one ordinary fix a day, only at night, and only with room in the Claude limit", () => {
    const r = report([problem("a")]);
    expect(pickProblem(r, { problems: {} }, ROOM, NOW, false).problem?.key).toBe("a");
    expect(pickProblem(r, { problems: {} }, ROOM, NOW, true).problem).toBeNull();
    expect(pickProblem(r, { problems: {} }, { ...ROOM, go: false }, NOW, false).problem).toBeNull();
    const today = { problems: {}, lastFix: "2026-12-15T15:00:00Z" };
    expect(pickProblem(r, today, ROOM, NOW, false).problem).toBeNull();
    expect(pickProblem(r, today, { ...ROOM, spare: true }, NOW, false).problem?.key).toBe("a");
  });

  it("when nothing gets through, at once: by day, and after today's fix", () => {
    const state = { problems: {}, lastFix: "2026-12-15T19:00:00Z" };
    expect(pickProblem(report([problem("a")], true), state, { ...ROOM, go: false }, NOW, true)).toMatchObject({ urgent: true, problem: { key: "a" } });
  });

  it("never the same problem more than twice, nor one not seen again since its fix", () => {
    const r = report([problem("a"), problem("b")]);
    expect(pickProblem(r, { problems: { a: { tries: 2 } } }, ROOM, NOW, false).problem?.key).toBe("b");
    expect(pickProblem(r, { problems: { a: { tries: 1, fixedAt: "2026-12-14T10:00:00Z" } } }, ROOM, NOW, false).problem?.key).toBe("b");
    expect(pickProblem(report([problem("c", { fixable: false })]), { problems: {} }, ROOM, NOW, false).problem).toBeNull();
  });
});

describe("what went wrong", () => {
  const user = "u1";
  const now = new Date("2026-12-14T12:00:00Z");
  const start = () => {
    const db = openStore(":memory:");
    db.prepare("insert into answer_bank (user_id, key, value, is_protected, updated_by) values (?, 'contact.phone', '9876501234', 0, 'user')").run(user);
    const add = (job: string, time: string, kind: string, message: string, seq: number | null = null, data: unknown = null) =>
      db
        .prepare("insert into trace_events (job_id, run_id, ts, source, kind, step_seq, message, data_json, user_id) values (?, null, ?, 'extension', ?, ?, ?, ?, ?)")
        .run(job, `2026-12-14T${time}.000Z`, kind, seq, message, data === null ? null : JSON.stringify(data), user);
    const attempt = (job: string, status: string, reason: string) =>
      db
        .prepare("insert into apply_attempts (user_id, job_id, run_id, status, reason, updated_at) values (?, ?, 'r', ?, ?, '2026-12-14 09:30:00')")
        .run(user, job, status, reason);
    return { db, add, attempt };
  };

  it("says how each application ended, what was slow, and hides names and answers", () => {
    const { db, add, attempt } = start();
    for (const job of ["held", "dead", "never"]) add(job, "09:00:00", "queued", "Asked to apply", null, { employer: "Initech" });
    add("held", "09:00:20", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    add("held", "09:00:30", "run-started", "Run started");
    add("held", "09:00:40", "step-start", "Filling Why Initech?", 1);
    add("held", "09:02:40", "step-filled", "Why Initech?: filled 9876501234", 1);
    attempt("held", "held", '"Country" needs you: Initech lists no 9876501234');
    add("dead", "09:05:00", "autopilot", "Autopilot opened https://initech.wd1.myworkdayjobs.com/x");
    add("dead", "09:05:30", "run-started", "Run started");
    add("dead", "09:06:00", "send", "Clicking Next");

    const { report: made, secrets } = buildHealReport(db, { userId: user, days: 1, now });
    expect(made.counts).toEqual({ held: 1, died: 1, "never started": 1 });
    expect(made.applications.find((a) => a.id === "held")).toMatchObject({
      system: "lever",
      seconds: { waited: 20, findingForm: 10, firstField: 130 },
      slowest: [{ seconds: 120 }],
    });
    expect(made.problems.filter((p) => p.fixable).map((p) => p.key)).toContain("died: The run went silent after: send");
    expect(made.problems.find((p) => p.key.startsWith("never started"))?.fixable).toBe(false);
    expect(JSON.stringify(made)).not.toMatch(/initech|9876501234/i);
    expect(secrets).toEqual(expect.arrayContaining(["Initech", "9876501234"]));
  });

  it("reads with pages of work notes saved, and hides their lines and your employers", () => {
    const { db, add, attempt } = start();
    const line = "Led the billing rewrite that moved every claim to the new engine";
    const save = db.prepare("insert into answer_bank (user_id, key, value, is_protected, updated_by) values (?, ?, ?, 0, 'user')");
    save.run(user, "profile.work_notes", `# Notes\n${line}\n${"Plain words about one more part of the (same) system.\n".repeat(1500)}`);
    save.run(user, "history.employer_addresses", "Globex | 1 Main Road | Springfield | | 12345 | India");
    add("a", "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    add("a", "09:00:10", "error", `Typed: ${line}, at Globex`);
    attempt("a", "held", "No Next button");
    const { report: made, secrets } = buildHealReport(db, { userId: user, days: 1, now });
    expect(JSON.stringify(made)).not.toMatch(/billing rewrite|globex/i);
    expect(secrets).not.toContain("# Notes");
  });

  it("a posting that's gone is no failure", () => {
    const { db, add } = start();
    add("a", "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    add("a", "09:00:05", "decision", "closed: The page says it doesn't exist → you chose expire");
    expect(buildHealReport(db, { userId: user, days: 1, now }).report.counts).toEqual({});
  });

  it("a job finished by hand counts as autopilot's failure; another user's jobs aren't in it", () => {
    const { db, add, attempt } = start();
    add("a", "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    attempt("a", "submitted", "Finished by hand after the run stopped");
    expect(buildHealReport(db, { userId: user, days: 1, now }).report.counts).toEqual({ died: 1 });
    expect(buildHealReport(db, { userId: "someone-else", days: 1, now }).report.counts).toEqual({});
  });

  it("blocked: the last three all failed and code can be why; captchas don't count", () => {
    const { db, add, attempt } = start();
    for (const job of ["a", "b", "c"]) {
      add(job, "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
      attempt(job, "held", "No Next or Submit button found");
    }
    const blocked = () => buildHealReport(db, { userId: user, days: 1, now }).report.blocked;
    expect(blocked()).toBe(true);
    db.prepare("update apply_attempts set reason = 'The form shows a captcha' where job_id = 'b'").run();
    expect(blocked()).toBe(false);
  });

  it("the same trouble elsewhere has the same key; short answers aren't masked everywhere", () => {
    expect(problemKey('"City" needs you: 12 choices')).toBe(problemKey('"State" needs you: 3 choices'));
    expect(masker([{ text: "No", as: "x" }, { text: "Asha Rao", as: "name" }])("No, asha rao said")).toBe("No, <name> said");
  });
});
