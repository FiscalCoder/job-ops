import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HealReport } from "../server/src/tools/heal-report.ts";
import { parseDiff, PROTECTED_FILES, refusals } from "./guard.ts";
import { claudeArgs } from "./helpers.ts";
import { labTool, MAX_MINUTES, serveLab } from "./lab.ts";
import { type HealState, pickProblem, type Room } from "./pick.ts";

/**
 * The steps of one self-heal, each in its own throwaway container (heal.sh):
 *   pick   choose the problem            agent  Claude edits a copy of the code
 *   guard  refuse what a fix may not do  check  the new test fails before, everything passes after
 *   lab    runs Claude's commands, sealed off (lab.ts); lab-tool is its other end, next to Claude
 *   note   the log and kept-fixes lines  state  remember the outcome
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
const APPLYING_HOURS = [9, 22] as const;

function pick(): number {
  const { report: seen, pages } = input();
  // What the server's watch found to be the code's fault (keeper/diagnose.py) goes first.
  const found = readOr<{ at: string; key: string; text: string } | null>(path.join(IO, "private", "from-keeper.json"), null);
  const report: HealReport = found
    ? { ...seen, problems: [{ key: found.key, kind: "failure", count: 1, systems: [], jobs: [], last: found.at, fixable: true }, ...seen.problems] }
    : seen;
  const room = read<Room>(path.join(IO, "private", "room.json"));
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: process.env.HEAL_TZ ?? "UTC" }).format(now));
  const applying = hour >= APPLYING_HOURS[0] && hour < APPLYING_HOURS[1];
  const state = readOr<HealState>(STATE, { problems: {} });
  const choice = pickProblem(report, state, room, now, applying);
  console.log(choice.why);
  if (!choice.problem) return 10;
  const jobs = new Set(choice.problem.jobs);
  const applications = report.applications.filter((a) => jobs.has(a.id)).slice(0, 4);
  const page = pages[choice.problem.key] ?? "(no snapshot)";
  writeFileSync(out("problem.json"), JSON.stringify({ ...choice, counts: report.counts, applications, page, earlier: [found?.key === choice.problem.key ? `The server's watch says: ${found.text}` : "", state.problems[choice.problem.key]?.note ?? ""].filter(Boolean).join("\n\n") }));
  return 0;
}

function agent(): number {
  const { problem, applications, page, counts, earlier } = read<Record<string, unknown>>(out("problem.json"));
  const failures = existsSync(out("failures.txt")) ? readFileSync(out("failures.txt"), "utf8") : "";
  const prompt = [
    readFileSync(new URL("./prompt.md", import.meta.url), "utf8"),
    `Files in apply-assistant/ a fix may not change (patterns); put the fix where they're used instead:\n${PROTECTED_FILES}`,
    `<evidence>\n<problem>${JSON.stringify(problem)}</problem>\n<outcomes>${JSON.stringify(counts)}</outcomes>\n<applications>${JSON.stringify(applications, null, 1)}</applications>\n<page_html>${page}</page_html>\n</evidence>`,
    earlier ? `What was found earlier about this problem (check it yourself):\n<earlier>\n${earlier}\n</earlier>` : "",
    failures ? `Your change so far is in the files. It was refused; fix exactly this, or undo it:\n<refused>\n${failures}\n</refused>` : "",
  ].join("\n\n");
  const run = spawnSync(
    "claude",
    claudeArgs(process.env.HEAL_MODEL),
    // Helpers are waited for: a background one could outlive the answer.
    { cwd: WORK, input: prompt, encoding: "utf8", env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", MCP_TOOL_TIMEOUT: String((MAX_MINUTES + 5) * 60_000) }, timeout: AGENT_MINUTES * 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) {
    console.log(`Claude stopped: ${(run.stderr || run.stdout || String(run.error)).slice(0, 400)}`);
    return NOT_REACHED;
  }
  const reply = JSON.parse(run.stdout) as { result?: string; is_error?: boolean; num_turns?: number; modelUsage?: Record<string, unknown> };
  writeFileSync(out("reply.txt"), reply.result ?? "");
  console.log(`Claude finished in ${reply.num_turns} turns (${Object.keys(reply.modelUsage ?? {}).join(", ")})`);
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
  const line = (name: string) => clean(new RegExp(`${name}:\\s*(.+)`).exec(reply)?.[1] ?? "(not said)", secrets);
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
  };
  writeFileSync(STATE, JSON.stringify(next, null, 1));
  appendFileSync(path.join(IO, "private", "history.log"), `${now} ${outcome} (try ${tries}) ${problem.key}\n`);
  return 0;
}

/** The jobs the fixed problem held, for release-holds. Claude's step could write problem.json: ids only. */
function jobs(): number {
  const { problem } = read<{ problem: { jobs?: unknown } }>(out("problem.json"));
  const ids = Array.isArray(problem.jobs) ? problem.jobs.filter((id) => typeof id === "string" && /^[\w-]{1,64}$/.test(id)) : [];
  console.log(ids.join(","));
  return 0;
}

const steps: Record<string, () => number> = { pick, jobs, agent, guard, check, note, state: () => remember(process.argv[3]) };
// These two stay up until they're stopped.
const services: Record<string, () => void> = { lab: () => void serveLab(WORK, TOOLS), "lab-tool": labTool };
const service = services[process.argv[2] ?? ""];
const step = service ? null : steps[process.argv[2] ?? ""];
if (service) service();
else if (!step) throw new Error(`Unknown step: ${process.argv[2]}`);
else process.exit(step());
