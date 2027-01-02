import type { Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { openForm } from "../fill/controller";
import { stuckTabOf } from "../fill/run-tab";
import type { ApplyClient, QueueItem } from "../lib/api";
import { errorText, TraceRecorder } from "../trace/recorder";
import { pagedFill } from "../track/job-match";
import { MAX_STARTS } from "../unattended/keep-alive";
import type { UnattendedHelp } from "../unattended/helper";
import { openLink, startLink } from "../../../server/src/links";
import { findForm, type NavOutcome, PAGE_SAYS, SERVER_ERROR_HELD } from "./navigator";

export { openLink, startLink };

/**
 * Autopilot over the queue (AUTOPILOT_PLAN.md §E): highest score first, each job opened in a
 * visible tab, its form found (navigator.ts), filled with Claude rescuing what plain code can't,
 * and left at review for you to submit. Anything it can't decide (a closed posting, a sign-in,
 * no way to the form) comes to you as a question; nothing is ever submitted by it.
 */

export type RunEnd = "submitted" | "aborted" | "failed";

export interface Ask {
  /** aborted: you stopped an application yourself; go on to the next job? */
  readonly kind: "closed" | "login" | "stuck" | "aborted";
  readonly item: QueueItem;
  readonly reason: string;
}

/** expire: mark it expired; continue: you've opened the form (or signed in), go on; skip; stop. */
export type Choice = "expire" | "continue" | "skip" | "stop";

export interface AutopilotStatus {
  readonly item: QueueItem | null;
  /** Jobs started so far, and how many there are in all this pass. */
  readonly done: number;
  readonly total: number;
  readonly phase: "finding the form" | "filling" | "waiting for you" | "finished";
  readonly note?: string;
  /** What Claude has cost on this job so far (dollars), once known. */
  readonly cost?: number;
  /** You paused autopilot: the current fill is paused and no next job starts. */
  readonly paused?: boolean;
  /** Queued jobs it doesn't open: only on LinkedIn or a job board (no company link). */
  readonly notOpened?: number;
}

export interface AutopilotDeps {
  readonly client: ApplyClient;
  readonly queue: () => Promise<readonly QueueItem[]>;
  /** Fills the job (in this tab, page by page when paged is set); resolves when the run ends. */
  readonly fill: (
    item: QueueItem,
    tabId?: number,
    paged?: "workday" | "generic" | null,
  ) => Promise<RunEnd>;
  readonly ask: (question: Ask) => Promise<Choice>;
  readonly status: (status: AutopilotStatus) => void;
  /** Your setting: mark postings that look closed expired without asking. */
  readonly autoExpire: () => Promise<boolean>;
  /** Without you: gets past sign-ups and emailed codes, and holds what it can't decide. */
  readonly unattended?: {
    readonly help: (jobId: string) => UnattendedHelp;
    /** Counts a start of this job; more than one means autopilot died during the one before. */
    readonly countStart: (jobId: string) => Promise<number>;
    /** Ends the run on screen, whatever it is stuck on. */
    readonly abandon: () => void;
    /** The run on screen was left to you (hand-over.ts): it may take as long as you do. */
    readonly isYours?: () => boolean;
  };
}

/** Unattended: a job still going after this stopped responding (a run holds itself at 15 min). */
export const JOB_LIMIT_MS = 25 * 60_000;

/** The server takes at most this many events at once. */
const MAX_QUEUED_NOTES = 200;

/** The run id of what was held before its form was even open. */
const NO_RUN = "autopilot";

/** Highest score first; companies whose limit is used up are left out. */
export function autopilotOrder(items: readonly QueueItem[]): QueueItem[] {
  return items
    .filter((i) => !i.companyLimit?.full)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

/** How often the bar's cost is brought up to date while a job runs. */
const COST_POLL_MS = 5_000;

const activeTabId = async (): Promise<number | undefined> =>
  (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;

/** How often a paused autopilot looks whether you resumed it. */
const PAUSED_POLL_MS = 500;

export class Autopilot {
  private stopped = false;
  private skipping = false;
  private paused = false;
  private last: AutopilotStatus | null = null;
  private readonly started = new Set<string>();
  /** Jobs given up on while something of theirs may still be waiting: it does nothing more. */
  private readonly givenUp = new Set<string>();

  constructor(private readonly deps: AutopilotDeps) {}

  stop(): void {
    this.stopped = true;
    this.paused = false;
  }

  /** Hold here: the current fill pauses (the side panel pauses it) and no next job starts. */
  pause(): void {
    this.paused = true;
    this.show(this.last);
  }

  resume(): void {
    this.paused = false;
    this.show(this.last);
  }

  get isPaused(): boolean {
    return this.paused;
  }

  private show(status: AutopilotStatus | null): void {
    if (!status) return;
    this.last = status;
    this.deps.status({ ...status, paused: this.paused });
  }

  private async whilePaused(): Promise<void> {
    while (this.paused && !this.stopped)
      await new Promise((r) => setTimeout(r, PAUSED_POLL_MS));
  }

  /** Leave this job (while its form is being found) and go on to the next. */
  skip(): void {
    this.skipping = true;
  }

  get running(): boolean {
    return !this.stopped;
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      await this.whilePaused();
      if (this.stopped) break;
      const ordered = autopilotOrder(await this.deps.queue());
      // Jobs with nowhere to open (only LinkedIn or a job board) aren't counted as jobs done:
      // the bar says how many there are.
      const notOpened = ordered.filter((i) => !openLink(i)).length;
      const left = ordered.filter(
        (i) => !this.started.has(i.jobId) && openLink(i),
      );
      const item = left[0];
      if (!item) break;
      // Asked for: one that never gets its turn shows up too (server/src/tools/heal-report.ts).
      if (this.deps.unattended && !this.started.size)
        this.note(left.slice(0, MAX_QUEUED_NOTES).map((i) => i.jobId), "queued", `Asked to apply: ${left.length} job(s) in this run`, (jobId) => ({
          employer: left.find((i) => i.jobId === jobId)?.employer,
        }));
      this.started.add(item.jobId);
      this.skipping = false;
      const done = this.started.size;
      const total = done - 1 + left.length;
      // The bar shows what Claude has cost on this job, kept up to date while it runs.
      const since = new Date().toISOString();
      let shown: AutopilotStatus = {
        item,
        done,
        total,
        phase: "finding the form",
        ...(notOpened ? { notOpened } : {}),
      };
      let cost: number | undefined;
      const report = (status: AutopilotStatus) => {
        shown = status;
        this.show(cost === undefined ? status : { ...status, cost });
      };
      const poll = setInterval(() => {
        void this.deps.client
          .jobCost(item.jobId, since)
          .then((spent) => {
            if (spent.cost === cost) return;
            cost = spent.cost;
            report(shown);
          })
          .catch(() => {});
      }, COST_POLL_MS);
      const counts = { item, done, total, ...(notOpened ? { notOpened } : {}) };
      await this.runInTime(item, (phase, note) =>
        report({ ...counts, phase, ...(note ? { note } : {}) }),
      )
        .catch((error: unknown) =>
          report({
            ...counts,
            phase: "waiting for you",
            note: `Something went wrong: ${errorText(error)}; going on to the next job`,
          }),
        )
        .finally(() => clearInterval(poll));
    }
    this.stopped = true;
    this.show({
      item: null,
      done: this.started.size,
      total: this.started.size,
      phase: "finished",
    });
  }

  /** One line in each job's trail, without holding anything up. */
  private note(jobIds: readonly string[], kind: string, message: string, data?: (jobId: string) => unknown): void {
    const ts = new Date().toISOString();
    void this.deps.client
      .traceEvents(
        jobIds.map((jobId) => ({
          jobId, runId: null, ts, source: "extension" as const, kind, stepSeq: null, message,
          ...(data ? { data: data(jobId) } : {}),
        })),
      )
      .catch(() => {});
  }

  /** Unattended, a job that stopped responding is held and left: the next ones still go out. */
  private async runInTime(
    item: QueueItem,
    status: (phase: AutopilotStatus["phase"], note?: string) => void,
  ): Promise<void> {
    const away = this.deps.unattended;
    if (!away) return this.runJob(item, status);
    const help = away.help(item.jobId);
    const starts = await away.countStart(item.jobId);
    if (starts > 1)
      this.note([item.jobId], "error", `Autopilot's tab died during this job (start ${starts})`);
    if (starts > MAX_STARTS) {
      await help.attempt(NO_RUN, "held", "Autopilot stopped working twice on this job");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => !away.isYours?.() && resolve("late"), JOB_LIMIT_MS);
    });
    const end = await Promise.race([this.runJob(item, status), late])
      .catch(async (error: unknown) => {
        // On your list, not just skipped.
        await help.attempt(NO_RUN, "held", `Something went wrong: ${errorText(error)}`);
        throw error;
      })
      .finally(() => clearTimeout(timer));
    if (end !== "late") return;
    this.givenUp.add(item.jobId);
    away.abandon();
    status("waiting for you", "Held: it stopped responding; going on to the next job");
    // One that may have been sent keeps that record: the server refuses this one.
    await help.attempt(NO_RUN, "held", "It stopped responding");
  }

  private async runJob(
    item: QueueItem,
    status: (phase: AutopilotStatus["phase"], note?: string) => void,
  ): Promise<void> {
    // Greenhouse, Ashby and Lever: their form is known; the run opens it itself.
    // Greenhouse, Ashby and Lever: their form is known, so the posting is only checked for being
    // closed (nothing clicked); then the run fills it from its own plan.
    const ats = Boolean(item.target.postingUrl && item.target.ats);
    const link = ats ? (item.target.postingUrl ?? null) : startLink(item);
    if (!link) {
      status("waiting for you", "Only on LinkedIn or a job board: skipped");
      return;
    }
    status("finding the form");
    const tab = await openForm(link).catch(async (error: unknown) => {
      // The only record of which link it was and what its tab showed when it was given up on.
      const failed = new TraceRecorder(this.deps.client, item.jobId);
      failed.event("error", `Couldn't open ${link}: ${errorText(error)}`, {
        data: { link, tab: stuckTabOf(error) ?? null },
      });
      await failed.flush().catch(() => {});
      throw error;
    });
    if (tab.id === undefined) return;
    const trace = new TraceRecorder(this.deps.client, item.jobId);
    const help = this.deps.unattended?.help(item.jobId);
    // Which of the job's links it was, and its job page when that's another: an application link
    // that's only the company's home page says nothing of whether the job page showed the posting.
    const from = ats ? "posting" : link === item.applicationLink ? "application link" : "job page";
    const other = from === "application link" && item.jobUrl && item.jobUrl !== link ? { jobUrl: item.jobUrl } : {};
    trace.event("autopilot", `Autopilot opened ${link}`, { data: { link, score: item.score, from, ...other } });
    const stopped = () =>
      this.stopped || this.skipping || this.givenUp.has(item.jobId);
    // Anything going wrong while looking is put to you, never skipped silently.
    const look = (tabId: number, opened = link): Promise<NavOutcome> =>
      findForm(tabId, {
        client: this.deps.client,
        jobId: item.jobId,
        trace,
        stopped,
        checkOnly: ats,
        // An emailed link's page (a look run) is the form once it asks for anything.
        anyForm: help?.looking === true,
        // Greenhouse's run fills the page as it is (below): a form behind its Apply is opened first.
        openApply: ats && item.target.ats === "greenhouse",
        link: opened,
        // A careers page listing several roles: Claude is told which one this job is.
        forJob: { title: item.title, employer: item.employer, location: item.location ?? null },
        ...(help
          ? {
              passWall: (page: Page, since: Date) =>
                help.pass(page, trace, { since, stopped }),
            }
          : {}),
      }).catch((error: unknown) => {
        const why = errorText(error);
        trace.event("error", `Couldn't find the form: ${why}`);
        return {
          kind: "stuck",
          tabId,
          url: "",
          reason: `Couldn't read the page (${why}). Open the application form yourself, then Continue`,
        };
      });
    let outcome: NavOutcome = await look(tab.id);
    // The application link wasn't the posting (a code repository or profile a forum post linked,
    // the company's home page) and Claude found nothing to apply with there: the job's own page,
    // when it has another, is looked at once in the same tab before anything is held or asked.
    // The page's own closed words, a dead connection or a server error page stay as they were.
    const jobPage = from === "application link" && !help?.looking ? startLink({ ...item, applicationLink: null }) : null;
    if (
      jobPage &&
      jobPage !== link &&
      !stopped() &&
      (outcome.kind === "stuck" || outcome.kind === "closed") &&
      !outcome.unreachable &&
      !outcome.serverError &&
      outcome.reason.startsWith("Claude: ")
    ) {
      trace.event("navigate", `Nothing to apply with on the job's application link: opening its job page ${jobPage}`, {
        data: { link, jobUrl: jobPage, reason: outcome.reason },
      });
      const moved = await openForm(jobPage, outcome.tabId).catch(() => null);
      if (moved?.id !== undefined) outcome = await look(moved.id, jobPage);
    }
    try {
      for (;;) {
        if (stopped()) return;
        // A known system's posting goes to its run unless closed, or its link redirected to a page
        // with nothing on it where no form was found either (held or put to you below).
        if (outcome.kind === "form" || (ats && outcome.kind !== "closed" && !outcome.elsewhere)) {
          await trace.close();
          // Paused while the form was being found: it's filled once you resume.
          await this.whilePaused();
          if (stopped()) return;
          status("filling");
          const found = outcome;
          const fill = () =>
            this.deps.fill(
              item,
              found.tabId,
              // Greenhouse's own plan leaves out its Employment section: read from the page.
              ats && item.target.ats !== "greenhouse"
                ? null
                : (pagedFill(found.url) ?? "generic"),
            );
          let end = await fill();
          // It never started, so nothing was filled or sent: one more try without you.
          if (help && end === "failed" && !stopped()) end = await fill();
          if (help) {
            // The run held it itself, with its reason; one that never started is held here.
            if (end === "failed")
              await help.attempt(NO_RUN, "held", "The form couldn't be opened or read");
            return;
          }
          await this.afterRun(item, end);
          return;
        }
        // Your connection is down, not the posting: nothing is held against the job.
        if (help && outcome.kind === "stuck" && outcome.unreachable) {
          trace.event("held", `Autopilot stopped: ${outcome.reason}`);
          return this.stop();
        }
        // The site's server kept answering with its error page, loaded again after waits: nothing
        // about the posting, so it's held as a site that couldn't be reached and put back a day
        // later (release-holds --temporary) instead of waiting for you. A look run holds as before.
        if (help && !help.looking && outcome.serverError) {
          const reason = `${SERVER_ERROR_HELD} ("${outcome.serverError}"). ${outcome.reason}`;
          status("finding the form", `Held: ${reason}`);
          trace.event("held", `Held, nothing sent: ${reason}`);
          await help.attempt(NO_RUN, "held", reason);
          return;
        }
        // Only the page's own words expire a job without you, never a dead link or a guess; a
        // look run (an emailed link of an application already sent) expires nothing.
        if (help && (help.looking || !(outcome.kind === "closed" && outcome.reason.startsWith(PAGE_SAYS)))) {
          status("finding the form", `Held: ${outcome.reason}`);
          trace.event("held", `Held, nothing sent: ${outcome.reason}`);
          await help.attempt(NO_RUN, "held", outcome.reason);
          return;
        }
        const choice =
          outcome.kind === "closed" && (help || (await this.deps.autoExpire()))
            ? "expire"
            : (status("waiting for you", outcome.reason),
              await this.deps.ask({ kind: outcome.kind, item, reason: outcome.reason }));
        trace.event("decision", `${outcome.kind}: ${outcome.reason} → you chose ${choice}`, {
          data: { kind: outcome.kind, reason: outcome.reason, choice },
        });
        if (choice === "stop") return this.stop();
        if (choice === "skip") return;
        if (choice === "expire") {
          await this.deps.client.expireJob(item.jobId, outcome.reason);
          await chrome.tabs.remove(outcome.tabId).catch(() => {});
          return;
        }
        // You signed in or opened the form yourself: look again, in the tab you're on.
        const here = (await activeTabId()) ?? outcome.tabId;
        outcome = await look(here);
        // You said it isn't closed: the closed wording is ignored from here.
        if (outcome.kind === "closed")
          outcome = { kind: "stuck", tabId: here, url: outcome.url, reason: "Open the application form, then Continue" };
      }
    } finally {
      await trace.close();
    }
  }

  /**
   * You aborted the application yourself (not Skip or Stop on the bar): asked whether to go on
   * to the next job or stop here.
   */
  private async afterRun(item: QueueItem, end: RunEnd): Promise<void> {
    if (end !== "aborted" || this.stopped || this.skipping) return;
    const choice = await this.deps.ask({
      kind: "aborted",
      item,
      reason: "",
    });
    if (choice === "stop") this.stop();
  }
}
