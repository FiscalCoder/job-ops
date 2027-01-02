import type {
  Browser,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import type { ApplyClient, QueueItem } from "../lib/api";
import { isWorkdayApply } from "../track/job-match";
import { errorText, TraceRecorder } from "../trace/recorder";
import { setSupervised, trackTab } from "../track/tabs";
import { attachDriver, formUrlFor, resumeFirst } from "./drivers";
import { GenericDriver } from "./generic-driver";
import { storedPlan } from "./stored-plan";
import { KeptAnswers } from "./kept-answers";
import {
  chosen,
  describeChoice,
  FINAL_STEP,
  helpPicking,
  isPaged,
  learnable,
  type Closely,
  type PageChoice,
  type PagedDriver,
  planPagedPage,
  siteHelp,
  takeDecline,
  toLogEntry,
} from "./run-page";
import {
  type Attached,
  allowedHost,
  attachTab,
  DETACHED,
  openForm,
  release,
  waitForTabSettled,
} from "./run-tab";
import { decisionEvent, pageCapture, watchPage } from "./run-trace";
import {
  holdReason,
  overstatesDegree,
  SENSITIVE,
} from "../unattended/gate";
import { answerDialogs, UNDOES } from "../unattended/dialogs";
import { type Notice, readNotice } from "./notice";
import { FINISHED_BY_YOU, handsOver } from "../unattended/hand-over";
import type { UnattendedHelp } from "../unattended/helper";
import { ACCOUNT_EXISTS, fillNewPasswords, readSignInLink } from "../unattended/form-password";
import { type Onward, readOnward } from "../unattended/page-parts";
import { captchaShowing, unsolvedCaptcha } from "../unattended/wall";
import { challengeAfterSubmit, imageCaptchaShowing } from "./challenge";
import { describeCodePage, frameSpot, fromFrame, readCodePage } from "./code-page";
import type { WallResult } from "../unattended/wall";
import { recipeHost, unlearn } from "./site-help";
import { refusedControl, refuseCookies } from "./cookie-banner";
import { takeoverSkipped } from "./takeover-policy";
import { isListPick, pickToForget } from "./pick-memory";
import {
  changedSince,
  type FillFrom,
  type NextAction,
  nextAction,
  type PlanEntry,
  type RunEvent,
  type RunState,
  reduce,
  type Step,
  startRun,
} from "./supervisor";
import {
  failed,
  type FillOutcome,
  type FormDriver,
  type ResumeFile,
  sleep,
  stillShown,
  TrustedDriver,
} from "./trusted";
import { READ_MS, within } from "./trusted";
import { describeUnclickable, readUnclickable, type Unclickable } from "./unclickable";
import { describeNoOnward, type NoOnward, readNoOnward } from "./no-onward";
import { describeUnseenErrors } from "./unseen-errors";
import { describeChallengeFrames, readChallengeFrames } from "./challenge-seen";
import { describeEmptied, type Emptied, readEmptied } from "./emptied";
import { onlyDialCode } from "./dial-code";
import { WorkdayDriver } from "./workday-driver";

// Kept importable from here, where they used to live.
export { allowedHost, openForm, waitForTabSettled } from "./run-tab";
export { learnable } from "./run-page";

/**
 * Runs one supervised application from the side panel: opens the posting, drives the
 * supervisor, fills through the driver, logs every finished step to the server, and stops at
 * review for you to click Submit. Lives in the side panel, so closing the panel stops the run.
 */

export interface RunView {
  readonly job: QueueItem;
  /** The run on the server (its Claude spend is asked for by this id). */
  readonly runId: string;
  readonly state: RunState;
  readonly action: NextAction;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly problems: readonly string[];
  /** Filled fields worth a look before you submit ("Notice period: Claude was unsure (40%)…"). */
  readonly checks: readonly string[];
  /**
   * Filled page by page (Workday, any company's site): the page being filled, whether it's the
   * last (Workday's Review), and which kind of site.
   */
  readonly page: {
    readonly step: string;
    readonly last: boolean;
    readonly system: "workday" | "generic";
  } | null;
  /** Every field of the page's plan, in fill order ("Fix a field" picks one of them). */
  readonly fields: readonly string[];
}

/** The entries in the order a run fills them. */
const inFillOrder = (entries: readonly PlanEntry[], resumeFirst: boolean) =>
  startRun(entries, { countdownSeconds: 0, resumeFirst }).steps.map((s) => s.entry);

const REVIEW_POLL_MS = 2_000;
/** A fill still busy after this long is a stall: the trace gets a snapshot. */
const STALL_MS = 20_000;
const DONE_STATES = new Set(["done", "skipped", "you-did-it"]);

interface StartOptions {
  readonly client: ApplyClient;
  readonly job: QueueItem;
  readonly countdownSeconds: number;
  readonly onChange: (view: RunView) => void;
  /** Autopilot: a field the fill can't set goes to Claude on the page by itself, once. */
  readonly autopilot?: boolean;
  /** Nobody's watching: it sends what's complete and holds (sends nothing) the rest. */
  readonly unattended?: UnattendedHelp;
}

/** Unattended: an application taking longer than this is held. */
const UNATTENDED_LIMIT_MS = 15 * 60_000;
const MAX_PAGES_SENT = 20;
/** The same fields started over so often without Next or Submit in between: it's going in circles. */
const MAX_SAME_FIELDS = 10;
/** Seconds a greyed-out Submit or Next gets to come alive. */
const ENABLE_TRIES = 10;
/** Seconds the page's Next or Submit is looked for after a notice over it was closed. */
const NOTICE_TRIES = 3;
/** What the server takes for one refused page. */
const MAX_REPAIR_FIELDS = 100;
/** How long a page may take to move on after Next, and to confirm after Submit. */
const NEXT_WAIT_MS = 30_000;
const SUBMIT_WAIT_MS = 60_000;
/** A thank-you page can look like a moved form before its words are drawn. */
const CONFIRM_FIRST_MS = 8_000;
/** arbeitnow's own apply form (arbeitnow.com, .co.uk, ...): JOIN's quick apply, finished by email link. */
const JOIN_QUICK_APPLY = /(^|\.)arbeitnow\.[a-z.]+$/;
const ERRORS_SHOW_MS = 4_000;
const ONWARD_POLL_MS = 1_500;
/** Next clicked this often on one page without it moving: something on it is refused. */
const MAX_SAME_PAGE = 3;

/** Records why the run couldn't start (with a snapshot when a page is open). */
async function failStart(
  trace: TraceRecorder,
  message: string,
  context: Record<string, string>,
  page?: Page,
): Promise<Error> {
  trace.event("error", message, { data: context });
  if (page) await trace.snapshot("couldn't start", pageCapture(page, null));
  await trace.close();
  return new Error(message);
}

/** A closed cookie banner slides or fades away. */
const BANNER_CLOSE_MS = 500;
/** Claude itself couldn't be asked: asking again at once only fails again. */
const CLAUDE_DOWN =
  /API key was rejected|Claude couldn['’]t be reached|daily Claude limit|no Claude login/i;
/** Claude's operate budget for the application is used up (the server's limit messages). */
const BUDGET_SPENT = /budget|cost limit/i;
/**
 * Only you can type these: a captcha, or a code sent to your email or phone. Claude never
 * tries them, and the page isn't read closely for them.
 */
const YOURS_TO_TYPE =
  /captcha|verification code|one[- ]time (pass(word|code)?|code)|\botp\b|security code|code (we|was) sent/i;
/** The page drew the field again mid-fill (its frame or context went away): worth one retry. */
const REDRAWN =
  /cannot find context|execution context was destroyed|detached frame|node is detached|target closed/i;
const REDRAW_SETTLE_MS = 800;
/** The site's own words that a Submit it was given went nowhere (Oracle). */
const NOT_SENT = /needs? to be fixed before you can submit/i;
/** The field's ref matches nothing now (the page re-rendered it: Oracle's address after Country). */
const NOT_FOUND = /field not found on the page/i;

/** Workday swaps a page's content in place: give the new one a moment to finish. */
const PAGE_SETTLE_MS = 1_500;

/**
 * Claude works a field by itself at most this often: a first try, then one with its result.
 * The second only for a required field: it filled 4 of 26 (Dec 2026) at about 30,000 tokens each,
 * worth it only when the form can't be sent without the field.
 */
const MAX_CLAUDE_TRIES = 2;

/** A text of yours (saved answer or resume) that now shows something else; its own formatting of yours isn't. */
export function changedBySite(step: Step, shown: string): boolean {
  if (!/^(text|textarea)$/.test(step.entry.type) || typeof step.value !== "string" || !/^(bank|resume):/.test(step.entry.source)) return false;
  const plain = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
  const [now, mine] = [plain(shown), plain(step.value)];
  // Dates and phone numbers are written many ways: only words are compared.
  if (!now || !mine || !/\p{L}{3}/u.test(mine)) return false;
  return !now.includes(mine) && !mine.includes(now);
}

export class RunController {
  private state: RunState;
  private busy = false;
  private notice: string | null = null;
  private problems: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private logged = new Set<number>();
  /** Claude's choices still showing as you review: remembered once you submit. */
  private readonly keptAnswers = new KeptAnswers();
  private resume: ResumeFile | null = null;
  private closed = false;

  /** The run is over (submitted, aborted or stopped); its view may still be on screen. */
  get ended(): boolean {
    return this.closed;
  }
  private reviewTraced = false;
  /** Workday: the wizard step the current steps belong to. */
  private pageStep = "";
  /** The resume upload goes first (systems that fill fields from it). */
  private readonly resumeFirst: boolean;
  /** Autopilot: unanswered fields go to Claude, drafts are approved, optional ones skipped. */
  private readonly autopilot: boolean;
  /** Pages Claude has read closely (by step): once per page, by itself or when you ask. */
  private readonly readClosely = new Set<string>();
  /** Pages read again by plain code (no Claude) after a field went missing: once per page. */
  private readonly rereadPlain = new Set<string>();
  /** Claude's read of a generic form's page, started with it: its plan, once it's back. */
  private early: { readonly step: string; readonly entries: PlanEntry[] } | null = null;
  /** Fields Claude's read of this page found that the reader doesn't see (a group of styled
   * radios with no label): kept when the page is planned again without Claude. */
  private claudeFound: { readonly step: string; readonly entries: PlanEntry[] } | null = null;
  /** How often each step went to Claude by itself: at most MAX_CLAUDE_TRIES (no loops). */
  private readonly escalated = new Map<number, number>();
  /** Optional fields that couldn't be filled and show nothing (by step number). */
  private readonly stillEmpty = new Set<number>();
  /** Claude's budget for this application is spent: no more hand-overs. */
  private claudeSpent = false;
  /** Autopilot checked this page's filled fields once at review (redone what didn't hold). */
  private rechecked = false;
  /** The site's plan is done and the page was read for fields it doesn't cover. */
  private restRead = false;
  private readonly stopWatching: () => void;

  private constructor(
    private readonly client: ApplyClient,
    private readonly job: QueueItem,
    private readonly runId: string,
    private readonly browser: Browser,
    /** The site's driver; the generic one once the site's plan is done (the rest of the page). */
    private driver: FormDriver,
    /** The site being filled: moves with you (Fill this page) and into Workday's application. */
    private startHost: string,
    private readonly tabId: number,
    entries: readonly PlanEntry[],
    runOptions: {
      countdownSeconds: number;
      resumeFirst: boolean;
      autopilot?: boolean;
    },
    private readonly onChange: (view: RunView) => void,
    private readonly trace: TraceRecorder,
    private readonly page: Page,
    private unattended: UnattendedHelp | null = null,
  ) {
    if (unattended)
      this.limit = setTimeout(
        () => void this.hold("It took longer than 15 minutes"),
        UNATTENDED_LIMIT_MS,
      );
    this.state = startRun(entries, runOptions);
    this.pageEntries = this.state.steps.map((s) => s.entry);
    this.resumeFirst = runOptions.resumeFirst;
    this.autopilot = runOptions.autopilot ?? false;
    this.startUrl = page.url();
    this.stopWatching = watchPage(page, trace);
    chrome.tabs.onRemoved.addListener(this.onTabRemoved);
  }

  private snapshot(reason: string): Promise<void> {
    return this.trace.snapshot(reason, pageCapture(this.page, this.driver));
  }

  static async start(
    options: StartOptions & {
      /** Fill this already-open tab (moved to the form first if needed) instead of a new one. */
      tabId?: number;
    },
  ): Promise<RunController> {
    const { client, job } = options;
    const posting = job.target.postingUrl;
    const ats = job.target.ats ?? "greenhouse";
    if (!posting) throw new Error("This job has no posting to apply on");
    const url = formUrlFor(ats, posting);
    const trace = new TraceRecorder(client, job.jobId);
    const context = { url, ats };
    trace.event("run-starting", `Opening the ${ats} form: ${url}`, {
      data: context,
    });
    let entries: PlanEntry[] = [];
    // No stored form to plan from yet (matched only just now): the page's own form is read.
    let noForm: string | null = null;
    try {
      const stored = await storedPlan(client, job.jobId);
      if ("missing" in stored) noForm = stored.missing;
      else ({ entries } = stored);
    } catch (error) {
      throw await failStart(
        trace,
        `Couldn't load the plan: ${errorText(error)}`,
        context,
      );
    }
    if (noForm !== null)
      trace.event(
        "fallback",
        `No plan from the ${ats} form (${noForm}): reading the page's own form instead`,
        { data: { ...context, why: noForm } },
      );
    let tab: chrome.tabs.Tab;
    try {
      tab = await openForm(url, options.tabId);
    } catch (error) {
      throw await failStart(trace, errorText(error), context);
    }
    if (tab.id === undefined)
      throw await failStart(trace, "Couldn't open the posting", context);
    // Its system's driver first; no form of that kind on the page (Okta's own careers page
    // behind a Greenhouse posting): the generic reader, planning the page as it is.
    let generic = false;
    return RunController.launch({
      ...options,
      trace,
      context,
      tabId: tab.id,
      attach: async (page) => {
        const driver = noForm === null ? await attachDriver(ats, page) : null;
        if (driver) return driver;
        const fallback = await GenericDriver.attach(page);
        if (!fallback) return null;
        generic = true;
        helpPicking(fallback, client, job.jobId);
        if (noForm === null)
          trace.event(
            "fallback",
            `No ${ats} form on ${page.url()}: reading the page's own form instead`,
            { data: { ats, url: page.url() } },
          );
        return fallback;
      },
      plan: (driver) =>
        generic
          ? planPagedPage(client, job.jobId, driver as PagedDriver)
          : Promise.resolve(entries),
      // Read from the page, the resume goes first, as on any company's page.
      resumeFirst: () => generic || resumeFirst(ats),
    });
  }

  /**
   * Fills the application in the tab you're on (Workday after you sign in, or any company's own
   * page), one page at a time: each page is planned when it opens, and you continue yourself.
   */
  static async startPaged(
    options: StartOptions & { tabId: number; system: "workday" | "generic" },
  ): Promise<RunController> {
    const { client, job, tabId, system } = options;
    const url = (await chrome.tabs.get(tabId)).url ?? "";
    const trace = new TraceRecorder(client, job.jobId);
    const context = { url, ats: system };
    trace.event(
      "run-starting",
      `Filling the ${system === "workday" ? "Workday application" : "application on the company's site"}: ${url}`,
      { data: context },
    );
    await chrome.tabs.update(tabId, { active: true });
    return RunController.launch({
      ...options,
      trace,
      context,
      attach: async (page) => {
        if (system === "workday") {
          const driver = await WorkdayDriver.attach(page);
          if (driver) helpPicking(driver, client, job.jobId);
          return driver;
        }
        const driver = await GenericDriver.attach(page);
        if (driver) helpPicking(driver, client, job.jobId);
        return driver;
      },
      plan: (driver) => planPagedPage(client, job.jobId, driver as PagedDriver),
      // Workday fills My Experience from the resume, so it goes before anything typed.
      resumeFirst: true,
    });
  }

  /** Attaches to the form's tab, plans, starts the run on the server, and begins filling. */
  private static async launch(options: {
    client: ApplyClient;
    job: QueueItem;
    countdownSeconds: number;
    onChange: (view: RunView) => void;
    trace: TraceRecorder;
    context: Record<string, string>;
    tabId: number;
    attach: (page: Page) => Promise<FormDriver | null>;
    plan: (driver: FormDriver) => Promise<PlanEntry[]>;
    /** Decided once the form is attached (the driver found decides it). */
    resumeFirst: boolean | (() => boolean);
    autopilot?: boolean;
    unattended?: UnattendedHelp;
  }): Promise<RunController> {
    const { client, job, trace, context, tabId } = options;
    await trackTab(tabId, job.jobId);
    // The run records this tab itself; manual-application recording stays out of it.
    await setSupervised(tabId, true);
    let attached: Attached;
    const prepare = options.unattended
      ? (page: Page) => answerDialogs(page, (what) => trace.event("decision", what))
      : undefined;
    try {
      attached = await attachTab(tabId, options.attach, prepare).catch(
        async (error: unknown) => {
          // The page moved on while being read (a redirect): read it again once it settles.
          if (!DETACHED.test(errorText(error))) throw error;
          await waitForTabSettled(tabId);
          return attachTab(tabId, options.attach, prepare);
        },
      );
    } catch (error) {
      await setSupervised(tabId, false);
      throw await failStart(
        trace,
        `Couldn't read the form: ${errorText(error)}`,
        context,
      );
    }
    const { browser, page, driver } = attached;
    // Any system: this site's saved steps and Claude, for fields the driver can't fill itself.
    if (page && driver instanceof TrustedDriver)
      driver.help = await siteHelp(client, job.jobId, recipeHost(page.url()));
    if (!page || !driver) {
      const error = await failStart(
        trace,
        "No application form on the page (it may have closed)",
        context,
        page,
      );
      await release(browser, tabId);
      throw error;
    }
    let entries: PlanEntry[];
    let run: { id: string };
    try {
      entries = await options.plan(driver);
      run = await client.startRun(job.jobId);
    } catch (error) {
      const refused = await failStart(
        trace,
        `Couldn't start the run: ${errorText(error)}`,
        context,
        page,
      );
      await release(browser, tabId);
      throw refused;
    }
    trace.setRun(run.id);
    trace.event(
      "run-started",
      `Run started on ${page.url()} with ${entries.length} plan entries`,
      {
        data: {
          url: page.url(),
          entries: entries.length,
          countdownSeconds: options.countdownSeconds,
        },
      },
    );
    const controller = new RunController(
      client,
      job,
      run.id,
      browser,
      driver,
      new URL(page.url()).host,
      tabId,
      entries,
      {
        countdownSeconds: options.countdownSeconds,
        resumeFirst:
          typeof options.resumeFirst === "function"
            ? options.resumeFirst()
            : options.resumeFirst,
        autopilot: options.autopilot ?? false,
      },
      options.onChange,
      trace,
      page,
      options.unattended ?? null,
    );
    if (isPaged(driver)) {
      controller.pageStep = await driver.step();
      controller.readAlongside();
    }
    void controller.snapshot("start");
    void controller.loop();
    return controller;
  }

  view(): RunView {
    return {
      job: this.job,
      runId: this.runId,
      state: this.state,
      action: nextAction(this.state),
      busy: this.busy,
      notice: this.notice,
      problems: this.problems,
      checks: this.state.steps
        .filter((s) => s.state === "done" && s.entry.check)
        .map((s) => `${s.entry.label}: ${s.entry.check}`),
      page: this.wizard
        ? {
            step: this.pageStep,
            last:
              this.wizard.system === "workday" &&
              FINAL_STEP.test(this.pageStep),
            system: this.wizard.system,
          }
        : null,
      fields: this.pageEntries.map((e) => e.label),
    };
  }

  /** The page's whole plan (not just the steps of a "Fill from" or "Fix a field" pass). */
  private pageEntries: readonly PlanEntry[] = [];
  /** What the page's plan left out (skipped as optional): the page's repair may still need it. */
  private pageSkipped: readonly PlanEntry[] = [];

  private get wizard(): PagedDriver | null {
    return isPaged(this.driver) ? this.driver : null;
  }

  /** What each open field showed when you paused (by step number). */
  private shownAtPause: Map<number, string> | null = null;

  /** The fields not filled yet and what each shows now. */
  private async shownOpenFields(): Promise<Map<number, string>> {
    const shown = new Map<number, string>();
    for (const step of this.state.steps.slice(this.state.cursor)) {
      if (step.state === "running" || step.entry.type === "file") continue;
      const value = await this.driver.readBack(step.entry).catch(() => null);
      if (value !== null) shown.set(step.seq, value);
    }
    return shown;
  }

  /**
   * Resume after a pause: fields you changed meanwhile are yours and aren't filled over; the
   * run goes on from the first one still open.
   */
  private async resumeKeepingYourChanges(before: Map<number, string>) {
    this.busy = true;
    this.emit();
    try {
      const changed = changedSince(before, await this.shownOpenFields());
      if (changed.length) {
        const labels = this.state.steps
          .filter((s) => changed.includes(s.seq))
          .map((s) => s.entry.label);
        this.trace.event(
          "decision",
          `You changed ${changed.length} field(s) while paused; kept as yours: ${labels.join(", ").slice(0, 300)}`,
          { data: { seqs: changed } },
        );
        for (const step of this.state.steps)
          if (changed.includes(step.seq) && isListPick(step)) {
            const value = Array.isArray(step.value) ? step.value[0] : step.value;
            if (typeof value === "string" && value.trim()) this.forgetPick(step, value);
          }
        this.apply({ type: "changed-by-you", seqs: changed });
      }
    } finally {
      this.busy = false;
    }
    this.apply({ type: "resume" });
    void this.loop();
  }

  /** Your controls from the side panel. */
  dispatch(event: RunEvent): void {
    if (event.type === "resume" && this.shownAtPause && !this.busy) {
      const before = this.shownAtPause;
      this.shownAtPause = null;
      this.trace.event("decision", "You resumed the run");
      void this.resumeKeepingYourChanges(before);
      return;
    }
    if (event.type === "pause" && !this.state.paused)
      void this.shownOpenFields().then((shown) => {
        if (this.state.paused) this.shownAtPause = shown;
      });
    // Skip while the field is being filled: it's skipped now; what the fill is doing on the page
    // ends first (Claude stops at once), then the run goes on (fill() continues it).
    const skipMidway =
      event.type === "skip" &&
      this.busy &&
      this.state.steps[this.state.cursor]?.state === "running";
    if (
      this.busy &&
      !skipMidway &&
      event.type !== "pause" &&
      event.type !== "abort" &&
      event.type !== "submitted"
    )
      return;
    const current =
      this.state.phase === "filling" ? this.state.steps[this.state.cursor] : undefined;
    // You corrected what a list pick chose: it's forgotten, not reused on the next form.
    const corrected = pickToForget(event, current);
    if (current && corrected) this.forgetPick(current, corrected);
    const decision = decisionEvent(event, current);
    if (decision)
      this.trace.event("decision", decision.message, {
        data: decision.data,
        ...(decision.stepSeq ? { stepSeq: decision.stepSeq } : {}),
      });
    this.apply(event);
    if (skipMidway) {
      this.notice = "Skipped. The next field starts once the page finishes what it was doing.";
      this.emit();
      return;
    }
    void this.loop();
  }

  /** Forgets a list pick you corrected (never fails the run). */
  private forgetPick(step: Step, value: string): void {
    void this.client
      .forgetPick(this.job.jobId, { label: step.entry.label, value })
      .then(({ forgotten }) => {
        if (forgotten)
          this.trace.event(
            "decision",
            `Forgot the list pick "${value.slice(0, 80)}" for "${step.entry.label.slice(0, 80)}": you corrected it`,
            { stepSeq: step.seq },
          );
      })
      .catch(() => {});
  }

  /** You skipped this step while it was being filled: its result no longer counts. */
  private leftBehind(step: Step): boolean {
    return this.currentSeq() !== step.seq;
  }

  private apply(event: RunEvent) {
    this.state = reduce(this.state, event);
    void this.logFinishedSteps();
  }

  private async logFinishedSteps() {
    const finished = this.state.steps.filter(
      (s) => DONE_STATES.has(s.state) && !this.logged.has(s.seq),
    );
    // All claimed before the first wait: a second call meanwhile mustn't log them again.
    for (const step of finished) this.logged.add(step.seq);
    // Filled again later, a field counts as it ended up.
    for (const step of finished) this.settledSteps.set(step.entry.ref, step);
    for (const step of finished) {
      await this.client
        .logAction(this.runId, toLogEntry(step))
        .catch((error: unknown) => {
          this.notice =
            "Couldn't save a step to the run log (the fill continues)";
          this.trace.event(
            "error",
            `Couldn't log step ${step.seq}: ${errorText(error)}`,
            { stepSeq: step.seq },
          );
        });
      if (learnable(step)) await this.remember(step);
    }
  }

  /** Your answer to a form question, kept for the next form that asks it. */
  private async remember(step: Step) {
    const typed = step.decision === "you-did-it";
    const value = typed
      ? (await this.driver.readBack(step.entry).catch(() => "")).trim()
      : step.value;
    if (!value || (Array.isArray(value) && value.length === 0)) return;
    await this.client
      .learn({
        jobId: this.job.jobId,
        label: step.entry.label,
        type: step.entry.type,
        value,
        how: typed ? "typed" : "edited",
      })
      .catch((error: unknown) =>
        this.trace.event(
          "error",
          `Couldn't remember your answer to step ${step.seq}: ${errorText(error)}`,
          { stepSeq: step.seq },
        ),
      );
  }

  private emit() {
    if (!this.closed) this.onChange(this.view());
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loop(): Promise<void> {
    this.clearTimer();
    // Claude's read of the page came back: taken between fields (never while paused).
    if (this.early && !this.busy && !this.state.paused && (await this.takeEarly())) return;
    const action = nextAction(this.state);
    this.emit();
    switch (action.kind) {
      case "countdown": {
        await this.mark(
          action.step,
          `${action.seconds}s · ${action.step.entry.source}`,
        );
        const seq = action.step.seq;
        this.timer = setTimeout(() => {
          if (
            nextAction(this.state).kind === "countdown" &&
            this.currentSeq() === seq
          ) {
            this.apply({ type: "countdown-finished" });
            void this.loop();
          }
        }, action.seconds * 1000);
        return;
      }
      case "wait-for-you":
        // Autopilot: a required field with no answer of yours goes to Claude with your saved
        // answers; an optional one is left empty; Claude's drafted answers and consents are
        // approved (you check the page before you submit).
        if (this.autopilotDecides(action.step)) return this.loop();
        if (this.unattended)
          return this.hold(
            `"${action.step.entry.label}" needs you: ${action.step.note ?? "no saved answer"}`,
          );
        await this.mark(
          action.step,
          action.step.note ? "needs you" : "waiting for your click",
        );
        this.timer = setTimeout(() => void this.watchPage(), REVIEW_POLL_MS);
        return;
      case "fill":
        return this.fill(action.step);
      case "review":
        if (await this.fillTheRest()) return this.loop();
        if (await this.recheck()) return this.loop();
        if (await this.saveEntries()) return this.loop();
        if (await this.fillNewFields()) return;
        if (this.wizard instanceof GenericDriver && (await this.wizard.cancelEmailEdit().catch(() => false)))
          this.trace.event("decision", "The account's email was left open for editing: cancelled, its address stays");
        await this.driver.highlight(
          null,
          this.wizard?.system === "generic"
            ? "Apply Copilot: check this page, then continue or submit yourself"
            : this.morePages()
              ? "Apply Copilot: check this page, then click Save and Continue"
              : "Apply Copilot: review the form, then click Submit yourself",
        );
        await this.newAccountPassword();
        this.problems = [
          // Only what the page still says a moment later: a late check takes back its message.
          ...(await stillShown(
            this.driver,
            (await this.driver.problems()).filter((p) => !this.answeredProblems.includes(p)),
          )),
          ...(await this.emptiedFields()),
        ];
        await this.traceEmptied();
        if (!this.reviewTraced) {
          this.reviewTraced = true;
          this.trace.event(
            "review",
            this.problems.length
              ? `At review with ${this.problems.length} problem(s)`
              : this.morePages()
                ? `Page "${this.pageStep}" done: waiting for you to click Save and Continue`
                : "At review: waiting for you to click Submit",
            { data: { problems: this.problems, page: this.pageStep } },
          );
          void this.snapshot("review");
        }
        this.emit();
        if (await this.repairPage()) return;
        if (this.unattended) return this.sendOn(this.unattended);
        this.timer = setTimeout(
          () => void this.checkSubmitted(),
          REVIEW_POLL_MS,
        );
        return;
      case "finished":
        return this.finish();
      case "paused":
        this.timer = setTimeout(() => void this.watchPaused(), REVIEW_POLL_MS);
        return;
    }
  }

  /** Unattended: every finished field of the page on screen, as it ended up. */
  private readonly settledSteps = new Map<string, Step>();
  private readonly limit: ReturnType<typeof setTimeout> | null = null;
  private pagesSent = 0;
  private samePage = 0;
  /** Set from looking for Next or Submit until what the click led to is known: nothing else goes on meanwhile. */
  private onward: object | null = null;
  /** How often each page's fields were started since the last Next or Submit. */
  private readonly started = new Map<string, number>();
  /** Submit was clicked: from here it's never clicked again unless the site moves on itself. */
  private sent = false;
  private holding = false;

  /** Page problems already dealt with: some sites (Workday) show them until Next works. */
  private answeredProblems: readonly string[] = [];
  /** Pages Claude gave fixes for: once each. */
  private readonly repaired = new Set<string>();

  /**
   * An answer brought up questions the page didn't have when it was read ("Yes, I'm eligible" →
   * "Do you need sponsorship?"): planned and filled like the others. A read counts them as known,
   * so this ends.
   */
  private async fillNewFields(): Promise<boolean> {
    const wizard = this.wizard;
    if (!wizard || this.state.paused || (wizard.system === "workday" && !this.morePages()))
      return false;
    const fresh = new Set(await wizard.newFields().catch(() => []));
    if (!fresh.size) return false;
    const planned = await planPagedPage(
      this.client, this.job.jobId, wizard, false, undefined, false,
    ).catch((error: unknown) => {
      this.trace.event("error", `Couldn't plan the page's new questions: ${errorText(error)}`);
      return [];
    });
    // Also what the site drew after that look but before this read (the read counts it as known
    // from now on): a field the page's plan never had, filled or left out, is new too.
    const known = new Set([...this.pageEntries, ...this.pageSkipped].map((e) => e.ref));
    const entries = planned.filter(
      (e) => fresh.has(e.ref) || (!known.has(e.ref) && e.status !== "skip"),
    );
    if (!entries.length) return false;
    this.trace.event(
      "decision",
      `The page now also asks: ${entries.map((e) => `"${e.label}"`).join(", ").slice(0, 400)}`,
      { data: { refs: entries.map((e) => e.ref) } },
    );
    this.answeredProblems = await wizard.problems();
    await this.nextPage(this.pageStep, undefined, false, undefined, {
      entries,
      all: [...this.pageEntries, ...entries],
    });
    return true;
  }

  /**
   * Unattended, and the page says something is wrong: Claude reads what it says and the fields,
   * and replies which to set to what; this run sets them as any other answer. Once per page, and
   * never after Submit.
   */
  private async repairPage(): Promise<boolean> {
    if (
      !this.unattended || !this.wizard || this.sent || this.claudeSpent || !this.problems.length ||
      this.state.paused || this.repaired.has(this.pageStep)
    )
      return false;
    this.repaired.add(this.pageStep);
    const asked = this.pageEntries.filter(
      (e) => e.type !== "file" && e.actionClass !== "protected" && !Array.isArray(e.value),
    ).slice(0, MAX_REPAIR_FIELDS);
    asked.push(...(await this.skippedForRepair(asked)));
    if (!asked.length) return false;
    try {
      const fields = [];
      for (const e of asked)
        fields.push({
          ref: e.ref,
          label: e.label.slice(0, 500),
          kind: e.type,
          required: e.required,
          options: (e.optionValues ?? []).slice(0, 500).map((o) => o.slice(0, 300)),
          shown: (await this.driver.readBack(e).catch(() => "")).slice(0, 2_000),
        });
      const { fixes, why } = await this.client.repair(this.job.jobId, {
        errors: this.problems.slice(0, 20).map((p) => p.slice(0, 500)),
        fields,
      });
      const entries = fixes.flatMap(({ ref, value }) => {
        const entry = asked.find((e) => e.ref === ref);
        if (!entry) return [];
        // An unverified claim stays marked as one: it still holds the application.
        const { reason: _reason, ...rest } = entry;
        const option = entry.optionValues?.find((o) => o.slice(0, 300) === value);
        return [{ ...rest, status: "fill" as const, value: option ?? value, source: "claude:repair" }];
      });
      if (!entries.length) return false;
      this.trace.event(
        "decision",
        `The site refused the page; filling ${entries.map((e) => `"${e.label}"`).join(", ").slice(0, 300)} as Claude worked out (${why.slice(0, 200)})`,
      );
      this.answeredProblems = await this.driver.problems();
      const fixed = new Map(entries.map((e) => [e.ref, e]));
      await this.nextPage(this.pageStep, undefined, false, undefined, {
        entries,
        all: [
          ...this.pageEntries.map((e) => fixed.get(e.ref) ?? e),
          ...entries.filter((e) => !this.pageEntries.some((p) => p.ref === e.ref)),
        ],
      });
      return true;
    } catch (error) {
      this.trace.event("error", `Claude couldn't work out this page's problem: ${errorText(error)}`);
      return false;
    }
  }

  /**
   * A field the plan skipped as optional may be the one the site refuses the page for: a
   * required Yes/No question the reader named by its own first choice ("Yes", not required).
   * Left out of the repair's list, Claude found "no ref to fix" and the application was held.
   * The skipped fields still on the page (not hidden ones, uploads or protected ones) are
   * offered after the rest, with the choices the page shows now.
   */
  private async skippedForRepair(asked: readonly PlanEntry[]): Promise<PlanEntry[]> {
    const have = new Set(asked.map((e) => e.ref));
    const skipped = this.pageSkipped.filter(
      (e) =>
        !have.has(e.ref) && e.source !== "hidden" && e.type !== "file" && e.actionClass !== "protected",
    );
    const room = MAX_REPAIR_FIELDS - asked.length;
    if (!skipped.length || room <= 0 || !this.wizard) return [];
    const read: readonly { readonly ref: string; readonly options: readonly string[] }[] =
      (await this.wizard.readPage().catch(() => null))?.fields ?? [];
    const there = skipped.flatMap((e) => {
      const field = read.find((f) => f.ref === e.ref);
      if (!field) return [];
      return [{ ...e, optionValues: field.options.length ? [...field.options] : e.optionValues }];
    });
    if (there.length)
      this.trace.event(
        "decision",
        `The site refused the page: ${there.length} field(s) the plan skipped are asked about too (${there.map((e) => `"${e.label}"`).join(", ").slice(0, 200)})`,
        { data: { refs: there.map((e) => e.ref) } },
      );
    return there.slice(0, room);
  }

  /** Autopilot gave up on this run (it stopped responding): nothing more is filled or sent. */
  abandon(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    if (this.limit) clearTimeout(this.limit);
    this.stopWatching();
    chrome.tabs.onRemoved.removeListener(this.onTabRemoved);
    void release(this.browser, this.tabId).catch(() => undefined);
  }

  /** Unattended: ends the run with nothing more sent, and why. */
  private async hold(reason: string): Promise<void> {
    if (!this.unattended || this.closed || this.holding) return;
    this.holding = true;
    this.clearTimer();
    if (NOT_SENT.test(reason)) this.sent = false;
    this.trace.event(
      "held",
      this.sent ? `Submit clicked, not confirmed: ${reason}` : `Held, nothing sent: ${reason}`,
      { data: { reason, sent: this.sent } },
    );
    await this.unattended
      .attempt(this.runId, this.sent ? "unconfirmed" : "held", reason)
      .catch((error: unknown) =>
        this.trace.event("error", `Couldn't save why it was held: ${errorText(error)}`),
      );
    if (!this.closed && !this.sent && this.unattended.stays && handsOver(reason)) return this.overToYou(this.unattended, reason);
    if (!this.closed) this.dispatch({ type: "abort" });
  }

  /** Unattended: an application form that also makes an account (Avature) gets the site's own password. */
  private async newAccountPassword(): Promise<void> {
    if (!this.unattended || !(this.driver instanceof TrustedDriver)) return;
    const { sitePassword } = this.unattended;
    const { page, frame } = this.driver.where();
    const count = await fillNewPasswords(page, frame, sitePassword).catch((error: unknown) => {
      this.trace.event("error", `Couldn't set the new account's password: ${errorText(error)}`);
      return 0;
    });
    if (!count) return;
    this.trace.event("account", `Set a password for a new account on ${new URL(frame.url()).hostname}`);
    if (!this.signedInInstead) this.signInPage = await frame.evaluate(readSignInLink).catch(() => null);
  }

  /** The sign-in of the site whose form is making an account; the page the form began on. */
  private signInPage: string | null = null;
  private signedInInstead = false;
  private startUrl = "";

  /**
   * The form was making an account and the site says you have one: signed in to (a new password
   * through its "Forgot your password?" when ours isn't the one), then the form from its start.
   * Once per run, and never after Submit.
   */
  private async signInInstead(help: UnattendedHelp): Promise<boolean> {
    const { signInPage } = this;
    if (!signInPage || this.signedInInstead || this.sent) return false;
    const said = this.state.steps.length
      ? this.problems.join(" ")
      : await this.page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    if (!ACCOUNT_EXISTS.test(said)) return false;
    this.signedInInstead = true;
    const { hostname } = new URL(signInPage);
    this.trace.event("account", `You already have an account on ${hostname}: signing in, then the form from its start`);
    const stopped = () => this.closed || this.holding;
    const since = new Date();
    await this.page.goto(signInPage, { waitUntil: "domcontentloaded" }).catch(() => null);
    await sleep(PAGE_SETTLE_MS);
    const wall = await help.pass(this.page, this.trace, { since, stopped, accountExists: true });
    if (stopped()) return true;
    if (wall.kind !== "passed") {
      await this.hold(wall.kind === "held" ? wall.reason : `You already have an account on ${hostname}, and its sign-in didn't show`);
      return true;
    }
    await this.page.goto(this.startUrl, { waitUntil: "domcontentloaded" }).catch(() => null);
    await sleep(PAGE_SETTLE_MS);
    if (stopped()) return true;
    this.samePage = 0;
    this.settledSteps.clear();
    this.repaired.clear();
    const { wizard } = this;
    if (wizard instanceof GenericDriver) {
      wizard.startOver();
      await wizard.findFormFrame();
    }
    await this.nextPage((await wizard?.step()) || "this page");
    return true;
  }

  /**
   * Unattended, the page is filled: sends it on when nothing on it would have needed you.
   * "sending" is saved before Submit is clicked, so it can't be sent twice, even after a crash.
   */
  /** Set once a stuck form was left to you. */
  private handedFrom: UnattendedHelp | null = null;

  /** From here it's a run you watch: it fills the pages you go on to, and every click that sends is yours. */
  private overToYou(help: UnattendedHelp, reason: string): void {
    if (this.limit) clearTimeout(this.limit);
    this.handedFrom = help;
    this.unattended = null;
    this.holding = false;
    // What it got stuck on is yours: Claude isn't paid to try it again.
    const waits = nextAction(this.state);
    if (waits.kind === "wait-for-you") this.escalated.set(waits.step.seq, MAX_CLAUDE_TRIES);
    this.trace.event("handed-over", `Left open for you: ${reason}`);
    // auto-apply's round reads it here (apply.ts).
    document.documentElement.dataset.handedOver = reason;
    this.timer = setTimeout(() => void this.loop(), REVIEW_POLL_MS);
  }

  get isYours(): boolean {
    return this.handedFrom !== null;
  }

  private async sendOn(help: UnattendedHelp): Promise<void> {
    if (this.onward) return;
    // A field is being filled (Claude's read alongside came back while the review waited on the
    // page's repair): Next clicked now saved a half-typed entry. That fill comes back to review
    // and sends the page then.
    if (this.busy || this.state.phase === "filling") {
      this.trace.event("decision", "Next or Submit waits: a field on this page is still being filled");
      return;
    }
    const turn = {};
    this.onward = turn;
    try {
      if (this.tabClosed) return await this.hold("The form's tab was closed");
      // A page after Submit that isn't the form or a confirmation: nothing here is ours to send.
      // A security check shown instead of the site's answer is named, so it isn't taken for a silent site.
      if (this.sent && !this.state.steps.length && (await challengeAfterSubmit(this.page)))
        return await this.hold("No confirmation after Submit: a captcha on the page isn't solved");
      // The page after Submit drew its thanks only after it was read as moved on (a footer's
      // heading first): planned as empty, it's read once more for the confirmation before the hold.
      if (
        this.sent &&
        !this.state.steps.length &&
        !JOIN_QUICK_APPLY.test(new URL(this.page.url()).hostname) &&
        (await this.driver.submitted())
      ) {
        this.trace.event("decision", `The page after Submit reads as a confirmation once drawn: "${this.pageStep}"`);
        await help.attempt(this.runId, "submitted").catch((error: unknown) =>
          this.trace.event("error", `Couldn't save that it was sent: ${errorText(error)}`),
        );
        this.apply({ type: "submitted" });
        this.onward = null;
        return this.loop();
      }
      if (this.sent && this.state.steps.length === 0) await this.traceUnseenErrors();
      if (this.sent && !this.state.steps.length)
        return await this.hold("No confirmation after Submit");
      if (await this.signInInstead(help)) return;
      const why = holdReason([...this.settledSteps.values()], this.problems);
      if (why) return await this.hold(why);
      for (const step of this.settledSteps.values())
        if (step.state === "done" && overstatesDegree(step, await this.driver.readBack(step.entry)))
          return await this.hold(`"${step.entry.label}" was set to a doctorate for a diploma`);
      if (await this.driver.submitted())
        return await this.hold("The page already reads as applied");
      if (++this.pagesSent > MAX_PAGES_SENT)
        return await this.hold(`Still not done after ${MAX_PAGES_SENT} pages`);
      const { page, frame } = (this.driver as TrustedDriver).where();
      if (await captchaShowing(page)) return await this.hold("The form shows a captcha");
      // A captcha drawn as a picture of text has no frame to see it by: held, never sent to be refused.
      if (await imageCaptchaShowing(page))
        return await this.hold("The form shows a captcha: a picture of text to type");
      let button: Onward | null = await frame.evaluate(readOnward);
      // Greyed out or hidden until the page has loaded or taken the upload (Workday's Review, Avature).
      for (let i = 0; (!button || button.disabled) && i < ENABLE_TRIES; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (this.closed || this.holding) return;
        button = await frame.evaluate(readOnward);
      }
      // Still none: a notice over the page that only informs (a "Before submitting" box with an OK)
      // may hide it. That notice is closed once, as a person would, and the button read again.
      if (!button) button = await this.pastNotice(frame);
      if (!button) await this.traceNoOnward(frame);
      if (!button) return await this.hold("No Next or Submit button found");
      if (button.disabled)
        return await this.hold(`"${button.text}" can't be clicked: the form isn't complete`);
      // A job page's own Apply with nothing filled leads to the form: clicked on as a Next, so
      // the application is never saved as sending or sent by it.
      if (button.kind === "submit" && button.jobPage) {
        this.trace.event("decision", `"${button.text}" is the job page's Apply with nothing filled: clicked as Next, not Submit`);
        button = { ...button, kind: "next" };
      }
      // A look run (self-heal) has seen every step once it's here: the form is never sent.
      if (button.kind === "submit" && help.looking)
        return await this.hold(`Look run: stopped before "${button.text}", the final Submit`);
      if (button.kind === "submit") {
        // Submit is clicked once, so never with something on the page still marked wrong.
        this.problems = await this.driver.problems();
        if (this.problems.length) {
          if (await this.repairPage()) return;
          return await this.hold(`The page says: ${this.problems[0]}`);
        }
        if (!(await help.attempt(this.runId, "sending")))
          return await this.hold("This application may already have been sent");
        this.sent = true;
      }
      if (this.closed || this.holding) return;
      this.trace.event("send", `Clicking "${button.text}" on "${this.pageStep || page.url()}"`, {
        data: { ...button, url: page.url() },
      });
      const since = new Date();
      await this.clearCookieBanner();
      if (this.closed || this.holding) return;
      this.answeredProblems = [];
      this.started.clear();
      await frame.click("[data-ac-send]").catch(async (error: unknown) => {
        await this.traceUnclickable(frame, button.text, error);
        throw error;
      });
      await this.afterOnward(help, button.kind, since);
    } catch (error) {
      await this.hold(`Something went wrong: ${errorText(error)}`);
    } finally {
      if (this.onward === turn) this.onward = null;
    }
  }

  /**
   * The Next or Submit click threw before reaching the page ("not clickable"): what the button
   * was like then is told before the hold, so the trace says if it was hidden, out of reach or
   * behind a form opened over the page. Nothing is clicked here; a read that fails adds nothing.
   */
  private async traceUnclickable(
    frame: { evaluate: (read: typeof readUnclickable) => Promise<Unclickable | null> },
    text: string,
    error: unknown,
  ): Promise<void> {
    const seen = await within(() => frame.evaluate(readUnclickable), READ_MS).catch(() => undefined);
    if (seen === undefined) return;
    this.trace.event("unclickable", describeUnclickable(seen, text), {
      data: { ...seen, error: errorText(error) },
    });
  }

  /**
   * No Next or Submit found: an open notice that asks nothing (only OK or a close, no field, no words
   * that undo or claim anything) is closed, and the page's button read again for a few seconds.
   * Null when there's no such notice or no button showed after it; the hold then comes as before.
   */
  private async pastNotice(frame: {
    evaluate: {
      (read: typeof readNotice, sensitive: string, undoes: string): Promise<Notice | null>;
      (read: typeof readOnward): Promise<Onward | null>;
    };
    click: (selector: string) => Promise<void>;
  }): Promise<Onward | null> {
    const notice = await within(
      () => frame.evaluate(readNotice, SENSITIVE.source, UNDOES.source),
      READ_MS,
    ).catch(() => null);
    if (!notice || typeof notice.button !== "string" || this.closed || this.holding) return null;
    this.trace.event("decision", `Closed a notice over the page ("${notice.title}") with "${notice.button}", to reach its Next or Submit`, {
      data: notice,
    });
    if (!(await frame.click("[data-ac-notice]").then(() => true, () => false))) return null;
    for (let i = 0; i < NOTICE_TRIES; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      if (this.closed || this.holding) return null;
      const button = await frame.evaluate(readOnward).catch(() => null);
      if (button) return button;
    }
    return null;
  }

  /**
   * No Next or Submit found on a filled page: the page's buttons as the finder saw them are told
   * before the hold, so the trace says what the send button was like (its words, where it sits,
   * shown or not). Nothing is clicked here; a read that fails adds nothing.
   */
  private async traceNoOnward(frame: { evaluate: (read: typeof readNoOnward) => Promise<NoOnward> }): Promise<void> {
    const seen = await within(() => frame.evaluate(readNoOnward), READ_MS).catch(() => undefined);
    if (!seen || this.closed || this.holding) return;
    this.trace.event("no-onward", describeNoOnward(seen), { data: seen });
  }

  /**
   * Before a hold on "No confirmation after Submit": what the page shows that the driver's error
   * selector doesn't read (a site's own validation class), fields it marks invalid and its headings,
   * so the trace tells a refusal unseen from a confirmation in unknown words. Adds nothing otherwise.
   */
  private async traceUnseenErrors(): Promise<void> {
    const read = (this.driver as Partial<TrustedDriver>).unseenErrors;
    const seen = await read?.call(this.driver).catch(() => null);
    if (!seen || this.closed || this.holding) return;
    this.trace.event("after-submit", describeUnseenErrors(seen), { data: seen });
  }

  /**
   * Before a hold on "The site refused the page: CAPTCHA on the page": where the challenge frame
   * sits (in the window or off it, on top or covered, its opacity), whether the tab was seen and
   * focused, and whether the captcha holds an answer, so the trace tells a challenge shown to a
   * person from one only counted as shown. Adds nothing when the page can't be read.
   */
  private async traceChallenge(waited: number): Promise<void> {
    const frame = (this.driver as Partial<TrustedDriver>).where?.().frame;
    if (!frame) return;
    const seen = await within(() => frame.evaluate(readChallengeFrames), READ_MS).catch(() => null);
    if (!seen || this.closed || this.holding) return;
    this.trace.event("captcha-seen", describeChallengeFrames(seen, waited), { data: seen });
  }

  /**
   * Before a hold on what came after the click (a sign-in, a code): an emailed code's page still
   * showing is told first, its boxes, its button and what a click on it reaches (never the code).
   */
  private async traceCodePage(): Promise<void> {
    const code = await readCodePage(this.page).catch(() => null);
    if (code) this.trace.event("code-page", describeCodePage(code), { data: code });
  }

  /**
   * Tried only when the page-wide look found nothing: an emailed code in the form's own frame.
   * That look reads the page and its first five frames, so a form embedded deeper (in a frame
   * inside a frame, after the page's other frames) or under a company page with a sign-in box of
   * its own showed its code unseen, and Submit was held as refused. Only a code is passed here.
   */
  private async passInForm(
    help: UnattendedHelp,
    since: Date,
    stopped: () => boolean,
    first: WallResult,
  ): Promise<WallResult> {
    if (first.kind !== "none" || stopped()) return first;
    const frame = (this.driver as Partial<TrustedDriver>).where?.().frame;
    if (!frame || frame.detached || frame === this.page.mainFrame()) return first;
    const spot = frameSpot(this.page, frame);
    const wall = await help.pass(fromFrame(this.page, frame), this.trace, { since, stopped, codeOnly: true });
    if (wall.kind !== "none")
      this.trace.event(
        "code-frame",
        `The code was asked for in the form's own frame (${spot.depth} frame(s) deep, ${spot.siblings} frame(s) on the page${spot.read ? "" : ", not read by the page-wide look"})`,
        { data: spot },
      );
    return wall;
  }

  /** What the click led to: the confirmation, a code to enter, the next page, or a refusal. */
  private async afterOnward(
    help: UnattendedHelp,
    kind: Onward["kind"],
    since: Date,
  ): Promise<void> {
    let clicked = Date.now();
    const stopped = () => this.closed || this.holding;
    const wait = kind === "submit" ? SUBMIT_WAIT_MS : NEXT_WAIT_MS;
    while (Date.now() - clicked < wait) {
      await sleep(ONWARD_POLL_MS);
      if (stopped()) return;
      if (await this.driver.submitted()) {
        if (kind === "submit" && JOIN_QUICK_APPLY.test(new URL(this.page.url()).hostname))
          return this.finishOnJoin(help, since);
        await help.attempt(this.runId, "submitted").catch((error: unknown) =>
          this.trace.event("error", `Couldn't save that it was sent: ${errorText(error)}`),
        );
        this.apply({ type: "submitted" });
        this.onward = null;
        return this.loop();
      }
      const wall = await this.passInForm(help, since, stopped, await help.pass(this.page, this.trace, {
        since,
        stopped,
        codeOnly: kind === "submit",
      }));
      if (stopped()) return;
      if (wall.kind === "held") await this.traceCodePage();
      if (wall.kind === "held") return this.hold(wall.reason);
      if (wall.kind === "passed") {
        clicked = Date.now();
        continue;
      }
      const waited = Date.now() - clicked;
      if (kind === "submit" && waited < CONFIRM_FIRST_MS) continue;
      const moved = await this.movedTo();
      if (moved) {
        // The page changed, and what it asks may still be drawing (Oracle's code boxes come a
        // moment later): a code or sign-in is passed first, never taken for questions.
        await sleep(PAGE_SETTLE_MS);
        if (stopped()) return;
        const late = await this.passInForm(
          help,
          since,
          stopped,
          await help.pass(this.page, this.trace, { since, stopped, codeOnly: kind === "submit" }),
        );
        if (stopped()) return;
        if (late.kind === "held") await this.traceCodePage();
        if (late.kind === "held") return this.hold(late.reason);
        if (late.kind === "passed") {
          clicked = Date.now();
          continue;
        }
        this.samePage = 0;
        this.settledSteps.clear();
        return this.nextPage(moved);
      }
      if (waited < ERRORS_SHOW_MS) continue;
      const refused = await this.driver.problems();
      if (!refused.length) continue;
      if (kind === "submit" && refused.some((p) => p.startsWith("CAPTCHA on the page")))
        await this.traceChallenge(waited);
      if (kind === "submit" || ++this.samePage >= MAX_SAME_PAGE)
        return this.hold(`The site refused the page: ${refused[0]}`);
      // Next was refused: what it marks wrong is filled once more.
      this.rechecked = false;
      this.onward = null;
      return this.loop();
    }
    if (kind === "submit") await this.traceUnseenErrors();
    return this.hold(
      `${kind === "submit" ? "No confirmation after Submit" : "Next didn't move the page on"}${(await unsolvedCaptcha(this.page)) ? ": a captcha on the page isn't solved" : ""}`,
    );
  }

  /**
   * arbeitnow's form only starts the application at JOIN: "Applied today" shows, yet nothing is
   * sent until JOIN's last steps are done. JOIN emails a one-time sign-in link to them (seconds
   * later, good for an hour), opened here in the same tab once; its steps are filled as the
   * run's next pages, and its own Submit is the one that sends.
   */
  private async finishOnJoin(help: UnattendedHelp, since: Date): Promise<void> {
    const stopped = () => this.closed || this.holding;
    // arbeitnow's form wasn't the sending: JOIN's Submit is saved as "sending" in its turn.
    this.sent = false;
    this.trace.event("account", "arbeitnow passed the application to JOIN: waiting for JOIN's emailed link");
    const link = await help.emailedLink("join.com", since, stopped);
    if (stopped()) return;
    if (!link) return this.hold("JOIN's emailed link to finish the application didn't arrive");
    await this.page.goto(link, { waitUntil: "domcontentloaded" }).catch(() => null);
    await sleep(PAGE_SETTLE_MS);
    if (stopped()) return;
    if (!/(^|\.)join\.com$/.test(new URL(this.page.url()).hostname) || /invalid-login-token/.test(this.page.url()))
      return this.hold("JOIN's link to finish the application didn't open its steps");
    // As after a hand-over to Workday: JOIN's pages are this run's site from here.
    this.startHost = new URL(this.page.url()).host;
    this.samePage = 0;
    this.settledSteps.clear();
    const wizard = this.wizard;
    if (wizard instanceof GenericDriver) await wizard.findFormFrame();
    return this.nextPage((await wizard?.step()) || "JOIN");
  }

  /** Paused or waiting on a step: you may have submitted the form yourself meanwhile. */
  private async submittedMeanwhile(): Promise<boolean> {
    if (this.tabClosed || this.busy || !(await this.driver.submitted()))
      return false;
    this.apply({ type: "submitted" });
    void this.loop();
    return true;
  }

  private async watchPaused(): Promise<void> {
    if (nextAction(this.state).kind !== "paused") return;
    if (await this.submittedMeanwhile()) return;
    this.timer = setTimeout(() => void this.watchPaused(), REVIEW_POLL_MS);
  }

  /**
   * A company's page led into Workday's application (Danaher → myworkdayjobs.com): Workday's
   * own driver from here (its wizard, Add for each job, its dropdowns). True when it switched.
   */
  private async toWorkday(): Promise<boolean> {
    const generic = this.driver;
    if (!(generic instanceof GenericDriver) || !isWorkdayApply(this.page.url()))
      return false;
    const workday = await WorkdayDriver.attach(this.page).catch(() => null);
    if (!workday) return false;
    helpPicking(workday, this.client, this.job.jobId);
    workday.help = generic.help;
    this.driver = workday;
    this.startHost = new URL(this.page.url()).host;
    this.trace.event(
      "driver",
      `Now on Workday's application (${this.startHost}): Workday's own filler from here`,
    );
    return true;
  }

  /**
   * A field the site's driver (Greenhouse, Ashby, Lever) couldn't fill, tried by the generic
   * driver on the same input: its typed search, Enter, the plan's fallbacks. Null when there's
   * no site driver or no input in the field's box.
   */
  private async genericTry(
    step: Step,
    reason: string,
  ): Promise<FillOutcome | null> {
    const site = this.driver;
    if (
      !(site instanceof TrustedDriver) ||
      site instanceof GenericDriver ||
      step.entry.type === "file"
    )
      return null;
    const generic = GenericDriver.on(site.where());
    helpPicking(generic, this.client, this.job.jobId);
    const ref = await generic.refInside(site.boxSelector(step.entry.ref));
    if (!ref) return null;
    const filled = await generic
      .fill({ ...step.entry, ref }, step.value)
      .catch((error: unknown) => failed(error));
    const outcome: FillOutcome =
      filled.ok &&
      site instanceof WorkdayDriver &&
      !(await site.hasPick(step.entry.ref))
        ? { ok: false, reason: "only typed text: nothing was picked from the list" }
        : filled;
    this.trace.event(
      "generic-try",
      `${step.entry.label}: the site's filler couldn't (${reason.slice(0, 120)}); the generic one ${outcome.ok ? `did: ${outcome.result}` : `couldn't either: ${outcome.reason}`}`,
      { stepSeq: step.seq, data: { ref, ok: outcome.ok } },
    );
    return outcome.ok
      ? { ok: true, result: `${outcome.result} (generic filler)` }
      : { ok: false, reason: `${reason}; the generic filler: ${outcome.reason}` };
  }

  /**
   * The site's plan is done (Greenhouse, Ashby, Lever): the page is read for fields it doesn't
   * cover and that are still empty (Greenhouse's Employment), and those are filled from the
   * page, as a company's own page is; the run goes on with the generic driver. Once per run.
   */
  private async fillTheRest(): Promise<boolean> {
    const site = this.driver;
    if (
      this.restRead ||
      this.wizard ||
      this.state.paused ||
      !(site instanceof TrustedDriver)
    )
      return false;
    this.restRead = true;
    await site.markCovered(this.state.steps.map((s) => s.entry.ref));
    const generic = GenericDriver.on(site.where());
    generic.onlyOpen = true;
    helpPicking(generic, this.client, this.job.jobId);
    generic.help = site.help;
    let entries: PlanEntry[];
    try {
      entries = (
        await planPagedPage(this.client, this.job.jobId, generic)
      ).filter((e) => e.status !== "skip");
    } catch (error) {
      this.trace.event(
        "error",
        `Couldn't read the rest of the page: ${errorText(error)}`,
      );
      return false;
    } finally {
      generic.onlyOpen = false;
    }
    if (!entries.length) return false;
    this.trace.event(
      "rest-of-page",
      `The site's plan is done; ${entries.length} more field(s) it doesn't cover are filled from the page: ${entries.map((e) => e.label).join(", ").slice(0, 300)}`,
      { data: { fields: entries.length } },
    );
    await this.logFinishedSteps();
    this.driver = generic;
    this.pageStep = await generic.step();
    this.restartWith(entries);
    return true;
  }

  /** Pages whose open entries were saved: once each. */
  private readonly entriesSaved = new Set<string>();

  /**
   * At review, once per page: entries opened for editing (with Edit or Add) and filled are
   * saved with their own Save, so they aren't lost; the page's main Save or Submit stays yours.
   * True when one was saved (the page is looked at again).
   */
  private async saveEntries(): Promise<boolean> {
    const wizard = this.wizard;
    const step = this.pageStep;
    if (!(wizard instanceof GenericDriver) || !step || this.entriesSaved.has(step)) return false;
    this.entriesSaved.add(step);
    const saved = await wizard.saveEntries().catch(() => [] as string[]);
    if (!saved.length) return false;
    this.trace.event(
      "decision",
      `Saved ${saved.length} entr${saved.length === 1 ? "y" : "ies"} with ${saved.length === 1 ? "its" : "their"} own button (${saved.join(", ")}); the page's main Save or Submit is yours`,
      { data: { saved } },
    );
    void this.snapshot("entries saved");
    for (const { entry } of this.state.steps)
      if (/^resume:(education|experience)\b/.test(entry.source) && !(await wizard.onPage(entry.ref))) this.savedAway.add(entry.ref);
    // The next one that isn't complete: its fields are new ones, filled and saved the same way.
    if (await wizard.openIncomplete().catch(() => false)) this.entriesSaved.delete(step);
    return true;
  }

  /**
   * Once per page at review, in every run: fields filled earlier that are empty again or that
   * the page marks invalid ("End date must be in the past") are filled once more, plain code
   * first and then Claude, who is told what went wrong. True when it started that.
   */
  private async recheck(): Promise<boolean> {
    if (this.rechecked || this.state.paused) return false;
    this.rechecked = true;
    const wrong: { step: Step; why: string }[] = [];
    for (const step of this.state.steps) {
      // Only answers of yours: a question you or Claude settled without one isn't redone
      // (Claude would pick for you).
      if (
        step.state !== "done" ||
        step.entry.type === "file" ||
        step.value === null
      )
        continue;
      const why = (await this.driver.readBack(step.entry).catch(() => "x")).trim()
        ? await this.driver.invalid?.(step.entry.ref)
        : "empty again after it was filled";
      if (why) wrong.push({ step, why });
      // A phone box that keeps its dial code shows only that code when its number was reset.
      else if (onlyDialCode(await this.driver.readBack(step.entry).catch(() => ""), step.value))
        wrong.push({ step, why: "only its dial code is left: the number was reset" });
      // The site read the resume late and put its own reading over yours. Only when you're away:
      // else the change may be yours.
      else if (this.unattended && changedBySite(step, await this.driver.readBack(step.entry).catch(() => "")))
        wrong.push({ step, why: "the site put something else in its place" });
    }
    if (!wrong.length) return false;
    const help = this.driver instanceof TrustedDriver ? this.driver.help : null;
    for (const { step } of wrong) await unlearn(help, step.entry.label, step.result);
    this.trace.event(
      "recheck",
      `Filling ${wrong.length} field(s) again: ${wrong.map((w) => `${w.step.entry.label} (${w.why})`).join("; ").slice(0, 400)}`,
      { data: { fields: wrong.map((w) => ({ seq: w.step.seq, why: w.why })) } },
    );
    await this.logFinishedSteps();
    this.restartWith(wrong.map((w) => w.step.entry));
    // What went wrong goes with each field (Claude sees it if plain code fails again).
    this.state = {
      ...this.state,
      steps: this.state.steps.map((s, i) => ({
        ...s,
        note: `Filled before, but ${wrong[i]?.why ?? "it didn't hold"}`,
      })),
    };
    return true;
  }

  /** Fields of a saved entry, gone with its editor: not "empty again". */
  private readonly savedAway = new Set<string>();

  /** Fields filled earlier that are empty again (a re-render or another field reset them). */
  private async emptiedFields(): Promise<string[]> {
    const filled = this.state.steps.filter(
      (s) => s.state === "done" && s.entry.type !== "file" && !this.savedAway.has(s.entry.ref),
    );
    const empty: string[] = [];
    for (const step of filled)
      if (!(await this.driver.readBack(step.entry)).trim())
        empty.push(`${step.entry.label} is empty again: check it on the page`);
      else if (onlyDialCode(await this.driver.readBack(step.entry).catch(() => ""), step.value))
        empty.push(`${step.entry.label} is empty again: check it on the page`);
    return empty;
  }

  /** Pages whose emptied fields were told in the trace: once each. */
  private readonly emptiedTraced = new Set<string>();

  /**
   * At review, fields filled earlier that read empty again (an Oracle questionnaire's dropdowns,
   * both "set to" their answer, held a filled page this way and nothing said why): what each is
   * like now is told once per page. Whether its ref still finds it, what its box holds, its list's
   * picks and where a pick may show beside it. Changes nothing; a read that fails adds nothing.
   */
  private async traceEmptied(): Promise<void> {
    if (this.emptiedTraced.has(this.pageStep)) return;
    const steps = this.state.steps.filter(
      (s) =>
        s.state === "done" &&
        s.entry.type !== "file" &&
        this.problems.includes(`${s.entry.label} is empty again: check it on the page`),
    );
    const driver = this.driver as Partial<TrustedDriver>;
    if (!steps.length || typeof driver.where !== "function") return;
    this.emptiedTraced.add(this.pageStep);
    try {
      const { frame } = driver.where();
      const fields: { label: string; ref: string; seen: Emptied | null }[] = [];
      for (const step of steps) {
        const seen = await within(() => frame.evaluate(readEmptied, step.entry.ref), READ_MS).catch(() => null);
        fields.push({ label: step.entry.label, ref: step.entry.ref, seen });
      }
      if (fields.every((f) => !f.seen)) return;
      this.trace.event("emptied", describeEmptied(fields), { data: { page: this.pageStep, fields } });
    } catch {
      // The form's frame is gone: nothing to tell.
    }
  }

  /** Page by page, before Workday's final page: you continue to the next page yourself. */
  private morePages(): boolean {
    const wizard = this.wizard;
    if (!wizard) return false;
    return wizard.system === "generic" || !FINAL_STEP.test(this.pageStep);
  }

  /** Workday moved to another page: the step you're on now, when it changed. */
  private async movedTo(): Promise<string | null> {
    const wizard = this.wizard;
    // Signing in reloaded the page: the form is in a new frame.
    if (wizard instanceof GenericDriver && (await wizard.findFormFrame()))
      return (await wizard.step()) || "this page";
    const step = (await wizard?.step()) ?? "";
    if (step && step !== this.pageStep) return step;
    // Some sites swap in the next part in place, with the same address and heading.
    if (wizard instanceof GenericDriver && (await wizard.swapped()))
      return step || this.pageStep || "this page";
    return null;
  }

  /** "Fill this page": read the page on screen again and fill it (when it moved unnoticed). */
  refillPage(): void {
    const wizard = this.wizard;
    if (!wizard || this.busy || this.closed || this.tabClosed) return;
    this.clearTimer();
    this.trace.event("decision", "You asked to fill the page on screen");
    // The page you're on is the one to fill, whichever site it's on now.
    this.startHost = new URL(this.page.url()).host;
    void (async () => {
      if (wizard instanceof GenericDriver) await wizard.findFormFrame();
      await this.nextPage((await wizard.step()) || this.pageStep || "this page");
    })();
  }

  /**
   * "Fill from…": start again at the field you chose; the fields before it stay as they are.
   * Page by page, the page on screen is read and planned afresh first (so what you or the site
   * changed meanwhile is seen); on a single form, the run's own steps go again from there.
   */
  fillFrom(seq: number): void {
    const step = this.state.steps.find((s) => s.seq === seq);
    if (!step || this.busy || this.closed || this.tabClosed) return;
    const from = this.fromStep(step);
    this.trace.event(
      "decision",
      `You asked to fill from step ${seq} (${step.entry.label})`,
      { stepSeq: seq, data: { ...from } },
    );
    this.fillAgain({ kind: "from", from });
  }

  /** A step as a place to fill from (the same field in a fresh plan of the page). */
  private fromStep(step: Step): FillFrom {
    return {
      ref: step.entry.ref,
      label: step.entry.label,
      nth: this.state.steps.filter(
        (s) => s.seq < step.seq && s.entry.label === step.entry.label,
      ).length,
    };
  }

  /**
   * "Claude: read this page": Claude reads the whole form (its HTML) closely, the page is
   * planned again with what it saw, and filled again (fields that are right already stay so).
   */
  readPageClosely(note?: string): void {
    const wizard = this.wizard;
    if (!wizard || this.busy || this.closed || this.tabClosed) return;
    this.clearTimer();
    this.trace.event(
      "decision",
      note
        ? `You told Claude: ${note.slice(0, 300)}`
        : "You asked Claude to read the page closely",
      note ? { data: { note } } : {},
    );
    void (async () => {
      if (wizard instanceof GenericDriver) await wizard.findFormFrame();
      const step = (await wizard.step()) || this.pageStep || "this page";
      this.readClosely.add(step);
      await this.nextPage(step, undefined, "html+screenshot", note);
    })();
  }

  /**
   * "Tell Claude": what to do on this page ("the resume goes in the Resume box, not the profile
   * photo"). Claude reads the whole page (its HTML and a screenshot) with your words, which come
   * before what the labels suggest, and the page is planned and filled again. An error to show,
   * or null.
   */
  tellClaude(note: string): string | null {
    const text = note.trim();
    if (text.length < 2) return "Say what Claude should do on this page.";
    if (!this.wizard)
      return "This form is filled from its posting's plan: use Fix a field, or Tell agent on a step.";
    if (this.closed || this.tabClosed) return "The run has ended.";
    if (this.busy) return "Wait for the step in progress (or Pause), then tell Claude.";
    this.readPageClosely(text);
    return null;
  }

  /**
   * A field whose ref matches nothing now (the page drew it again, with new ids): once per
   * page, plain code reads the page again and plans it from that field. Before Claude reads
   * the page or works the field. False when done already on this page, or paused.
   */
  private rereadFrom(step: Step): boolean {
    const page = this.pageStep;
    if (!this.wizard || !page || this.rereadPlain.has(page) || this.state.paused)
      return false;
    this.rereadPlain.add(page);
    this.trace.event(
      "decision",
      `"${step.entry.label}" isn't on the page any more (it was drawn again): the page is read again and planned from there, without Claude`,
      { stepSeq: step.seq },
    );
    return true;
  }

  /**
   * A field still not filled after the site's driver, the generic one and saved steps: once per
   * page, Claude reads the whole form closely and the page is planned again from that field
   * (the fields before it stay). Before Claude works the field itself (escalate). False when
   * the page was read closely already, or this run can't.
   */
  private readCloselyFrom(step: Step): boolean {
    const page = this.pageStep;
    if (
      !this.wizard ||
      !page ||
      this.readClosely.has(page) ||
      this.claudeSpent ||
      this.state.paused ||
      YOURS_TO_TYPE.test(`${step.entry.label} ${step.entry.ref}`) ||
      step.entry.widget === "captcha"
    )
      return false;
    this.readClosely.add(page);
    this.trace.event(
      "decision",
      `"${step.entry.label}" got stuck: Claude reads the whole page closely, and the page is planned again from there`,
      { stepSeq: step.seq },
    );
    return true;
  }

  /** "Only this section": fills that section's fields (a job, a degree) and nothing else. */
  fillOnly(section: string): void {
    if (this.busy || this.closed || this.tabClosed) return;
    this.trace.event("decision", `You asked to fill only "${section}"`, {
      data: { section },
    });
    this.fillAgain({ kind: "only", section });
  }

  /**
   * "Fix a field": that one field again, the rest left as they are. `seq` is the step you picked,
   * or "focused" for the field you're on in the page. With Claude, it works the field on the
   * page itself, told what you said was wrong; else it's filled again the usual way.
   */
  async fixField(
    field: number | "focused",
    how: { readonly claude: boolean; readonly said?: string },
  ): Promise<string | null> {
    if (this.busy || this.closed || this.tabClosed) return "Wait for the step in progress.";
    const entries = this.pageEntries;
    const entry = field === "focused" ? await this.focusedEntry() : entries[field];
    if (!entry)
      return field === "focused"
        ? "Click the field on the page first (one this page's plan has), then pick it again."
        : "That field isn't on this page's plan.";
    const said = how.said?.trim() ?? "";
    // An upload Claude is told is wrong (the resume in a profile photo): Claude can't pick
    // files, so it's emptied and left out of this page's fills; the right one is yours.
    if (entry.type === "file" && how.claude) return this.leaveUpload(entry, said);
    const shown = (await this.driver.readBack(entry).catch(() => "")).slice(0, 300);
    this.trace.event(
      "decision",
      `You asked to fix "${entry.label}"${how.claude ? " with Claude" : ""}${said ? `: ${said.slice(0, 200)}` : ""}`,
      { data: { ref: entry.ref, claude: how.claude, said, shown } },
    );
    this.fillAgain({
      kind: "field",
      field: {
        ref: entry.ref,
        label: entry.label,
        nth: entries
          .slice(0, entries.indexOf(entry))
          .filter((e) => e.label === entry.label).length,
      },
      ...(how.claude
        ? {
            claude: [
              said ? `You said it's wrong: ${said}` : "You said it's wrong; check it and fix it.",
              shown ? `It shows now: ${shown}` : "",
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
    });
    return null;
  }

  /** Uploads you said are wrong on this page: emptied, and never filled again here. */
  private leftAlone = new Set<string>();

  private async leaveUpload(entry: PlanEntry, said: string): Promise<null> {
    const cleared = (await this.driver.clearFile?.(entry.ref)) ?? false;
    this.leftAlone.add(entry.ref);
    this.pageEntries = this.pageEntries.filter((e) => e.ref !== entry.ref);
    this.trace.event(
      "decision",
      `You said the upload "${entry.label}" is wrong${said ? `: ${said.slice(0, 200)}` : ""}; ${cleared ? "emptied it" : "couldn't empty it"} and left it out of this page`,
      { data: { ref: entry.ref, cleared, said } },
    );
    this.notice = cleared
      ? `Emptied "${entry.label}" and won't fill it again on this page. If the page still shows the file, remove it there. Put the resume where it belongs with the kit, or Fill this page after.`
      : `Couldn't empty "${entry.label}": remove the file on the page. It won't be filled again on this page.`;
    this.emit();
    return null;
  }

  /** The page plan's field you clicked (or are in) on the page, if any. */
  private async focusedEntry(): Promise<PlanEntry | undefined> {
    const entries = this.pageEntries;
    const ref = await this.driver.focusedOf?.(entries.map((e) => e.ref));
    return ref ? entries.find((e) => e.ref === ref) : undefined;
  }

  /** "Fix a field" by Claude: the field's new step goes to Claude at once, with what you said. */
  private claudeTakes(choice?: PageChoice): void {
    if (choice?.kind !== "field" || choice.claude === undefined) return;
    const step = this.state.steps[this.state.cursor];
    if (!step) return;
    this.state = {
      ...this.state,
      steps: this.state.steps.map((s) =>
        s === step ? { ...s, note: choice.claude } : s,
      ),
    };
    this.apply({ type: "let-claude" });
  }

  private fillAgain(choice: PageChoice): void {
    this.clearTimer();
    const wizard = this.wizard;
    if (wizard) {
      void (async () => {
        if (wizard instanceof GenericDriver) await wizard.findFormFrame();
        await this.nextPage(
          (await wizard.step()) || this.pageStep || "this page",
          choice,
        );
      })();
      return;
    }
    void (async () => {
      await this.logFinishedSteps();
      this.fillingFrom = choice.kind === "from";
      this.restartWith(
        chosen(
          // One field: from the whole plan (the steps now may be a "Fill from" pass's).
          choice.kind === "field"
            ? this.pageEntries
            : this.state.steps.map((s) => s.entry),
          choice,
          this.resumeFirst,
        ),
      );
      this.claudeTakes(choice);
      void this.loop();
    })();
  }

  /** The run goes on with these entries as new steps (numbered after those before). */
  private restartWith(entries: readonly PlanEntry[]): void {
    this.state = {
      ...startRun(entries, {
        countdownSeconds: this.state.countdownSeconds,
        resumeFirst: this.resumeFirst,
        firstSeq: Math.max(0, ...this.state.steps.map((s) => s.seq)) + 1,
      }),
      autoApproved: this.state.autoApproved,
    };
    this.notice = null;
    this.shownAtPause = null;
  }

  /** While a step waits for you: you may have filled the rest and moved on, or submitted. */
  private async watchPage(): Promise<void> {
    if (
      this.tabClosed ||
      this.busy ||
      nextAction(this.state).kind !== "wait-for-you"
    )
      return;
    if (await this.submittedMeanwhile()) return;
    const moved = await this.movedTo();
    if (moved) return this.nextPage(moved);
    this.timer = setTimeout(() => void this.watchPage(), REVIEW_POLL_MS);
  }

  /**
   * You clicked Save and Continue (or Back): plan the page now on screen and fill it, from the
   * field you chose when you asked to fill from one.
   */
  private async nextPage(
    step: string,
    choice?: PageChoice,
    closely: Closely = false,
    /** What you told Claude about this page. */
    note?: string,
    /** Planned already (Claude's read alongside): these to fill; `all`, the page's whole plan. */
    preplanned?: { readonly entries: PlanEntry[]; readonly all: PlanEntry[] },
  ): Promise<void> {
    if (!this.wizard || this.closed) return;
    this.clearTimer();
    this.onward = null;
    this.busy = true;
    if (await this.toWorkday()) step = (await this.wizard?.step()) || step;
    const wizard = this.wizard;
    this.notice = null;
    this.problems = [];
    if (step !== this.pageStep) {
      this.leftAlone.clear();
      this.early = null;
      this.claudeFound = null;
    }
    this.pageStep = step;
    this.reviewTraced = false;
    this.rechecked = false;
    this.fillingFrom = choice?.kind === "from";
    this.emit();
    await this.logFinishedSteps();
    const firstSeq = Math.max(0, ...this.state.steps.map((s) => s.seq)) + 1;
    // Paused while the page was being read and planned: the new plan waits for you too.
    const pausedBefore = this.state.paused;
    const begin = (entries: readonly PlanEntry[]) => ({
      ...startRun(entries, {
        countdownSeconds: this.state.countdownSeconds,
        resumeFirst: true,
        firstSeq,
      }),
      autoApproved: this.state.autoApproved,
      paused: this.state.paused && !pausedBefore,
    });
    try {
      if (!preplanned) await sleep(PAGE_SETTLE_MS);
      const fresh =
        preplanned?.entries ??
        (await planPagedPage(this.client, this.job.jobId, wizard, closely, note));
      const planned = preplanned || closely ? fresh : await this.keepClaudeFound(step, fresh);
      // Uploads you said are wrong stay out (until you leave this page).
      const kept = planned.filter((e) => !this.leftAlone.has(e.ref));
      const entries = choice ? chosen(kept, choice, true) : kept;
      const fields = [step, ...entries.map((e) => e.ref)].join("\n");
      const starts = (this.started.get(fields) ?? 0) + 1;
      this.started.set(fields, starts);
      if (this.unattended && starts > MAX_SAME_FIELDS)
        return await this.hold(`This page started over ${MAX_SAME_FIELDS} times`);
      const whole = preplanned
        ? preplanned.all.filter((e) => !this.leftAlone.has(e.ref))
        : kept;
      if (whole.length) this.pageEntries = inFillOrder(whole, true);
      if (whole.length) this.pageSkipped = whole.filter((e) => e.status === "skip");
      this.state = begin(entries);
      if (!this.state.paused) this.shownAtPause = null;
      this.claudeTakes(choice);
      this.trace.event(
        "page",
        `On ${wizard.system === "workday" ? "Workday page" : "page"} "${step}" with ${entries.length} plan entries${choice ? ` (${describeChoice(choice)})` : ""}${closely ? ", after Claude read it closely" : ""}${note ? " with what you told it" : ""}`,
        {
          data: {
            step,
            entries: entries.length,
            ...(choice ? { choice } : {}),
            ...(closely ? { closely } : {}),
          },
        },
      );
      void this.snapshot(`page: ${step}`);
      // A form no site driver knows: Claude reads the whole page (HTML and a screenshot) while
      // the obvious fields are filled, and what it sees is taken in between fields.
      if (!preplanned && !closely) this.readAlongside();
    } catch (error) {
      this.notice = `Couldn't plan the "${step}" page (${errorText(error)}): fill it yourself, then continue.`;
      this.trace.event("error", this.notice, { data: { step } });
      this.state = begin([]);
    } finally {
      this.busy = false;
    }
    void this.loop();
  }

  /**
   * A form no site driver knows (the generic driver's own page, not the rest of a Greenhouse
   * form): once per page, Claude reads it alongside the fill. Site drivers' forms get Claude
   * only when a field gets stuck.
   */
  private readAlongside(): void {
    const wizard = this.wizard;
    const step = this.pageStep;
    if (!(wizard instanceof GenericDriver) || !step || this.readClosely.has(step) || this.claudeSpent)
      return;
    this.readClosely.add(step);
    void this.readEarly(step, wizard);
  }

  /** Claude's read alongside the fill: kept for the next point between fields. */
  private async readEarly(step: string, wizard: GenericDriver): Promise<void> {
    this.trace.event(
      "decision",
      `Claude reads page "${step}" closely (its HTML and a screenshot) while the fields it's sure of are filled`,
    );
    const planned = await planPagedPage(
      this.client,
      this.job.jobId,
      wizard,
      "html+screenshot",
      undefined,
      false,
      true,
    ).catch((error: unknown) => {
      this.trace.event("error", `Claude's read of the page failed: ${errorText(error)}`);
      return null;
    });
    if (!planned?.length || this.closed || this.pageStep !== step) return;
    this.early = { step, entries: planned };
    // At rest (review, waiting for you): taken now; mid-field: right after it. Never while Next
    // or Submit is on its way: it would be clicked twice.
    if (!this.busy && !this.onward && !this.state.paused) {
      this.clearTimer();
      void this.loop();
    }
  }

  /**
   * Claude's read is back: an upload it says isn't for the file is emptied, and what's new or
   * different (a field the reader missed, a value it now reads otherwise) is filled; fields
   * done already the same way stay as they are. False when there's nothing to take.
   */
  private async takeEarly(): Promise<boolean> {
    const early = this.early;
    this.early = null;
    if (!early || early.step !== this.pageStep || !this.wizard || this.closed) return false;
    this.busy = true;
    const done = new Map(
      this.state.steps
        .filter((s) => s.state === "done" || s.state === "you-did-it")
        .map((s) => [s.entry.ref, s]),
    );
    for (const s of done.values()) {
      if (s.entry.type !== "file" || s.state === "you-did-it") continue;
      const now = early.entries.find((e) => e.ref === s.entry.ref);
      if (now?.status === "fill" && now.value !== null) continue;
      const cleared = (await this.driver.clearFile?.(s.entry.ref).catch(() => false)) ?? false;
      this.leftAlone.add(s.entry.ref);
      this.trace.event(
        "decision",
        `Claude's read says "${s.entry.label}" isn't for this file: ${cleared ? "emptied it" : "couldn't empty it"}`,
        { stepSeq: s.seq, data: { ref: s.entry.ref, cleared } },
      );
    }
    const same = (a: PlanEntry, b: PlanEntry) =>
      a.status === b.status && JSON.stringify(a.value) === JSON.stringify(b.value);
    const all = await this.drawnSinceRead(early.entries.filter((e) => !this.leftAlone.has(e.ref)));
    const todo = all.filter((e) => {
      const before = done.get(e.ref);
      return !before || (before.state !== "you-did-it" && !same(before.entry, e));
    });
    const known = new Set(this.pageEntries.map((e) => e.ref));
    const added = todo.filter((e) => !known.has(e.ref)).length;
    if (added) this.claudeFound = { step: early.step, entries: todo.filter((e) => !known.has(e.ref)) };
    // The plan in progress has every one of them, the same: carry on as it is.
    const inProgress = (e: PlanEntry) =>
      this.state.steps.some((s) => s.entry.ref === e.ref && s.state !== "done" && same(s.entry, e));
    if (!added && todo.every(inProgress)) {
      this.trace.event("page-map", "Claude's read of the page is back: it agrees with the plan in progress");
      this.busy = false;
      return false;
    }
    this.trace.event(
      "page-map",
      `Claude's read of the page is back: ${todo.length} field(s) to fill or fix${added ? `, ${added} the reader missed` : ""}`,
      { data: { todo: todo.length, added, refs: todo.map((e) => e.ref).slice(0, 40) } },
    );
    await this.nextPage(early.step, undefined, false, undefined, { entries: todo, all });
    return true;
  }

  /**
   * Claude read the page as it was drawn when its read began. A page drawn again meanwhile (a
   * URL change, an upload: new generated ids like `#input-7`) and planned again from what's on
   * screen leaves Claude's refs matching nothing, and taking them over the fresh plan sends the
   * run to fields that aren't there. Only then: those refs give way to the plan in progress's
   * fields still on the page that Claude's read doesn't name (the same fields, drawn again).
   * Unchanged when every ref is still there or the plan in progress has nothing else.
   */
  private async drawnSinceRead(entries: PlanEntry[]): Promise<PlanEntry[]> {
    if (!(this.wizard instanceof GenericDriver) || !entries.length) return entries;
    const named = new Set(entries.map((e) => e.ref));
    const current = this.pageEntries.filter((e) => !named.has(e.ref));
    if (!current.length) return entries;
    const there = new Set(
      await this.wizard
        .where()
        .frame.evaluate(
          (refs: string[]) =>
            refs.filter((ref) => {
              try {
                return !!(
                  document.querySelector(ref) ??
                  (window as unknown as { __acDeep?: (s: string) => Element | null }).__acDeep?.(ref)
                );
              } catch {
                return false;
              }
            }),
          [...named, ...current.map((e) => e.ref)],
        )
        .catch(() => null) ?? [...named],
    );
    const gone = entries.filter((e) => !there.has(e.ref));
    const instead = current.filter((e) => there.has(e.ref));
    if (!gone.length || !instead.length) return entries;
    this.trace.event(
      "decision",
      `Claude's read of the page is older than the page (it was drawn again): ${gone.length} field(s) it named aren't there any more, the plan in progress's ${instead.length} are taken instead`,
      { data: { gone: gone.map((e) => e.ref).slice(0, 40), instead: instead.map((e) => e.ref).slice(0, 40) } },
    );
    // In Claude's order, where the first field that's gone was.
    const at = entries.findIndex((e) => !there.has(e.ref));
    const kept = entries.filter((e) => there.has(e.ref));
    return [...kept.slice(0, at), ...instead, ...kept.slice(at)];
  }

  /**
   * The page planned again without Claude (a field drawn again, Fill from): the fields Claude's
   * read found that the reader doesn't see would be left out, and a form whose Apply waits for
   * them is never complete. Those still on the page are planned again too, after the rest.
   */
  private async keepClaudeFound(step: string, planned: PlanEntry[]): Promise<PlanEntry[]> {
    const found = this.claudeFound;
    if (!found || found.step !== step || !(this.wizard instanceof GenericDriver)) return planned;
    const have = new Set(planned.map((e) => e.ref));
    const missing = found.entries.filter((e) => !have.has(e.ref));
    if (!missing.length) return planned;
    const there = new Set(
      await this.wizard
        .where()
        .frame.evaluate(
          (refs: string[]) =>
            refs.filter((ref) => {
              try {
                return !!(
                  document.querySelector(ref) ??
                  (window as unknown as { __acDeep?: (s: string) => Element | null }).__acDeep?.(ref)
                );
              } catch {
                return false;
              }
            }),
          missing.map((e) => e.ref),
        )
        .catch(() => [] as string[]),
    );
    const kept = missing.filter((e) => there.has(e.ref));
    if (!kept.length) return planned;
    this.trace.event(
      "decision",
      `Planned again without Claude: ${kept.length} field(s) only Claude's read found are still on the page, kept in the plan (${kept.map((e) => `"${e.label}"`).join(", ").slice(0, 200)})`,
      { data: { refs: kept.map((e) => e.ref) } },
    );
    return [...planned, ...kept];
  }

  /** A cookie banner over the form is closed before anything under it is clicked. */
  private async clearCookieBanner(): Promise<void> {
    if (!(await this.page.evaluate(refuseCookies).catch(() => false))) return;
    // What was clicked (a link, a form's button, a script's button): a page that loads anew
    // after the refusal loses what was filled, and this tells why. Gone at once: the page moved on.
    const control = await this.page.evaluate(refusedControl).catch(() => "the page moved on at once");
    this.trace.event("decision", "Closed the site's cookie banner (only the needed cookies)", {
      data: { control },
    });
    await sleep(BANNER_CLOSE_MS);
  }

  private currentSeq() {
    return this.state.steps[this.state.cursor]?.seq;
  }

  private async mark(step: Step, what: string) {
    const position = this.state.steps.indexOf(step) + 1;
    await this.driver.highlight(
      step.entry.ref,
      `Apply Copilot ${position}/${this.state.steps.length} · ${what}`,
    );
  }

  private async onAllowedSite(): Promise<boolean> {
    const [page] = await this.browser.pages();
    const host = page ? new URL(page.url()).host : "";
    return allowedHost(host, this.startHost);
  }

  /** A failed step: what the field shows now, and a snapshot of the page. */
  private async traceFailure(step: Step, reason: string) {
    const shown = await this.driver.readBack(step.entry).catch(() => null);
    this.trace.event("step-failed", `${step.entry.label}: ${reason}`, {
      stepSeq: step.seq,
      data: { reason, shown, wanted: step.value, problems: this.problems },
    });
    void this.snapshot(`step ${step.seq} failed: ${step.entry.label}`);
  }

  private tabClosed = false;

  /** The form's tab closed mid-run: nothing more can be filled; you say how it ended. */
  private readonly onTabRemoved = (tabId: number) => {
    if (tabId !== this.tabId || this.closed) return;
    this.tabClosed = true;
    this.clearTimer();
    this.trace.event("error", "The form's tab was closed during the run");
    this.notice = `The form's tab was closed. If you submitted, click "I submitted it"; otherwise Abort.`;
    if (this.unattended) return void this.hold("The form's tab was closed");
    if (this.state.phase === "filling") this.apply({ type: "pause" });
    this.emit();
  };

  /** This page's fill starts at a field: what's right already from there on is left as it is. */
  private fillingFrom = false;

  /** Filling from a field: one that shows your answer exactly, with no error, isn't refilled. */
  private async alreadyRight(step: Step): Promise<FillOutcome | null> {
    if (
      !this.fillingFrom ||
      !/^(text|textarea)$/.test(step.entry.type) ||
      // Typed text there may not be a picked suggestion.
      step.entry.widget ||
      step.entry.ref === "location" ||
      typeof step.value !== "string" ||
      !step.value.trim()
    )
      return null;
    const shown = await this.driver.readBack(step.entry).catch(() => "");
    if (shown.trim() !== step.value.trim()) return null;
    const wrong = await this.driver.invalid?.(step.entry.ref);
    return wrong ? null : { ok: true, result: "already right; left as it is" };
  }

  private async fill(step: Step) {
    // One at a time: Claude's read of the page can come back while this one is getting ready,
    // and a second filler then typed into the same fields.
    if (this.tabClosed || this.busy) return;
    this.busy = true;
    /** Stuck: the page is read closely and planned again from this field (not the next step). */
    let again: FillFrom | null = null;
    /** How the page is read again: by plain code (false) or by Claude ("html"). */
    let againCloselyBy: Closely = "html";
    /** You pressed Skip while it was being filled. */
    let skipped = false;
    // You moved on before this page was finished: work on the page you're on.
    const moved = await this.movedTo().catch(() => null);
    if (moved) return this.nextPage(moved);
    let stall: ReturnType<typeof setTimeout> | null = null;
    this.emit();
    try {
      await this.clearCookieBanner();
      if (!(await this.onAllowedSite())) {
        this.notice = "The tab left the job's site, so the run is paused.";
        this.trace.event(
          "error",
          `The tab left the job's site (now ${this.page.url()}); run paused`,
          { stepSeq: step.seq },
        );
        this.apply({ type: "fill-failed", reason: "Tab left the job's site" });
        this.apply({ type: "pause" });
        return;
      }
      await this.mark(step, "filling");
      this.trace.event("step-start", `Filling ${step.entry.label}`, {
        stepSeq: step.seq,
        data: {
          ref: step.entry.ref,
          type: step.entry.type,
          source: step.entry.source,
          value: step.value,
          attempt: (step.attempts ?? 0) + 1,
        },
      });
      stall = setTimeout(() => {
        this.trace.event(
          "stall",
          `Still filling ${step.entry.label} after ${STALL_MS / 1000}s`,
          { stepSeq: step.seq },
        );
        void this.snapshot(`stall at step ${step.seq}`);
      }, STALL_MS);
      if (step.entry.type === "file" && !this.resume)
        this.resume = await this.client.resumePdf(this.job.jobId);
      // Only a list Claude declines while this field is filled counts for it.
      takeDecline(this.driver);
      let outcome = step.operate
        ? await this.operate(step)
        : ((await this.alreadyRight(step)) ??
          (await this.driver.fill(
            step.entry,
            step.value,
            this.resume ?? undefined,
          )));
      // The page drew itself again mid-fill: once more on the page as it is now.
      if (!outcome.ok && !step.operate && REDRAWN.test(outcome.reason)) {
        await sleep(REDRAW_SETTLE_MS);
        if (this.driver instanceof GenericDriver)
          await this.driver.findFormFrame().catch(() => false);
        if (!this.leftBehind(step))
          outcome = await this.driver.fill(
            step.entry,
            step.value,
            this.resume ?? undefined,
          );
      }
      // Claude saw the list's choices and said none is your answer, on a field that may stay
      // empty: the generic filler, saved steps, a close read and a takeover all find the same
      // list (a minute and more of Claude, then left empty anyway).
      const declined =
        !outcome.ok && !step.operate && !step.entry.required ? takeDecline(this.driver) : null;
      if (declined)
        this.trace.event(
          "decision",
          `"${step.entry.label}": Claude saw the ${declined.choices} choice(s) found and none is your answer; it's optional, so no other filler, close read or takeover (${declined.why.slice(0, 160)})`,
          {
            stepSeq: step.seq,
            data: { choices: declined.choices, why: declined.why, takeover: "skipped" },
          },
        );
      // The site's driver couldn't: the generic one, on the same field.
      if (!outcome.ok && !step.operate && !this.leftBehind(step) && !declined)
        outcome = (await this.genericTry(step, outcome.reason)) ?? outcome;
      // Not filled the usual way: this site's saved steps, then Claude's.
      if (!outcome.ok && !step.operate && !this.leftBehind(step) && !declined)
        outcome =
          (await this.driver
            .rescue?.(step.entry, step.value, outcome.reason)
            .catch(() => null)) ?? outcome;
      this.problems = await this.driver.problems();
      if (outcome.ok && outcome.chose !== undefined && step.entry.label.trim()) {
        const { ref, label, value } = step.entry;
        void this.client.settled(this.job.jobId, { ref, label, planned: value, value: outcome.chose }).catch(() => {});
      }
      if (outcome.ok)
        this.trace.event(
          "step-filled",
          `${step.entry.label}: ${outcome.result}`,
          {
            stepSeq: step.seq,
            ...(this.problems.length
              ? { data: { problems: this.problems } }
              : {}),
          },
        );
      else {
        await this.traceFailure(step, outcome.reason);
        if (this.unattended && !step.entry.required && !(await this.driver.readBack(step.entry)).trim())
          this.stillEmpty.add(step.seq);
      }
      if (!outcome.ok && step.operate && BUDGET_SPENT.test(outcome.reason))
        this.claudeSpent = true;
      // You skipped it meanwhile: the result no longer counts; the field is left as it is.
      skipped = this.leftBehind(step);
      if (skipped)
        this.trace.event(
          "decision",
          `"${step.entry.label}" was skipped while it was being filled; left as it is on the page`,
          { stepSeq: step.seq, data: { ok: outcome.ok } },
        );
      else
        this.apply(
          outcome.ok
            ? { type: "filled", result: outcome.result }
            : { type: "fill-failed", reason: outcome.reason },
        );
      // The field's gone (the page re-rendered it): first, once per page, plain code reads the
      // page again and plans it from here, with no Claude.
      if (
        !skipped &&
        !outcome.ok &&
        !step.operate &&
        NOT_FOUND.test(outcome.reason) &&
        this.rereadFrom(step)
      ) {
        again = this.fromStep(step);
        againCloselyBy = false;
      }
      // Claude's takeover found the field gone (drawn again with new ids): the same plain
      // re-read, once per page, rather than Claude working whatever field has the focus.
      else if (
        !skipped &&
        !outcome.ok &&
        step.operate &&
        NOT_FOUND.test(outcome.reason) &&
        this.rereadFrom(step)
      ) {
        again = this.fromStep(step);
        againCloselyBy = false;
      }
      // Not filled: once per page, Claude reads the whole page and it's planned again from here.
      else if (!skipped && !outcome.ok && !step.operate && !declined && this.readCloselyFrom(step))
        again = this.fromStep(step);
      // Then Claude tries it; after Claude's own try, once more with what that did (as your
      // "Let Claude do it" would: it settles a question it declined, a list it missed).
      else if (!skipped && !outcome.ok && !declined) this.escalate(step, outcome.reason);
    } catch (error) {
      await this.traceFailure(step, errorText(error));
      skipped = this.leftBehind(step);
      if (!skipped) this.apply({ type: "fill-failed", reason: errorText(error) });
    } finally {
      if (stall) clearTimeout(stall);
      if (skipped) this.notice = null;
      this.busy = false;
    }
    if (again)
      return this.nextPage(
        this.pageStep || "this page",
        { kind: "from", from: again },
        againCloselyBy,
      );
    void this.loop();
  }

  /**
   * Autopilot: the field goes to Claude on the page by itself, with everything already tried
   * (in the step's note). Once per field and within the application's budget; after that it
   * waits for you.
   */
  /** Autopilot settles a step that waits for you, without you; false when it can't. */
  private autopilotDecides(step: Step): boolean {
    if (!this.autopilot || this.state.paused) return false;
    const unanswered =
      step.entry.status === "needs-you" || step.value === null;
    // Work rights, pay and legal questions are never Claude's to settle without you.
    if (unanswered && step.entry.required && (this.unattended || this.handedFrom) && SENSITIVE.test(`${step.entry.label} ${step.entry.reason ?? ""}`))
      return false;
    if (unanswered && step.entry.required)
      return this.escalate(step, step.note ?? "no saved answer");
    // Tried already and it failed: Claude had its turn (escalate), so it's yours now.
    const gaveUp = step.state === "awaiting-you";
    // Optional and still empty: the application goes without it rather than waiting for you.
    if (gaveUp && !this.stillEmpty.has(step.seq)) return false;
    if (unanswered || gaveUp) {
      this.trace.event(
        "decision",
        `Autopilot left "${step.entry.label}" empty (optional, ${gaveUp ? "it couldn't be filled" : "no answer of yours"})`,
        { stepSeq: step.seq },
      );
      this.apply({ type: "skip", by: "autopilot" });
      return true;
    }
    this.trace.event(
      "decision",
      `Autopilot approved "${step.entry.label}" (${step.entry.source})`,
      { stepSeq: step.seq, data: { source: step.entry.source } },
    );
    this.apply({ type: "approve", by: "autopilot" });
    return true;
  }

  /**
   * A field plain code (and saved steps) couldn't fill goes to Claude on the page, once, in any
   * run (you no longer press "Let Claude do it"); not while paused or once Claude's budget for
   * this application is spent.
   */
  private escalate(step: Step, why: string): boolean {
    if (
      this.claudeSpent ||
      (this.escalated.get(step.seq) ?? 0) >= (step.entry.required ? MAX_CLAUDE_TRIES : 1) ||
      (this.escalated.has(step.seq) && CLAUDE_DOWN.test(why)) ||
      step.entry.type === "file" ||
      // A captcha is yours to solve: Claude never types one.
      YOURS_TO_TYPE.test(`${step.entry.label} ${step.entry.ref}`) ||
      step.entry.widget === "captcha" ||
      !this.driver.operate ||
      this.state.paused
    )
      return false;
    // Where a takeover almost never works (location fields, a field that isn't there): yours.
    // Nobody there to fill it: a required one gets Claude's try rather than ending the run.
    const lastChance = this.unattended !== null && step.entry.required;
    const skipped = takeoverSkipped(step.entry.label, why, lastChance);
    if (skipped) {
      this.trace.event(
        "decision",
        `No Claude takeover for "${step.entry.label}": ${skipped}. It's yours to fill.`,
        { stepSeq: step.seq, data: { takeover: "skipped", why: skipped } },
      );
      return false;
    }
    const tries = (this.escalated.get(step.seq) ?? 0) + 1;
    this.escalated.set(step.seq, tries);
    this.trace.event(
      "escalate",
      `Claude takes over "${step.entry.label}" on the page${tries > 1 ? ", again with what its first try did" : ""} (${why.slice(0, 160)})`,
      { stepSeq: step.seq },
    );
    this.apply({ type: "let-claude" });
    return true;
  }

  /** "Let Claude do it": Claude works the field on the page; Pause or Abort stops it. */
  private operate(step: Step): Promise<FillOutcome> {
    if (!this.driver.operate)
      return Promise.resolve({
        ok: false,
        reason: "Claude can't work this form",
      });
    const jobId = this.job.jobId;
    return this.driver.operate(
      step.entry,
      step.value,
      step.note ?? step.result ?? "",
      {
        turn: (body) => this.client.operate(jobId, body),
        stop: async (session) => {
          await this.client.stopOperate(jobId, session);
        },
      },
      () =>
        this.state.paused ||
        this.closed ||
        this.tabClosed ||
        this.leftBehind(step),
    );
  }

  private async checkSubmitted() {
    if (this.tabClosed || nextAction(this.state).kind !== "review") return;
    // The confirmation page first: after you submit, it's a new page that isn't a form.
    if (await this.driver.submitted()) {
      this.apply({ type: "submitted" });
      void this.loop();
      return;
    }
    await this.keptAnswers.note(this.state.steps, (entry) =>
      this.driver.readBack(entry),
    );
    const moved = await this.movedTo();
    if (moved) return this.nextPage(moved);
    this.timer = setTimeout(() => void this.checkSubmitted(), REVIEW_POLL_MS);
  }

  private async finish() {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    if (this.limit) clearTimeout(this.limit);
    const outcome = this.state.outcome ?? "aborted";
    this.trace.event(
      "run-ended",
      outcome === "submitted"
        ? this.unattended
          ? "Autopilot submitted the application (the site confirmed it)"
          : "You submitted the application"
        : this.sent
          ? "Run stopped: Submit was clicked, but the site didn't confirm it"
          : "Run stopped; nothing was submitted",
      { data: { outcome } },
    );
    await this.snapshot(outcome === "submitted" ? "submitted" : "stopped");
    // The whole trail reaches the server before the run is marked finished there.
    await this.trace.flush();
    if (outcome === "submitted" && this.keptAnswers.size) {
      const kept = await this.keptAnswers.remember(this.client, this.job.jobId);
      this.trace.event(
        "learned",
        `Remembered ${kept} of Claude's answers you kept, for the next form asking the same`,
        { data: { kept } },
      );
    }
    try {
      await this.logFinishedSteps();
      await this.client.completeRun(this.runId, outcome);
      if (outcome === "submitted") await this.handedFrom?.attempt(this.runId, "submitted", FINISHED_BY_YOU);
      this.notice =
        outcome === "submitted"
          ? "Marked as applied in Job Ops."
          : this.sent
            ? "Submit was clicked, but the site didn't confirm it: check your email."
            : "Run stopped. Nothing was submitted.";
    } catch (error) {
      this.notice = `Couldn't record the end of the run: ${errorText(error)}`;
      this.trace.event("error", this.notice);
    }
    this.stopWatching();
    chrome.tabs.onRemoved.removeListener(this.onTabRemoved);
    await this.trace.close();
    await this.driver
      .highlight(
        null,
        outcome === "submitted"
          ? "Apply Copilot: applied ✓"
          : "Apply Copilot: stopped",
      )
      .catch(() => {});
    await release(this.browser, this.tabId);
    this.onChange(this.view());
  }

  /** The side panel is closing: stop without submitting anything. */
  async stop(): Promise<void> {
    if (!this.closed) this.dispatch({ type: "abort" });
  }
}
