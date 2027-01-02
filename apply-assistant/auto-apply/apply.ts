import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { type Applied, applyingNow, type Attempt, claudeSpentToday, DAILY_CLAUDE, localDay, localHour, LIMITS, moreToday, NO_JOB_LEFT, openJobs, type Outcome, pickJob, type QueuedJob, summary, systemOf, type Tried } from "./pick.ts";
import { confirmations, type InboxMessage } from "./confirm.ts";
import { waitForYou } from "./hand-over.ts";
import { withoutSentCopies } from "./sent-copies.ts";
import { type Account, candidateHome, doTasks, type TaskEntry, type TaskField, workdayTasks, YOURS_TO_DO } from "./tasks.ts";

/**
 * One round (auto-apply.sh, every ten minutes): picks one job and applies to it with the extension,
 * in a browser of its own, through the exit. Lines starting with TELL go to the phone.
 */

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
};
const TOKEN = env("TOKEN");
const JOB_OPS = env("JOB_OPS_URL");
const SERVER = env("SERVER_URL");
/** The server's own address: a site must never see it. */
const OWN_IP = env("OWN_IP");
const WHERE = process.env.IP_URL ?? "https://www.cloudflare.com/cdn-cgi/trace";
const STATE = process.env.STATE_DIR ?? "/state";
const EXTENSION = process.env.EXTENSION_DIR ?? "/app/extension";
const TIME_ZONE = process.env.TZ ?? "Asia/Kolkata";
const LOG = path.join(STATE, "log.jsonl");
/** Set while fewer than two stuck forms wait for you: this round's place, and where your phone reaches it. */
const STAY = process.env.STAY ?? "";
const PHONE_HOST = process.env.PHONE_HOST ?? "";
const FIRST = path.join(STATE, "first");
const SUMMARY = path.join(STATE, "summary-day");
/** Task emails (tasks.ts), a line each: "<id> <day>" per try, two a day; "<id> clear" when nothing is left. */
const TASK_TRIES = path.join(STATE, "task-tries");
/** The emails with nothing left that auto-apply could do: self-heal counts the others (finish-mails.ts). */
const TASK_DONE = path.join(STATE, "task-done");
/** The extension gives a job up after 25 minutes. */
const JOB_MS = Number(process.env.JOB_MINUTES ?? 30) * 60_000;
const LOOK_MS = 5_000;
const CONNECTION_MS = 30_000;
const CLAUDE_FULL = { fiveHour: 90, weekly: 98 } as const;

const say = (text: string): void => void process.stdout.write(`${text}\n`);
/** To the owner's phone: TELL needs them, INFORM only says how things went (keeper/tell.sh). */
const tell = (title: string, text: string, kind: "TELL" | "INFORM" = "TELL"): void => say(`${kind}\t${title}\t${text.replace(/\t/g, " ").replace(/\n/g, "\\n")}`);

async function call<T>(base: string, route: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${base}${route}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const reply = (await res.json()) as { ok: boolean; data: T; error?: { message?: string } };
  if (!reply.ok) throw new Error(`${route}: ${reply.error?.message ?? res.status}`);
  return reply.data;
}

/** The address sites see, or null without a connection. The server's own is as good as none. */
async function exitIp(): Promise<string | null> {
  try {
    const text = await (await fetch(WHERE, { signal: AbortSignal.timeout(15_000) })).text();
    const ip = /^ip=(.+)$/m.exec(text)?.[1]?.trim() ?? null;
    if (ip === OWN_IP) throw new Error("The server's own address would be seen: stopped");
    return ip;
  } catch (error) {
    say(`no connection through the exit: ${String(error).slice(0, 160)}`);
    return null;
  }
}

const history = (): Tried[] =>
  existsSync(LOG)
    ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Tried)
    : [];

interface Status {
  readonly autoApply?: { readonly enabled: boolean };
}

/** Why Claude can't be asked now; not readable counts as room: a saved answer needs no Claude. */
/** Whether Claude is too full to apply now, and how many more applications today its week leaves room for. */
async function claudeRoom(): Promise<{ full: string | null; more: number }> {
  try {
    const { usage, pace, behind, weight } = await call<{
      usage: Record<"fiveHour" | "weekly", { usedPercent: number }>;
      pace?: { go: boolean; weeklyTarget: number };
      behind?: number;
      weight?: number;
    }>(
      JOB_OPS,
      "/api/llm-auth/claude/pace",
    );
    if (usage.weekly.usedPercent >= CLAUDE_FULL.weekly) return { full: `Claude's week is ${usage.weekly.usedPercent}% used`, more: 0 };
    if (usage.fiveHour.usedPercent >= CLAUDE_FULL.fiveHour) return { full: `Claude's 5-hour window is ${usage.fiveHour.usedPercent}% used`, more: 0 };
    return { full: null, more: moreToday(pace, usage.weekly.usedPercent, { behind, weight }) };
  } catch (error) {
    say(`Claude's usage can't be read: ${String(error).slice(0, 160)}`);
  }
  return { full: null, more: 0 };
}

async function everything(now: Date) {
  const [queue, attempts, sent] = await Promise.all([
    call<QueuedJob[]>(SERVER, "/queue"),
    call<Attempt[]>(SERVER, "/attempts"),
    call<{ jobs: Applied[] }>(JOB_OPS, "/api/jobs?status=applied,in_progress&view=list"),
  ]);
  // Written by self-heal after a fix: the jobs it was about, one per line.
  const first = existsSync(FIRST) ? readFileSync(FIRST, "utf8").split("\n").filter(Boolean) : [];
  // A copy of a job already sent is no new application (sent-copies.ts).
  const open = withoutSentCopies(queue, sent.jobs, history(), now);
  if (open.left.length) say(`left alone, copies of jobs already sent: ${open.left.map((l) => `${l.jobId} (of ${l.of})`).join(", ")}`);
  return { now, timeZone: TIME_ZONE, queue: open.queue, attempts, applied: sent.jobs, tried: history(), first };
}

async function openBrowser(withExtension = true): Promise<Browser> {
  const profile = process.env.PROFILE_DIR ?? path.join(STATE, "profile");
  mkdirSync(profile, { recursive: true });
  // Left by a browser that was cut off; its container is gone.
  for (const lock of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) rmSync(path.join(profile, lock), { force: true });
  // Chrome brings the tabs of the last round back: their "finished" would end this one.
  rmSync(path.join(profile, "Default", "Sessions"), { recursive: true, force: true });
  return puppeteer.launch({
    executablePath: env("CHROMIUM"),
    headless: false,
    pipe: true,
    defaultViewport: null,
    // An ordinary browser, as on the laptop, not Puppeteer's test settings.
    ignoreDefaultArgs: true,
    args: [
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      ...(withExtension ? [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`] : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic",
      "--disable-session-crashed-bubble",
      "--window-size=1366,900",
      ...(process.env.CHROMIUM_ARGS?.split(/\s+(?=--)/).filter(Boolean) ?? []),
      "about:blank",
    ],
  });
}

const panels = async (browser: Browser, jobId: string): Promise<Page[]> =>
  (await browser.pages()).filter((p) => p.url().startsWith("chrome-extension://") && new RegExp(`(unattended|look)=${encodeURIComponent(jobId)}\\b`).test(p.url()));

/**
 * Runs the full-auto link for one job; true when it got to its end. With `link`, self-heal's look
 * run instead: that emailed link of an application already sent, every step filled and recorded,
 * the final Submit never clicked (the extension's ?look=).
 */
async function apply(jobId: string, link?: string, stuck?: (browser: Browser, reason: string, ended: () => Promise<boolean>) => Promise<void>): Promise<boolean> {
  const browser = await openBrowser();
  try {
    const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://"), { timeout: 60_000 });
    const worker = await target.worker();
    if (!worker) throw new Error("The extension didn't start");
    await worker.evaluate(
      async (token, serverUrl, lookRun) => {
        const { storage } = (globalThis as unknown as { chrome: { storage: { local: { remove(k: string): Promise<void>; set(v: object): Promise<void> } } } }).chrome;
        // A run that was cut off isn't picked up again by the extension: this picks the jobs.
        await storage.local.remove("unattendedRun");
        await storage.local.set({ token, serverUrl, username: "auto-apply", ...(lookRun ? { lookRun } : {}) });
      },
      TOKEN,
      SERVER,
      link ? { jobId, link } : null,
    );
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${new URL(target.url()).host}/sidepanel.html?${link ? "look" : "unattended"}=${encodeURIComponent(jobId)}${stuck ? "&stays=1" : ""}`);
    const ended = async (): Promise<boolean> => {
      for (const panel of await panels(browser, jobId))
        if (await panel.evaluate(() => /Autopilot finished/.test((globalThis as unknown as { document: { body: { innerText: string } } }).document.body.innerText)).catch(() => false)) return true;
      return false;
    };
    const until = Date.now() + JOB_MS;
    while (Date.now() < until && browser.connected) {
      await sleep(LOOK_MS);
      // The extension opens its tab again when it died, so it's looked for each time.
      if (await ended()) return true;
      if (!stuck) continue;
      for (const panel of await panels(browser, jobId)) {
        const reason = await panel.evaluate(() => (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document.documentElement.dataset.handedOver ?? "").catch(() => "");
        if (!reason) continue;
        await stuck(browser, reason, ended);
        return true;
      }
    }
    return false;
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(15_000)]);
    browser.process()?.kill("SIGKILL");
  }
}

/** Looks at the connection while a job runs: a hold made while it was gone isn't the job's fault. */
function watchConnection(): { wentAway: () => boolean; stop: () => void } {
  let failed = 0;
  let away = false;
  const timer = setInterval(() => {
    void exitIp().then((ip) => {
      failed = ip ? 0 : failed + 1;
      if (failed >= 2) away = true;
    });
  }, CONNECTION_MS);
  return { wentAway: () => away, stop: () => clearInterval(timer) };
}

interface Ended {
  readonly outcome: Outcome;
  readonly reason: string;
}

async function outcomeOf(job: QueuedJob, finished: boolean, offline: boolean): Promise<Ended> {
  const attempt = (await call<Attempt[]>(SERVER, "/attempts")).find((a) => a.jobId === job.jobId);
  if (attempt?.status === "held" && offline) {
    await call(SERVER, `/jobs/${job.jobId}/attempt`, { method: "DELETE" });
    return { outcome: "offline", reason: "The connection went away" };
  }
  if (attempt?.status === "held" && DAILY_CLAUDE.test(attempt.reason)) {
    await call(SERVER, `/jobs/${job.jobId}/attempt`, { method: "DELETE" });
    return { outcome: "offline", reason: attempt.reason };
  }
  if (attempt) return { outcome: attempt.status === "sending" ? "unconfirmed" : attempt.status, reason: attempt.reason };
  if (offline) return { outcome: "offline", reason: "The connection went away" };
  const gone = !(await call<QueuedJob[]>(SERVER, "/queue")).some((j) => j.jobId === job.jobId);
  if (gone) return { outcome: "closed", reason: "The posting is closed" };
  return { outcome: "nothing", reason: finished ? "It ended without a word" : "It didn't end in time" };
}

/** Jobs Job Ops tailors at once when ready runs dry; the next rounds apply to them. */
const TOP_UP = 10;

async function topUp(): Promise<void> {
  const { why } = await call<{ why: string }>(JOB_OPS, "/api/automation/top-up", { method: "POST", body: { count: TOP_UP, minScore: LIMITS.minScore } }).catch(
    (error: unknown) => ({ why: `failed: ${String(error).slice(0, 200)}` }),
  );
  say(`Top-up: ${why}`);
}

async function round(): Promise<void> {
  mkdirSync(STATE, { recursive: true });
  const now = new Date();
  const { autoApply } = await call<Status>(JOB_OPS, "/api/automation");
  if (!autoApply?.enabled) return say("Switched off in Job Ops (Settings, Automatic runs)");
  await confirmByEmail(now).catch((error: unknown) => say(`Checking emails for unconfirmed applications failed: ${String(error).slice(0, 200)}`));
  const extra = Number(process.env.EXTRA) || 0;
  if (!extra && !applyingNow(now, TIME_ZONE)) return dailySummary(now);
  if (!(await exitIp())) return say("Waiting for the exit; applications stay in the queue");
  const { full, more } = await claudeRoom();
  if (full) return say(`Waiting: ${full}`);
  if (claudeSpentToday(history(), now)) return say("Waiting: the day's Claude tokens are used; they start again at midnight UTC");
  await workdayQuestionnaires(now).catch((error: unknown) => say(`Workday tasks failed: ${String(error).slice(0, 200)}`));
  if (more) say(`Claude's week is behind its pace: up to ${more} more applications today`);
  const { job, why } = pickJob({ ...(await everything(now)), extra, more });
  say(why);
  if (!job) return why.startsWith(NO_JOB_LEFT) ? topUp() : undefined;

  say(`applying: ${job.jobId} (${systemOf(job)}, ${job.score})`);
  const connection = watchConnection();
  let finished = false;
  let broke = "";
  const log = (ended: Ended): void =>
    appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), jobId: job.jobId, employer: job.employer, title: job.title, system: systemOf(job), ...ended } satisfies Tried)}\n`);
  let yours = false;
  const stuck = async (browser: Browser, reason: string, ended: () => Promise<boolean>): Promise<void> => {
    yours = true;
    connection.stop();
    const end = await waitForYou(browser, {
      slot: STAY,
      host: PHONE_HOST,
      // Logged first: once auto-apply.sh reads STAYS it looks at the log and starts the next round.
      ready: (link) => {
        log({ outcome: "held", reason });
        process.stdout.write(`STAYS\tNeeds you: ${job.employer.replace(/\s+/g, " ")}\t${`${job.title}: ${reason}`.replace(/\s+/g, " ").slice(0, 300)}\t${link}\n`);
      },
      ended,
      sent: async () => (await call<Attempt[]>(SERVER, "/attempts")).some((a) => a.jobId === job.jobId && a.status === "submitted"),
    });
    say(`waited for you: ${end}: ${job.jobId}`);
  };
  try {
    finished = await apply(job.jobId, undefined, STAY && PHONE_HOST ? stuck : undefined);
  } catch (error) {
    broke = `The browser failed: ${String(error).slice(0, 200)}`;
    say(broke);
  } finally {
    connection.stop();
  }
  if (yours) return;
  // Held within seconds of the connection going: the watch hasn't seen it yet.
  const seen = await outcomeOf(job, finished, connection.wentAway() || !(await exitIp()));
  const ended = broke && seen.outcome === "nothing" ? { ...seen, reason: broke } : seen;
  log(ended);
  say(`${ended.outcome}: ${job.jobId}`);
  // On your list, and something self-heal looks at, instead of quietly never applied to.
  const starts = history().filter((t) => t.jobId === job.jobId && (t.outcome === "offline" || t.outcome === "nothing")).length;
  if (starts >= LIMITS.restarts && (ended.outcome === "offline" || ended.outcome === "nothing"))
    await call(SERVER, `/jobs/${job.jobId}/attempt`, { method: "POST", body: { runId: "auto-apply", status: "held", reason: `${ended.reason}, ${starts} times` } });
}

/** Self-heal's look run (heal.sh → auto-apply.sh with LOOK_JOB and LOOK_LINK): never sends anything. */
async function lookRound(jobId: string, link: string): Promise<void> {
  mkdirSync(STATE, { recursive: true });
  const { autoApply } = await call<Status>(JOB_OPS, "/api/automation");
  if (!autoApply?.enabled) return say("look: switched off in Job Ops (Settings, Automatic runs)");
  if (!(await exitIp())) return say("look: no way out but this server's own address: not opened");
  say(`look: ${jobId} ${(await apply(jobId, link)) ? "recorded" : "didn't end in time"}`);
}

/** Unconfirmed applications the employer has since emailed about are marked Applied (confirm.ts). */
async function confirmByEmail(now: Date): Promise<void> {
  const { items } = await call<{ items: { message: InboxMessage }[] }>(JOB_OPS, "/api/post-application/inbox?limit=200");
  for (const { jobId, messageId } of confirmations(history(), items.map((i) => i.message), now)) {
    await call(JOB_OPS, `/api/jobs/${jobId}/apply`, { method: "POST", body: {} });
    await call(JOB_OPS, `/api/post-application/inbox/${messageId}/approve`, { method: "POST", body: { jobId, decidedBy: "auto-apply" } });
    say(`confirmed by email: ${jobId}`);
  }
}

/**
 * What employers ask for after the application, done in the company's Candidate Home (tasks.ts).
 * Each account is looked at once a day until its list is clear, so what only you can do is
 * told again every day, and nothing is given up on without a word.
 */
async function workdayQuestionnaires(now: Date): Promise<void> {
  const tries = existsSync(TASK_TRIES) ? readFileSync(TASK_TRIES, "utf8").split("\n").filter(Boolean) : [];
  const today = localDay(now, TIME_ZONE);
  const note = (ids: readonly string[], what: string): void => appendFileSync(TASK_TRIES, ids.map((id) => `${id} ${what}\n`).join(""));
  const over = new Set(tries.filter((line, i) => line.endsWith(" clear") || (line.endsWith(` ${today}`) && tries.indexOf(line) !== i)).map((line) => line.split(" ")[0] as string));
  const { items } = await call<{ items: { message: InboxMessage }[] }>(JOB_OPS, "/api/post-application/inbox?limit=200");
  const homes = await Promise.all(
    workdayTasks(items.map((i) => i.message), over, now).map(async (task) => ({
      ...task,
      home: candidateHome((await call<{ events: { message: string }[] }>(SERVER, `/trace/jobs/${task.jobId}`)).events.map((e) => e.message)),
    })),
  );
  // Nowhere to look: the email itself is all there is, told once.
  for (const { messageId } of homes.filter((t) => !t.home)) {
    note([messageId], "clear");
    tell("An employer asks for something", items.find((i) => i.message.id === messageId)?.message.subject ?? "");
  }
  const first = homes.find((t) => t.home);
  if (!first?.home) return;
  // One sign-in shows every task of that account.
  const same = homes.filter((t) => t.home === first.home).map((t) => t.messageId);
  note(same, today);
  const host = new URL(first.home).host;
  const account = await call<Account & { ready: boolean }>(SERVER, `/jobs/${first.jobId}/account`, { method: "POST", body: { host } });
  if (!account.ready) {
    note(same, today);
    return tell("Workday task", `${host}: no working account there, so its task is yours to do`);
  }
  const browser = await openBrowser(false);
  try {
    // shortcut: every task is answered with the first email's job, fine while questions are the employer's own.
    // Asked as required so optional boxes get a draft too; one it can't answer stays empty (tasks.ts).
    const answer = async (fields: readonly TaskField[]) =>
      (await call<{ entries: TaskEntry[] }>(SERVER, `/plans/${first.jobId}/page`, { method: "POST", body: { system: "workday", step: "Questionnaire", fields: fields.map((f) => ({ ...f, required: true })) } })).entries;
    const { done: finished, left } = await doTasks(await browser.newPage(), first.home, account, answer);
    // Tried once more today only when it broke.
    note(same, left.length ? today : "clear");
    const settled = existsSync(TASK_DONE) ? readFileSync(TASK_DONE, "utf8").split("\n") : [];
    const fresh = same.filter((id) => !settled.includes(id));
    if (fresh.length && left.every((l) => l.startsWith(YOURS_TO_DO))) appendFileSync(TASK_DONE, fresh.map((id) => `${id}\n`).join(""));
    say(`Workday tasks at ${host}: ${finished} done${left.length ? `, left: ${left.join("; ")}` : ""}`);
    if (finished || left.length) tell("Workday task", `${host}: ${finished} done${left.length ? `. ${left.join("; ")}` : ", nothing left there"}`, left.length ? "TELL" : "INFORM");
  } catch (error) {
    // The second time today: said, as it's tried again only tomorrow.
    if (tries.includes(`${same[0]} ${today}`)) tell("Workday task", `${host}: couldn't look at your tasks there (${String(error).slice(0, 150)}); tried again tomorrow`, "INFORM");
    throw error;
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(15_000)]);
    browser.process()?.kill("SIGKILL");
  }
}

/** Once, after the last application of the day. */
async function dailySummary(now: Date): Promise<void> {
  const day = localDay(now, TIME_ZONE);
  // Before 9:00 there's nothing to tell yet.
  if (localHour(now, TIME_ZONE) < 12 || (existsSync(SUMMARY) && readFileSync(SUMMARY, "utf8") === day)) return;
  const at = await everything(now);
  tell("Today's applications", summary(at.tried, now, TIME_ZONE, openJobs(at).length), "INFORM");
  writeFileSync(SUMMARY, day);
}

const LOOK_JOB = process.env.LOOK_JOB ?? "";
const LOOK_LINK = process.env.LOOK_LINK ?? "";
await (LOOK_JOB && LOOK_LINK ? lookRound(LOOK_JOB, LOOK_LINK) : round()).catch((error: unknown) => {
  say(`round failed: ${String(error).slice(0, 400)}`);
  process.exitCode = 1;
});
process.exit();
