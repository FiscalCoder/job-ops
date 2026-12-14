import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseDiff, refusals } from "../../self-heal/guard.js";
import { claudeArgs, HELPERS, LAB_TOOL, LEAD_MODEL } from "../../self-heal/helpers.js";
import { pickProblem, type Room } from "../../self-heal/pick.js";
import { answer, runInLab, shortened } from "../../self-heal/lab.js";
import { openStore } from "../src/store/db.js";
import { writeEvidence } from "../src/tools/heal-evidence.js";
import { buildHealReport, type HealReport, masker, type Problem, problemKey, problemPages } from "../src/tools/heal-report.js";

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

describe("the lab", () => {
  const ask = async () => ({ text: "exit 0\nok", image: "aW1n" });
  const call = (args: object) => answer({ id: 1, method: "tools/call", params: { name: "run", arguments: args } }, ask);

  it("is the only place Claude can run something, and the helpers can't", () => {
    expect(claudeArgs()).toContain(LAB_TOOL);
    expect(claudeArgs().filter((a) => a.startsWith("mcp__"))).toEqual([LAB_TOOL]);
    expect(Object.values(HELPERS).flatMap((h) => [...h.tools] as string[])).not.toContain(LAB_TOOL);
  });

  it("speaks Claude's tool protocol: its tool, a result with a picture, and errors it can read", async () => {
    expect(await answer({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, ask)).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    expect(await answer({ method: "notifications/initialized" }, ask)).toBeNull();
    expect(await answer({ id: 2, method: "tools/list" }, ask)).toMatchObject({ result: { tools: [{ name: "run" }] } });
    expect(await call({ command: "ls" })).toMatchObject({ result: { content: [{ text: "exit 0\nok" }, { type: "image", data: "aW1n" }] } });
    expect(await call({})).toMatchObject({ result: { isError: true } });
    const gone = await answer({ id: 3, method: "tools/call", params: { name: "run", arguments: { command: "ls" } } }, async () => Promise.reject(new Error("gone")));
    expect(gone).toMatchObject({ result: { isError: true } });
  });

  it("long output keeps its start and end, and says where the rest is", () => {
    const text = shortened(`first error${"x".repeat(50_000)}total`, "/tmp/run-1.log");
    expect(text.length).toBeLessThan(25_000);
    expect(text).toMatch(/^first error[\s\S]*\/tmp\/run-1\.log[\s\S]*total$/);
  });

  // The lab is a Linux container.
  it.skipIf(process.platform === "win32")("runs on a copy of the code as it is now, and never writes back", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "heal-lab-"));
    try {
      const [work, tools] = [path.join(dir, "work"), path.join(dir, "tools")];
      for (const root of [work, tools]) mkdirSync(path.join(root, "apply-assistant/extension"), { recursive: true });
      mkdirSync(path.join(work, "apply-assistant/server/src"), { recursive: true });
      const file = path.join(work, "apply-assistant/server/src/a.ts");
      writeFileSync(file, "one");
      const run = (command: string) => runInLab({ command }, work, tools, dir);
      expect((await run("cat server/src/a.ts; echo changed > server/src/a.ts; exit 3")).text).toBe("exit 3\none");
      expect(readFileSync(file, "utf8")).toBe("one");
      writeFileSync(file, "two");
      expect((await run("cat server/src/a.ts; echo $SECRET_LOGIN")).text).toBe("exit 0\ntwo\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("a slow field comes with what happened during it and the page as it was then, not what you did by hand after", () => {
    const { db, add, attempt } = start();
    add("a", "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    add("a", "09:00:01", "run-started", "Run started");
    add("a", "09:00:02", "step-start", "Filling Select", 24);
    add("a", "09:00:22", "stall", "Still filling Select after 20s", 24);
    add("a", "09:01:12", "step-filled", 'Select: set to "+91"', 24);
    add("a", "09:30:00", "held", "Held, nothing sent: The form shows a captcha");
    for (let i = 0; i < 30; i++) add("a", `09:50:${10 + i}`, "manual-step", "You filled a field");
    attempt("a", "held", "The form shows a captcha");
    const dir = mkdtempSync(path.join(tmpdir(), "heal-pages-"));
    try {
      const page = (id: string, time: string, reason: string) => {
        writeFileSync(path.join(dir, `${id}.gz`), gzipSync(`<p>${id}</p>`));
        db.prepare("insert into trace_snapshots (id, job_id, kind, reason, url, bytes, file, created_at, user_id) values (?, 'a', 'dom', ?, '', 1, ?, ?, ?)").run(id, reason, `${id}.gz`, `2026-12-14T${time}.000Z`, user);
      };
      page("stalled", "09:00:22", "stall at step 24");
      page("captcha", "09:30:00", "held");
      page("by-hand", "09:51:00", "manual page");
      const { report: made, secrets } = buildHealReport(db, { userId: user, days: 1, now });
      expect(made.applications[0]?.slowest[0]).toMatchObject({ seconds: 70, step: 24, claude: 0, how: [/Filling/, /stall/, /\+91/].map((m) => expect.stringMatching(m)) });
      expect(made.applications[0]?.lastEvents.at(-1)).toContain("Held, nothing sent");
      expect(problemPages(db, dir, { report: made, secrets, userId: user })).toMatchObject({ "slow field on lever: Select": "<p>stalled</p>" });
      db.prepare("update apply_attempts set reason = 'No Next button'").run();
      const failed = buildHealReport(db, { userId: user, days: 1, now });
      expect(problemPages(db, dir, { ...failed, userId: user })["held: No Next button"]).toBe("<p>captcha</p>");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the recordings hold every field's time and every page, masked; another user's aren't in them", () => {
    const { db, add, attempt } = start();
    add("a", "09:00:00", "autopilot", "Autopilot opened https://jobs.lever.co/initech/1");
    add("a", "09:00:02", "step-start", "Filling Phone", 2);
    add("a", "09:00:22", "step-filled", "Phone: filled 9876501234", 2, { value: "9876501234" });
    attempt("a", "held", "No Next button");
    db.prepare("insert into trace_events (job_id, ts, source, kind, message, user_id) values ('b', '2026-12-14T09:00:00.000Z', 'extension', 'autopilot', 'Theirs', 'u2')").run();
    const dir = mkdtempSync(path.join(tmpdir(), "heal-evidence-"));
    try {
      writeFileSync(path.join(dir, "p.gz"), gzipSync("<script>x</script><input value='9876501234'>"));
      db.prepare("insert into trace_snapshots (id, job_id, kind, reason, url, bytes, file, created_at, user_id) values ('p', 'a', 'dom', 'stall at step 2', '', 1, 'p.gz', '2026-12-14T09:00:21.000Z', ?)").run(user);
      const out = path.join(dir, "out");
      writeEvidence(db, { userId: user, days: 1, now, traces: dir, out, log: "GET /initech 9876501234" });
      const text = (name: string) => readFileSync(path.join(out, name), "utf8");
      expect(text("steps.tsv").split("\n")[1]).toBe("a\tlever\t2026-12-14T09:00:02.000Z\t20.0\t0.0\tfilled\tPhone\tPhone: filled <contact.phone>");
      expect(readdirSync(path.join(out, "pages/a"))).toEqual(["090021-stall-at-step-2.html"]);
      const all = ["README.md", "report.json", "events.jsonl", "claude-calls.tsv", "server.log", "pages/a/090021-stall-at-step-2.html"].map(text).join("\n");
      expect(all).not.toMatch(/9876501234|initech|Theirs|<script>/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
