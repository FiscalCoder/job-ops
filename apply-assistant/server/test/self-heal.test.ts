import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseDiff, refusals } from "../../self-heal/guard.js";
import { claudeArgs, HELPERS, LAB_TOOL, LEAD_MODEL, MAX_TURNS, usageLine } from "../../self-heal/helpers.js";
import { DECISION_CHARS, decisionEnd, decisionStart, issuesPage, mergeIssues, noticedIn, withoutOldest } from "../../self-heal/notebook.js";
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

  it("stops a round going in circles, and a refused fix goes on in the same conversation", () => {
    const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
    expect(after(claudeArgs(), "--max-turns")).toBe(String(MAX_TURNS));
    expect(claudeArgs()).not.toContain("--resume");
    const on = claudeArgs(LEAD_MODEL, "0b6f1c2e-session");
    expect(after(on, "--resume")).toBe("0b6f1c2e-session");
    expect(after(on, "--model")).toBe(LEAD_MODEL);
  });

  it("says what each round used, per model", () => {
    const line = usageLine({
      num_turns: 31,
      total_cost_usd: 3.456,
      modelUsage: {
        "claude-opus-5-5": { inputTokens: 20_000, cacheReadInputTokens: 1_800_000, cacheCreationInputTokens: 180_000, outputTokens: 42_000 },
        "claude-haiku-5-5": { inputTokens: 9_000, outputTokens: 1_000 },
      },
    });
    expect(line).toBe("31 turns; claude-opus-5-5 2.0M read (1.8M of it cached), 42k written; claude-haiku-5-5 9k read (0k of it cached), 1k written; $3.46 at API prices");
    expect(usageLine({})).toBe("? turns; no use reported; $0.00 at API prices");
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

  it("lets auto-apply's steps after an application be fixed, never which job, how many, or its login", () => {
    expect(why(diff("apply-assistant/auto-apply/tasks.ts", ["  await waitForTasks();"]) + TEST)).toBe("");
    expect(why(diff("apply-assistant/auto-apply/pick.ts", ["  a();"]) + TEST)).not.toBe("");
    expect(why(diff("apply-assistant/auto-apply/token.ts", ["  a();"]) + TEST)).not.toBe("");
    expect(why(diff("apply-assistant/auto-apply/auto-apply.sh", ["  a"]) + TEST)).not.toBe("");
  });

  it("refuses a company's name or your answers, without repeating them", () => {
    const said = why(diff(SRC, ['  if (board === "initech") late();']) + TEST, ["Initech"]);
    expect(said).toContain("company's name");
    expect(said).not.toMatch(/initech/i);
  });

  it("shows which line holds it, with the private text hidden", () => {
    const said = why(diff(SRC, ["  ok();", '  if (board === "Initech Careers") late();']) + TEST, ["initech"]);
    expect(said).toContain('if (board === "⟪private⟫ Careers") late();');
    expect(said).not.toContain("ok();");
  });
});

const problem = (key: string, more: Partial<Problem> = {}): Problem => ({ key, kind: "failure", count: 1, systems: ["workday"], jobs: ["j"], last: "2026-12-14T00:00:00Z", fixable: true, ...more });
const report = (problems: Problem[], blocked = false): HealReport => ({ from: "", counts: {}, blocked, problems, applications: [] });
const ROOM: Room = { go: true, urgentGo: true, fair: true, reason: "ok" };
const NOW = new Date("2026-12-15T20:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

describe("which problem it works on", () => {
  it("past the third round in 24 hours only with Claude to spare; behind the week's pace, up to twenty", () => {
    const r = report([problem("a")]);
    const after = (n: number) => ({ problems: {}, rounds: [ago(30), ...Array.from({ length: n }, (_, i) => ago((i + 1) / 2))] });
    const picked = (n: number, room: Partial<Room>) => pickProblem(r, after(n), { ...ROOM, ...room }, NOW).problem?.key ?? null;
    expect(picked(0, {})).toBe("a");
    expect(picked(2, { go: false })).toBe("a");
    expect(picked(3, { go: false })).toBeNull();
    expect(picked(0, { go: false, fair: false })).toBeNull();
    expect(picked(19, {})).toBe("a");
    expect(picked(20, {})).toBeNull();
  });

  it("when nothing gets through, at once, also after the day's rounds", () => {
    const state = { problems: {}, rounds: Array.from({ length: 6 }, (_, i) => ago(i + 1)) };
    const blocked = { ...report([problem("a")], true), blocking: ["j"] };
    expect(pickProblem(blocked, state, { ...ROOM, go: false }, NOW)).toMatchObject({ urgent: true, problem: { key: "a" } });
  });

  it("when nothing gets through, urgent only for the issue holding the latest applications", () => {
    const state = { problems: {}, rounds: Array.from({ length: 3 }, (_, i) => ago(i + 1)) };
    const r = { ...report([problem("other", { jobs: ["old"] }), problem("cause", { jobs: ["x"] })], true), blocking: ["x", "y", "z"] };
    expect(pickProblem(r, state, { ...ROOM, go: false }, NOW)).toMatchObject({ urgent: true, problem: { key: "cause" } });
    // What holds them can't be fixed by code (or was tried twice): no urgent round on something else.
    const notOpen = { problems: { cause: { tries: 2 } }, rounds: state.rounds };
    expect(pickProblem(r, notOpen, { ...ROOM, go: false }, NOW).problem).toBeNull();
  });

  it("never the same problem more than twice, nor one not seen again since its fix", () => {
    const r = report([problem("a"), problem("b")]);
    expect(pickProblem(r, { problems: { a: { tries: 2 } } }, ROOM, NOW).problem?.key).toBe("b");
    expect(pickProblem(r, { problems: { a: { tries: 1, fixedAt: "2026-12-14T10:00:00Z" } } }, ROOM, NOW).problem?.key).toBe("b");
    expect(pickProblem(report([problem("c", { fixable: false })]), { problems: {} }, ROOM, NOW).problem).toBeNull();
  });

  it("a field that's only slow waits until it's common", () => {
    const slow = (jobs: string[]) => pickProblem(report([problem("s", { kind: "slow", jobs })]), { problems: {} }, ROOM, NOW).problem?.key;
    expect(slow(["a", "b"])).toBeUndefined();
    expect(slow(["a", "b", "c"])).toBe("s");
  });

  it("a job retried after its fix and held again for something else: that next, first, until it's been worked on three times", () => {
    const follow = { jobs: ["j1"], key: "a", since: "2026-12-15T10:00:00Z", rounds: 1 };
    const r = report([problem("big", { jobs: ["x", "y", "z"] }), problem("a", { jobs: ["j1"] }), problem("b", { jobs: ["j1"], last: "2026-12-15T11:00:00Z" })]);
    expect(pickProblem(r, { problems: {} }, { ...ROOM, go: false }, NOW, follow)).toMatchObject({ follow: true, problem: { key: "b" } });
    expect(pickProblem(r, { problems: {} }, ROOM, NOW, { ...follow, rounds: 3 }).problem?.key).toBe("big");
    expect(pickProblem(r, { problems: {} }, ROOM, NOW, { ...follow, since: "2026-12-15T12:00:00Z" }).problem?.key).toBe("big");
    expect(pickProblem(r, { problems: { b: { tries: 2 } } }, ROOM, NOW, follow).problem?.key).toBe("big");
    expect(pickProblem(r, { problems: {} }, { ...ROOM, go: false, fair: false }, NOW, follow).problem).toBeNull();
  });
});

describe("following a fixed job", () => {
  it("the fixed job goes first; held again: worked on next; sent: done with it. Run the way the server runs it", () => {
    const io = mkdtempSync(path.join(tmpdir(), "heal-io-"));
    for (const dir of ["private", "out"]) mkdirSync(path.join(io, dir));
    const put = (file: string, data: unknown) => writeFileSync(path.join(io, file), typeof data === "string" ? data : JSON.stringify(data));
    const log = path.join(io, "private", "applied.jsonl");
    const step = (name: string) => spawnSync(process.execPath, ["--no-warnings", "self-heal/heal.ts", name], { encoding: "utf8", env: { ...process.env, HEAL_IO: io, HEAL_AUTO_LOG: log } });
    const tried = (jobId: string, outcome: string, reason = "") => JSON.stringify({ at: new Date(Date.now() + 60_000).toISOString(), jobId, employer: "Acme", title: "Engineer", system: "greenhouse", outcome, reason });
    put("private/input.json", { report: report([problem("a", { jobs: ["j1", "j2"] })]), pages: {}, secrets: [] });
    put("private/room.json", ROOM);
    expect(step("pick").status).toBe(0);
    expect(step("follow").stdout.trim().split("\n")).toEqual(["j1", "j2"]);
    expect(step("retried").status).toBe(10);
    put("private/applied.jsonl", `${tried("other", "held", "x")}\n${tried("j2", "offline")}\n`);
    expect(step("retried").status).toBe(10);
    put("private/applied.jsonl", `${tried("j2", "held", "No Next or Submit button found")}\n`);
    expect(step("retried").status).toBe(20);
    expect(readFileSync(path.join(io, "private", "DECISIONS.md"), "utf8")).toMatch(/retried after the fix \(Acme\)\n- Ended: held: No Next or Submit button found/);
    put("private/applied.jsonl", `${tried("j1", "submitted")}\n`);
    expect(step("retried").status).toBe(0);
    expect(readdirSync(path.join(io, "private"))).not.toContain("follow.json");
    rmSync(io, { recursive: true, force: true });
  });
});

describe("what it writes down", () => {
  it("a whole round's notes, run the way the server runs it: plain Node, no build", () => {
    const io = mkdtempSync(path.join(tmpdir(), "heal-io-"));
    for (const dir of ["private", "out"]) mkdirSync(path.join(io, dir));
    const put = (file: string, data: unknown) => writeFileSync(path.join(io, file), typeof data === "string" ? data : JSON.stringify(data));
    const round = (...step: string[]) => spawnSync(process.execPath, ["--no-warnings", "self-heal/heal.ts", ...step], { encoding: "utf8", env: { ...process.env, HEAL_IO: io } });
    put("private/input.json", { report: report([problem("a"), problem("b")]), pages: {}, secrets: [] });
    put("private/room.json", ROOM);
    expect(round("pick")).toMatchObject({ status: 0 });
    put("out/reply.txt", REPLY);
    expect(round("days").stdout.trim()).toMatch(/^\d+$/);
    expect(round("state", "fixed").status).toBe(0);
    expect(round("ended", "Live").status).toBe(0);
    const text = (file: string) => readFileSync(path.join(io, "private", file), "utf8");
    expect(text("DECISIONS.md")).toMatch(/: a\n[\s\S]*Cause: the list opens late[\s\S]*Ended: Live/);
    expect(text("ISSUES.md")).toMatch(/Open[^\n]*\(2\)[\s\S]*\*\*b\*\*[\s\S]*noticed: a second upload box[\s\S]*Fixed[^\n]*\(1\)[\s\S]*\*\*a\*\*/);
    rmSync(io, { recursive: true, force: true });
  });

  const REPLY = "Done.\n- `CAUSE:` the list opens late\n**DECISION:** a longer wait was the other way; this helps every list\nFIX: it waits for the list\nPROOF: seen in the lab\nISSUE: a second upload box is skipped\nISSUE: a second upload box is skipped";

  it("an issue stays listed after the report's days, with every application it cost", () => {
    const first = mergeIssues([], report([problem("a", { jobs: ["1"] }), problem("gone")]));
    const later = mergeIssues(first, report([problem("a", { jobs: ["2"], last: "2026-12-15T00:00:00Z" })]));
    expect(later.map((i) => [i.key, i.jobs.length, i.first])).toEqual([["a", 2, "2026-12-14T00:00:00Z"], ["gone", 1, "2026-12-14T00:00:00Z"]]);
    const page = issuesPage(later, { problems: { gone: { tries: 1, fixedAt: "2026-12-14T10:00:00Z", note: REPLY } } }, NOW, "Asia/Kolkata");
    expect(page).toMatch(/Open[^\n]*\(1\)[\s\S]*\*\*a\*\*[\s\S]*2 application\(s\)/);
    expect(page).toMatch(/Fixed[^\n]*\(1\)[\s\S]*gone[\s\S]*Found: the list opens late/);
  });

  it("what Claude noticed on the way is kept once, and worked on when nothing else is open", () => {
    const seen = noticedIn(REPLY, [], NOW.toISOString());
    expect(seen.map((i) => i.key)).toEqual(["noticed: a second upload box is skipped"]);
    expect(noticedIn(REPLY, seen, NOW.toISOString())).toEqual([]);
    expect(pickProblem(report([problem("a"), ...seen]), { problems: {} }, ROOM, NOW).problem?.key).toBe("a");
    expect(pickProblem(report([problem("a", { fixable: false }), ...seen]), { problems: {} }, ROOM, NOW).problem?.key).toBe(seen[0]?.key);
  });

  it("each round: what was chosen and why, what was left, and how it ended", () => {
    const r = report([problem("a", { jobs: ["1", "2"] }), problem("b"), problem("c", { fixable: false })]);
    const start = decisionStart(pickProblem(r, { problems: {} }, ROOM, NOW), r, { problems: {} }, NOW, "Asia/Kolkata");
    expect(start).toMatch(/16 Dec, 01:30: a\n[\s\S]*cost the most applications \(2\)[\s\S]*Left for a later round: b[\s\S]*1 not for code/);
    const end = decisionEnd(REPLY, "Live. Jobs put back to apply again: 2", "");
    for (const part of ["Cause: the list opens late", "Decided: a longer wait", "Fix: it waits", "Proof: seen", "Also noticed, for later: a second", "Ended: Live"]) expect(end).toContain(part);
    expect(withoutOldest(`# t\n## old\n${"x".repeat(DECISION_CHARS)}\n## new\ny\n`)).toBe("\n## new\ny\n");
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
    expect(secrets).toEqual(expect.arrayContaining(["9876501234"]));
    // Company names may be in public fixes; the candidate's own answers may not.
    expect(secrets).not.toContain("Initech");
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
    expect([...(buildHealReport(db, { userId: user, days: 1, now }).report.blocking ?? [])].sort()).toEqual(["a", "b", "c"]);
    db.prepare("update apply_attempts set reason = 'The form shows a captcha' where job_id = 'b'").run();
    expect(blocked()).toBe(false);
    db.prepare("update apply_attempts set reason = 'No Next or Submit button found' where job_id = 'b'").run();
    db.prepare("update apply_attempts set reason = 'It leads to LinkedIn or a job board: not opened automatically' where job_id = 'c'").run();
    expect(blocked()).toBe(false);
  });

  it("the same trouble elsewhere has the same key; short answers aren't masked everywhere", () => {
    expect(problemKey('"City" needs you: 12 choices')).toBe(problemKey('"State" needs you: 3 choices'));
    expect(masker([{ text: "No", as: "x" }, { text: "Asha Rao", as: "name" }])("No, asha rao said")).toBe("No, <name> said");
  });
});
