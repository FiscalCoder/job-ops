import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HealReport } from "../server/src/tools/heal-report.ts";
import { parseDiff, PROTECTED_FILES, refusals } from "./guard.ts";
import { claudeArgs, usageLine } from "./helpers.ts";
import { labTool, MAX_MINUTES, serveLab } from "./lab.ts";
import { byCost, decisionEnd, decisionStart, type Issue, issuesPage, mergeIssues, noticedIn, recentRounds, withoutOldest } from "./notebook.ts";
import { type Follow, FOLLOW_ROUNDS, type HealState, pickProblem, type Room } from "./pick.ts";

/**
 * The steps of one self-heal, each in its own throwaway container (heal.sh):
 *   pick   choose the problem            agent  Claude edits a copy of the code
 *   guard  refuse what a fix may not do  check  the new test fails before, everything passes after
 *   lab    runs Claude's commands, sealed off (lab.ts); lab-tool is its other end, next to Claude
 *   note   the log and kept-fixes lines  state  remember the outcome
 *   ended  how the round ended, for DECISIONS.md and ISSUES.md (notebook.ts)
 * Folders: /io/private (report with private texts), /io/out (between steps), /base (the code as
 * published, read only), /work (Claude's copy).
 */

const IO = process.env.HEAL_IO ?? "/io";
const BASE = process.env.HEAL_BASE ?? "/base";
const WORK = process.env.HEAL_WORK ?? "/work";
const TOOLS = process.env.HEAL_TOOLS ?? "/app";
const out = (name: string) => path.join(IO, "out", name);
const read = <T,>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const readOr = <T,>(file: string, otherwise: T): T => (existsSync(file) ? read<T>(file) : otherwise);

interface Input {
  readonly report: HealReport;
  readonly pages: Readonly<Record<string, string | null>>;
  readonly secrets: readonly string[];
}
const input = () => read<Input>(path.join(IO, "private", "input.json"));
const STATE = path.join(IO, "private", "state.json");
const AGENT_MINUTES = 100;
const NOTE_CHARS = 4_000;
/** Claude itself failed (limit, connection): not a try at the problem. */
const NOT_REACHED = 3;
const TIME_ZONE = process.env.HEAL_TZ ?? "UTC";

/** Only on the server: /opt/self-heal/io/private. */
const ISSUES = path.join(IO, "private", "issues.json");
const savedState = () => readOr<HealState>(STATE, { problems: {} });
/** The jobs of the last live fix, followed until one is sent or FOLLOW_ROUNDS rounds worked on them. */
const FOLLOW = path.join(IO, "private", "follow.json");
/** auto-apply's log, read only (heal.sh). */
const APPLIED_LOG = process.env.HEAL_AUTO_LOG ?? "/auto/log.jsonl";
const FOLLOW_DAYS = 3;

function saveIssues(issues: readonly Issue[]): void {
  writeFileSync(ISSUES, JSON.stringify(issues, null, 1));
  writeFileSync(path.join(IO, "private", "ISSUES.md"), issuesPage(issues, savedState(), new Date(), TIME_ZONE));
}

function writeDecision(text: string): void {
  const file = path.join(IO, "private", "DECISIONS.md");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "# What self-heal decided, newest last\n";
  writeFileSync(file, withoutOldest(before + text));
}

function pick(): number {
  const { report: seen, pages } = input();
  // What the server's watch found to be the code's fault (keeper/diagnose.py) goes first.
  const found = readOr<{ at: string; key: string; text: string } | null>(path.join(IO, "private", "from-keeper.json"), null);
  const issues = mergeIssues(readOr<Issue[]>(ISSUES, []), seen);
  saveIssues(issues);
  // Open ones from before the report's days, and what Claude noticed on the way, come after today's.
  const now = new Set(seen.problems.map((p) => p.key));
  const older = issues.filter((i) => !now.has(i.key)).sort(byCost);
  const report: HealReport = {
    ...seen,
    problems: [...(found ? [{ key: found.key, kind: "failure" as const, count: 1, systems: [], jobs: [], last: found.at, fixable: true }] : []), ...seen.problems, ...older],
  };
  const room = read<Room>(path.join(IO, "private", "room.json"));
  const state = savedState();
  const follow = readOr<Follow | null>(FOLLOW, null);
  // Older than the report, or followed as far as it goes: the ordinary rounds take it from here.
  if (follow && (follow.rounds >= FOLLOW_ROUNDS || Date.parse(follow.since) < Date.now() - FOLLOW_DAYS * 86_400_000)) rmSync(FOLLOW);
  const choice = pickProblem(report, state, room, new Date(), existsSync(FOLLOW) ? follow : null);
  console.log(choice.why);
  writeDecision(decisionStart(choice, report, state, new Date(), TIME_ZONE));
  if (!choice.problem) return 10;
  const jobs = new Set(choice.problem.jobs);
  const applications = report.applications.filter((a) => jobs.has(a.id)).slice(0, 4);
  const page = pages[choice.problem.key] ?? "(no snapshot)";
  writeFileSync(out("problem.json"), JSON.stringify({ ...choice, counts: report.counts, applications, page, earlier: [found?.key === choice.problem.key ? `The server's watch says: ${found.text}` : "", state.problems[choice.problem.key]?.note ?? ""].filter(Boolean).join("\n\n") }));
  return 0;
}

/** Where the problem's own page and applications go (heal.sh): read as files, not carried in every turn. */
const BRIEF = "problem";

/** The failed page and its applications, into /evidence/problem for Claude to search. */
function brief(): number {
  const { applications, page } = read<{ applications: unknown; page: string }>(out("problem.json"));
  const folder = path.join(IO, "evidence", BRIEF);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "page.html"), page);
  writeFileSync(path.join(folder, "applications.json"), JSON.stringify(applications, null, 1));
  return 0;
}

function agent(): number {
  const { problem, counts, earlier } = read<Record<string, unknown>>(out("problem.json"));
  const failures = existsSync(out("failures.txt")) ? readFileSync(out("failures.txt"), "utf8") : "";
  const refused = failures ? `Your change so far is in the files. It was refused; fix exactly this, or undo it:\n<refused>\n${failures}\n</refused>` : "";
  // A refused fix goes on in the same conversation: what Claude found is still there.
  const earlierRun = failures && existsSync(out("session.txt")) ? readFileSync(out("session.txt"), "utf8").trim() : "";
  if (earlierRun) {
    const on = runClaude(refused, earlierRun);
    if (on !== NOT_REACHED) return on;
    console.log("The earlier conversation couldn't go on: starting again");
  }
  return runClaude([
    readFileSync(new URL("./prompt.md", import.meta.url), "utf8"),
    `Files in apply-assistant/ a fix may not change (patterns); put the fix where they're used instead:\n${PROTECTED_FILES}`,
    `<evidence>\n<problem>${JSON.stringify(problem)}</problem>\n<outcomes>${JSON.stringify(counts)}</outcomes>\n</evidence>`,
    `This problem's own page as saved when it stopped is /evidence/${BRIEF}/page.html, and its applications (their steps and events) are /evidence/${BRIEF}/applications.json: search them, they're large.`,
    earlier ? `What was found earlier about this problem (check it yourself):\n<earlier>\n${earlier}\n</earlier>` : "",
    existsSync(out("looked.txt"))
      ? `Auto-apply's browser opened the latest of these emails' links just now (a look run, job ${readFileSync(out("looked.txt"), "utf8").trim()}): it filled and went through every step and stopped before the final Submit. Its events (ending "Look run: stopped before …") and saved pages are in /evidence with that job's.`
      : "",
    refused,
  ].join("\n\n"));
}

function runClaude(prompt: string, resume?: string): number {
  const run = spawnSync(
    "claude",
    claudeArgs(process.env.HEAL_MODEL, resume),
    // Helpers are waited for: a background one could outlive the answer.
    { cwd: WORK, input: prompt, encoding: "utf8", env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", MCP_TOOL_TIMEOUT: String((MAX_MINUTES + 5) * 60_000) }, timeout: AGENT_MINUTES * 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) {
    console.log(`Claude stopped: ${(run.stderr || run.stdout || String(run.error)).slice(0, 400)}`);
    return NOT_REACHED;
  }
  const reply = JSON.parse(run.stdout) as Parameters<typeof usageLine>[0] & { result?: string; is_error?: boolean; session_id?: string };
  writeFileSync(out("reply.txt"), reply.result ?? "");
  if (reply.session_id) writeFileSync(out("session.txt"), reply.session_id);
  const used = usageLine(reply);
  appendFileSync(out("usage.txt"), `${used}\n`);
  console.log(`Claude finished: ${used}`);
  return reply.is_error ? NOT_REACHED : 0;
}

function refuse(why: string): number {
  writeFileSync(out("failures.txt"), why.slice(-12_000));
  console.log(why.slice(0, 1_500));
  return 1;
}

/** Private texts without everyday words the public code already has ("Python", "India"). */
function notPublicYet(secrets: readonly string[]): string[] {
  const folder = path.join(BASE, "apply-assistant");
  const code = (readdirSync(folder, { recursive: true }) as string[])
    .filter((f) => /\.(ts|mjs)$/.test(f) && !f.includes("node_modules"))
    .map((f) => readFileSync(path.join(folder, f), "utf8"))
    .join("\n")
    .toLowerCase();
  return secrets.filter((s) => !code.includes(s.toLowerCase()));
}

/** Makes the patch and refuses what a fix may not do. Nothing Claude wrote has run yet. */
function guard(): number {
  rmSync(out("failures.txt"), { force: true });
  const diff = spawnSync(
    "git",
    ["diff", "--no-index", "--no-renames", "--no-color", "--no-ext-diff", "--unified=0", "--", "base", "work"],
    { cwd: path.dirname(BASE), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ).stdout.replace(/^(diff --git |--- |\+\+\+ ).*$/gm, (line) => line.replace(/\b([ab])\/(base|work)\//g, "$1/"));
  if (!diff.trim()) return refuse("Nothing was changed");
  const why = refusals(parseDiff(diff), notPublicYet(input().secrets));
  if (why.length) return refuse(why.join("\n"));
  writeFileSync(out("fix.patch"), diff);
  return 0;
}

const run = (label: string, cwd: string, command: string, args: string[], minutes = 15) => {
  const done = spawnSync(command, args, { cwd, encoding: "utf8", timeout: minutes * 60_000, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: "/tmp", CI: "1", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } });
  console.log(`${done.status === 0 ? "ok  " : "FAIL"} ${label}`);
  return { ok: done.status === 0, log: `${label}\n${done.stdout}\n${done.stderr}` };
};

function copyCode(to: string): void {
  cpSync(BASE, to, { recursive: true, filter: (from) => !/[\\/](\.git|node_modules|\.output|docs-site)$/.test(from) });
}

/** The new test fails on today's code; with the fix every test, type and simulated site passes. */
function check(): number {
  const patch = out("fix.patch");
  const changes = parseDiff(readFileSync(patch, "utf8"));
  const old = "/tmp/old";
  copyCode(old);
  for (const dir of ["apply-assistant/node_modules", "apply-assistant/extension/node_modules"]) symlinkSync(path.join(TOOLS, dir), path.join(old, dir));
  copyCode(TOOLS);
  execFileSync("git", ["apply", "--unidiff-zero", patch], { cwd: TOOLS });
  const newTests = changes.filter((c) => /\/test\/.+\.test\.ts$/.test(c.path)).map((c) => c.path);
  const failsBefore = newTests.some((file) => {
    cpSync(path.join(TOOLS, file), path.join(old, file));
    const part = file.startsWith("apply-assistant/extension/") ? "apply-assistant/extension" : "apply-assistant";
    return !run(`(before the fix) ${file}`, path.join(old, part), "npx", ["vitest", "run", path.relative(part, file)]).ok;
  });
  if (!failsBefore) return refuse("The new test already passes without the fix, so it doesn't show the problem");
  const server = path.join(TOOLS, "apply-assistant");
  const extension = path.join(server, "extension");
  const steps: [string, string, string[]][] = [
    ["server types", server, ["tsc", "-p", "tsconfig.json"]],
    ["auto-apply types", path.join(server, "auto-apply"), ["tsc", "--noEmit", "-p", "."]],
    ["extension setup", extension, ["wxt", "prepare"]],
    ["extension types", extension, ["tsc", "--noEmit"]],
    ["server tests", server, ["vitest", "run", "--exclude", "server/test/contract/**"]],
    ["extension tests", extension, ["vitest", "run"]],
    ["extension build", extension, ["wxt", "build"]],
  ];
  for (const [label, cwd, args] of steps) {
    const { ok, log } = run(label, cwd, "npx", args);
    if (!ok) return refuse(log);
  }
  for (const site of ["generic", "workday", "smartrecruiters", "wizard", "operate", "zoho", "keka", "signin", "handoff", "autopilot", "unattended"]) {
    const go = () => run(`simulated site: ${site}`, extension, "node", [`e2e/${site}.e2e.mjs`], 25);
    // A slow server can trip a wait once; twice is a real failure.
    const first = go();
    const { ok, log } = first.ok ? first : go();
    if (!ok) return refuse(log);
  }
  return 0;
}

const clean = (text: string, secrets: readonly string[]) =>
  secrets.reduce((t, s) => t.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "…"), text).replace(/\s+/g, " ").trim().slice(0, 300);

/** Lines for SELF_HEAL_LOG.md and KEPT_FIXES.md, without private texts. */
function note(): number {
  const { secrets } = input();
  const { problem } = read<{ problem: { key: string } }>(out("problem.json"));
  const reply = readFileSync(out("reply.txt"), "utf8");
  const line = (name: string) => clean(new RegExp(`${name}:\\W*\\s*(.+)`).exec(reply)?.[1] ?? "(not said)", secrets);
  const changes = parseDiff(readFileSync(out("fix.patch"), "utf8"));
  const titles = changes.flatMap((c) =>
    c.added.flatMap((l) => {
      const title = /\b(?:it|test)\(\s*(["'`])(.+?)\1/.exec(l)?.[2];
      return title && /\.test\.ts$/.test(c.path) ? [`- ${line("FIX")} | ${c.path.replace("apply-assistant/", "")} | ${title}`] : [];
    }),
  );
  mkdirSync(out("note"), { recursive: true });
  writeFileSync(
    out("note/log.md"),
    `\n## ${new Date().toISOString().slice(0, 10)}\n- Problem: ${clean(problem.key, secrets)}\n- Cause: ${line("CAUSE")}\n- Fix: ${line("FIX")}\n- Files: ${changes.map((c) => `\`${c.path}\``).join(", ")}\n`,
  );
  writeFileSync(out("note/kept.md"), titles.map((t) => `${t}\n`).join(""));
  writeFileSync(out("note/subject.txt"), `fix(apply-assistant): self-heal: ${line("FIX")}`.slice(0, 100));
  return 0;
}

/** `fixed` or `failed`: never the same problem more than twice. */
function remember(outcome: string | undefined): number {
  const { problem } = read<{ problem: { key: string } }>(out("problem.json"));
  const state = readOr<HealState>(STATE, { problems: {} });
  const now = new Date().toISOString();
  // Claude saw no code to change: only the problem happening again is worth another look.
  const settled = outcome === "fixed" || (existsSync(out("failures.txt")) && readFileSync(out("failures.txt"), "utf8").startsWith("Nothing was changed"));
  const tries = (state.problems[problem.key]?.tries ?? 0) + 1;
  const found = existsSync(out("reply.txt")) ? readFileSync(out("reply.txt"), "utf8").slice(-NOTE_CHARS) : "";
  const next: HealState = {
    problems: { ...state.problems, [problem.key]: { tries, ...(settled ? { fixedAt: now } : {}), ...(found ? { note: found } : {}) } },
    lastFix: now,
    rounds: recentRounds(state, new Date(now)),
  };
  writeFileSync(STATE, JSON.stringify(next, null, 1));
  appendFileSync(path.join(IO, "private", "history.log"), `${now} ${outcome} (try ${tries}) ${problem.key}\n`);
  if (existsSync(out("usage.txt"))) appendFileSync(path.join(IO, "private", "history.log"), readFileSync(out("usage.txt"), "utf8").replace(/^/gm, "  Claude: "));
  return 0;
}

/** How far back the recordings must go to have this problem in them. */
const REPORT_DAYS = 3;
const MOST_DAYS = 14;
function days(): number {
  const { problem } = read<{ problem: { last?: string } }>(out("problem.json"));
  const old = Math.ceil((Date.now() - Date.parse(problem.last ?? "")) / 86_400_000) + 1;
  console.log(Number.isFinite(old) ? Math.min(MOST_DAYS, Math.max(REPORT_DAYS, old)) : REPORT_DAYS);
  return 0;
}

/** The round is over: what was found and decided, what was noticed for later, and how it ended. */
function ended(outcome = "?"): number {
  const text = (name: string) => (existsSync(out(name)) ? readFileSync(out(name), "utf8") : "");
  const used = text("usage.txt").trim().split("\n").filter(Boolean);
  writeDecision(decisionEnd(text("reply.txt"), outcome, text("failures.txt")) + used.map((u) => `- Claude used: ${u}\n`).join(""));
  const issues = readOr<Issue[]>(ISSUES, []);
  saveIssues([...issues, ...noticedIn(text("reply.txt"), issues, new Date().toISOString())]);
  return 0;
}

/** The ids of the jobs the fixed problem held. Claude's step could write problem.json: ids only. */
const jobIds = (): string[] => {
  const { problem } = read<{ problem: { jobs?: unknown } }>(out("problem.json"));
  return Array.isArray(problem.jobs) ? problem.jobs.filter((id): id is string => typeof id === "string" && /^[\w-]{1,64}$/.test(id)) : [];
};

/** For release-holds. */
function jobs(): number {
  console.log(jobIds().join(","));
  return 0;
}

/** The fix is live: its jobs are followed, and printed one per line for auto-apply to try first. */
function followJobs(): number {
  const { problem, follow } = read<{ problem: { key: string }; follow?: boolean }>(out("problem.json"));
  const before = readOr<Follow | null>(FOLLOW, null);
  const ids = follow && before ? [...new Set([...before.jobs, ...jobIds()])] : jobIds();
  if (!ids.length) return 0;
  const next: Follow = { jobs: ids, key: problem.key, since: new Date().toISOString(), rounds: (follow && before ? before.rounds : 0) + 1 };
  writeFileSync(FOLLOW, JSON.stringify(next));
  console.log(ids.join("\n"));
  return 0;
}

interface Applied {
  readonly at: string;
  readonly jobId: string;
  readonly employer: string;
  readonly outcome: string;
  readonly reason: string;
}
const RETRIED = { sent: 0, waiting: 10, heldAgain: 20 } as const;

/** How the job retried after the fix went: 0 done with it, 10 not tried yet, 20 held again (worked on next). */
function retried(): number {
  const follow = readOr<Follow | null>(FOLLOW, null);
  if (!follow) return RETRIED.sent;
  const log = existsSync(APPLIED_LOG) ? readFileSync(APPLIED_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Applied) : [];
  const tried = log.find((t) => follow.jobs.includes(t.jobId) && Date.parse(t.at) > Date.parse(follow.since) && t.outcome !== "offline" && t.outcome !== "nothing");
  if (!tried) return RETRIED.waiting;
  const at = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(tried.at));
  const how = tried.outcome === "submitted" ? "sent" : `${tried.outcome}: ${tried.reason.slice(0, 300)}`;
  writeDecision(`\n## ${at}: the job retried after the fix (${tried.employer})\n- Ended: ${how}\n`);
  console.log(how);
  if (tried.outcome === "held" && follow.rounds < FOLLOW_ROUNDS) return RETRIED.heldAgain;
  rmSync(FOLLOW);
  return RETRIED.sent;
}

/** A site's emails ask to finish applications: the latest one, for auto-apply's look run (heal.sh). */
function lookmail(): number {
  const { problem } = read<{ problem: { kind?: string; mails?: { id?: string }[] } | null }>(out("problem.json"));
  const id = problem?.kind === "finish" ? problem.mails?.at(-1)?.id : undefined;
  if (id) console.log(id);
  return 0;
}

const steps: Record<string, () => number> = { pick, brief, lookmail, jobs, follow: followJobs, retried, days, agent, guard, check, note, state: () => remember(process.argv[3]), ended: () => ended(process.argv[3]) };
// These two stay up until they're stopped.
const services: Record<string, () => void> = { lab: () => void serveLab(WORK, TOOLS), "lab-tool": labTool };
const service = services[process.argv[2] ?? ""];
const step = service ? null : steps[process.argv[2] ?? ""];
if (service) service();
else if (!step) throw new Error(`Unknown step: ${process.argv[2]}`);
else process.exit(step());
