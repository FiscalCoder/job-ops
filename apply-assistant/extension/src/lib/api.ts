import type { CaptureReport } from "../capture/tracker";
import type { TraceApi, TraceEvent, TraceSnapshot } from "../trace/recorder";
import type { Ats } from "./boards/types";
import type { LookupResult, PendingLookup, ResultOutcome } from "./lookups";

/** Client for the apply-assistant server (same envelope as Job Ops: {ok, data, error}). */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface QueueItem {
  readonly jobId: string;
  readonly title: string;
  readonly employer: string;
  readonly score: number | null;
  /** Where Job Ops found the job (LinkedIn, Naukri, a job board). Absent on old servers. */
  readonly jobUrl?: string;
  /** Where it takes applications, when known (often captured from LinkedIn's Apply). */
  readonly applicationLink?: string | null;
  readonly target: {
    status: string;
    ats?: Ats;
    postingUrl?: string | null;
  };
  readonly plan: { summary: Record<string, number>; builtAt: string } | null;
  /** When the posting went up, if the job board said (absent on old servers). */
  readonly postedAt?: string | null;
  /** When Job Ops found it (absent on old servers). */
  readonly foundAt?: string | null;
  /** Where the job is, as the job board said ("Chennai, Tamil Nadu, India", "Remote"). */
  readonly location?: string | null;
  /** Pay as the listing states it, if it does. */
  readonly salary?: string | null;
  /** Set when the company takes only so many applications from you (Amazon: 1 per 6 months). */
  readonly companyLimit?: CompanyWindow | null;
}

/** Where you stand with a limited company (the server's view, from your Job Ops applications). */
/** A blocked company (a keyword: any company whose name contains it). */
export interface BlockedCompany {
  readonly name: string;
  /** Jobs blocking it skipped, which unblocking puts back. */
  readonly skippedJobs: number;
  /** When the block ends by itself (ISO); null: blocked until you unblock it. */
  readonly until: string | null;
}

export interface CompanyWindow {
  readonly id: number;
  readonly name: string;
  readonly maxApplications: number;
  readonly windowDays: number;
  readonly note: string;
  readonly used: readonly { jobId: string; title: string; appliedAt: string }[];
  readonly full: boolean;
  readonly nextOpen: string | null;
}

/** What the server did with a captured LinkedIn apply link. */
/** "yours", "server" (you run this server and saved no key) or null: Claude is off for you. */
export interface ClaudeKeyStatus {
  readonly source: "yours" | "server" | null;
  /** Your key's last characters ("…WXYZ"), when you saved one. */
  readonly hint: string | null;
}

/** What Claude cost in one run, in dollars. */
export interface RunCost {
  readonly runId: string;
  readonly jobId: string;
  readonly costUsd: number;
  readonly calls: number;
  readonly unpriced: number;
  readonly byModel: readonly {
    model: string;
    costUsd: number;
    calls: number;
  }[];
}

export interface ClaudeSummary {
  readonly totalUsd: number;
  readonly monthUsd: number;
  readonly todayUsd: number;
  readonly calls: number;
  readonly unpriced: number;
  readonly byModel: readonly { model: string; usd: number; calls: number }[];
  readonly since: string | null;
  readonly credit: {
    readonly amountUsd: number;
    readonly asOf: string;
    readonly spentSinceUsd: number;
    readonly remainingUsd: number;
  } | null;
}

/** Job Ops' DeepSeek spend (job scoring), counted from when tracking began, and its balance. */
export interface DeepSeekSpend {
  readonly trackedUsd: number;
  readonly monthUsd: number;
  readonly todayUsd: number;
  readonly calls: number;
  readonly since: string | null;
  readonly byFeature: readonly { feature: string | null; usd: number; calls: number }[];
  readonly balance: { readonly currency: string; readonly total: number } | null;
  readonly balanceError?: string;
}

export interface ClaudeCreditSetting {
  readonly amountUsd: number | null;
  readonly asOf: string | null;
}

export interface OperateShot {
  readonly data: string;
  readonly mediaType: "image/jpeg";
}

/** Starting Claude on a field, or the results of its last actions (one per action, in order). */
export type OperateRequest =
  | {
      readonly label: string;
      readonly wanted: string;
      readonly failure: string;
      readonly outline: string;
      readonly screenshot: OperateShot;
    }
  | {
      readonly session: string;
      readonly results: readonly {
        readonly id: string;
        readonly ok: boolean;
        readonly text?: string;
        readonly screenshot?: OperateShot;
      }[];
    };

/** Claude's next actions on the field (a computer member, or the element tool by ref). */
/** A page on the way to a job's form, for Claude (AUTOPILOT_PLAN.md §C). */
export interface NavigateRequest {
  readonly url: string;
  readonly title: string;
  /** One line per clickable element: "e3 | button | Apply now | https://…". */
  readonly outline: string;
  readonly text: string;
  /** Steps so far and what each did. */
  readonly history: readonly string[];
  readonly screenshot: { data: string; mediaType: "image/jpeg" | "image/png" };
  /** The job applied to, so a careers page listing several roles can be told apart. */
  readonly forJob?: NavJob;
}

/** The job autopilot is looking for, as the queue holds it. */
export interface NavJob {
  readonly title: string;
  readonly employer: string;
  readonly location?: string | null;
}

export interface NavigateAnswer {
  readonly action: "click" | "form" | "closed" | "login" | "stuck";
  readonly ref: string;
  readonly why: string;
  readonly cost: number;
  readonly spent: number;
}

export interface OperateTurn {
  readonly session: string;
  readonly calls: readonly {
    readonly id: string;
    readonly name: string;
    readonly toolset: "computer" | null;
    readonly input: unknown;
  }[];
  readonly done: boolean;
  readonly why: string;
  /** What Claude says the field shows when it finished (null: it didn't say). */
  readonly value: string | null;
  readonly cost: number;
}

/** What Job Ops' model read from a job's page (any of it may be missing). */
export interface ImportDraft {
  readonly title?: string | null;
  readonly employer?: string | null;
  readonly location?: string | null;
  readonly salary?: string | null;
  readonly deadline?: string | null;
  readonly jobType?: string | null;
  readonly jobLevel?: string | null;
}

export interface ImportJob {
  readonly title: string;
  readonly employer: string;
  readonly jobUrl: string;
  readonly applicationLink: string;
  readonly location?: string;
  readonly salary?: string;
  readonly deadline?: string;
  readonly jobType?: string;
  readonly jobLevel?: string;
  readonly jobDescription: string;
}

export type CaptureOutcome =
  | {
      readonly status: "saved" | "unchanged";
      readonly jobId: string;
      readonly title: string;
      readonly employer: string;
      readonly link: string;
    }
  | { readonly status: "unknown-job" }
  | { readonly status: "rejected"; readonly reason: string };

export interface KitItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly sensitive?: boolean;
}

/** GET /kit/:jobId: every answer for filling an application by hand. */
export interface Kit {
  readonly job: {
    readonly jobId: string;
    readonly title: string;
    readonly employer: string;
    readonly location: string | null;
    readonly applyUrl: string;
    readonly tailoredSummary: string | null;
  };
  readonly groups: readonly {
    readonly name: string;
    readonly items: readonly KitItem[];
    /** Shown closed until opened (each job's parts). */
    readonly collapsed?: boolean;
  }[];
}

export interface KitAnswer {
  readonly value: string;
  /** Where the answer came from, in words ("your saved answer (…)", "Claude's draft…"). */
  readonly how: string;
}

/** What became of a job unattended autopilot worked on ("sending": saved before Submit). */
export type AttemptStatus = "sending" | "submitted" | "unconfirmed" | "held";

export interface Attempt {
  readonly jobId: string;
  readonly runId: string;
  readonly status: AttemptStatus;
  readonly reason: string;
  readonly updatedAt: string;
}

/** A page the site refused, as it stands: what it says, and each field with what it shows. */
export interface RepairPage {
  readonly errors: readonly string[];
  readonly fields: readonly {
    readonly ref: string;
    readonly label: string;
    readonly kind: string;
    readonly required: boolean;
    readonly options: readonly string[];
    readonly shown: string;
  }[];
}

export interface RepairFixes {
  readonly fixes: readonly { readonly ref: string; readonly value: string }[];
  readonly why: string;
}

/** Claude reading a whole page takes a minute or so; nothing the server does takes longer. */
const ANSWER_WAIT_MS = 180_000;
const TRACE_WAIT_MS = 30_000;

export class ApplyClient implements TraceApi {
  constructor(
    readonly baseUrl: string,
    private readonly token: string | null,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  withToken(token: string): ApplyClient {
    return new ApplyClient(this.baseUrl, token, this.fetchImpl);
  }

  async login(username: string, password: string): Promise<string> {
    const data = await this.request<{ token: string }>("/auth/login", {
      username,
      password,
    });
    return data.token;
  }

  pending(): Promise<PendingLookup[]> {
    return this.request("/lookups/pending");
  }

  submit(result: LookupResult): Promise<ResultOutcome> {
    return this.request("/lookups/results", result);
  }

  capture(report: CaptureReport): Promise<CaptureOutcome> {
    return this.request("/captures", report);
  }

  /** Marks a company as taking only so many applications from you in a while. */
  limitCompany(limit: {
    name: string;
    maxApplications: number;
    windowDays: number;
    note?: string;
  }): Promise<unknown> {
    return this.request("/company-limits", limit, "PUT");
  }

  /** Job Ops' blocked companies, with how many jobs each block skipped. */
  blockedCompanies(): Promise<readonly BlockedCompany[]> {
    return this.request("/blocked-companies");
  }

  /**
   * Blocks a company (any whose name contains it) and skips its Ready and Discovered jobs.
   * `days`: the block ends that many days after your last application there.
   */
  blockCompany(
    name: string,
    days?: number,
  ): Promise<{ name: string; skippedJobs: number; until: string | null }> {
    return this.request(
      "/blocked-companies",
      days ? { name, days } : { name },
      "PUT",
    );
  }

  /** Unblocks it and puts back the jobs blocking it skipped. */
  unblockCompany(
    name: string,
  ): Promise<{ name: string; restoredJobs: number }> {
    return this.request(
      `/blocked-companies/${encodeURIComponent(name)}`,
      undefined,
      "DELETE",
    );
  }

  unlimitCompany(id: number): Promise<unknown> {
    return this.request(`/company-limits/${id}`, undefined, "DELETE");
  }

  queue(): Promise<QueueItem[]> {
    return this.request("/queue");
  }

  /** Whose Claude key your Claude calls use (your key itself is never sent back). */
  claudeKey(): Promise<ClaudeKeyStatus> {
    return this.request("/settings/claude");
  }

  saveClaudeKey(apiKey: string): Promise<ClaudeKeyStatus> {
    return this.request("/settings/claude", { apiKey }, "PUT");
  }

  removeClaudeKey(): Promise<ClaudeKeyStatus> {
    return this.request("/settings/claude", undefined, "DELETE");
  }

  /** What Claude has cost in one run (the run card). */
  runCost(runId: string): Promise<RunCost> {
    return this.request(`/runs/${encodeURIComponent(runId)}/cost`);
  }

  /** Everything you've spent on Claude, with the credit estimate (Settings). */
  claudeSummary(): Promise<ClaudeSummary> {
    return this.request("/usage/claude/summary");
  }

  /** DeepSeek's spend and balance, from Job Ops (it scores the jobs). */
  deepseekSpend(): Promise<DeepSeekSpend> {
    return this.request("/usage/deepseek");
  }

  /** The Claude credit you loaded and when (an estimate: Anthropic has no API for what's left). */
  claudeCredit(): Promise<ClaudeCreditSetting> {
    return this.request("/settings/claude-credit");
  }

  saveClaudeCredit(amountUsd: number, asOf: string): Promise<ClaudeCreditSetting> {
    return this.request("/settings/claude-credit", { amountUsd, asOf }, "PUT");
  }

  clearClaudeCredit(): Promise<ClaudeCreditSetting> {
    return this.request("/settings/claude-credit", undefined, "DELETE");
  }

  /** Job Ops' model reads a job's details from its page's text (read in your browser). */
  readJob(page: { url: string; content: string }): Promise<{
    job: ImportDraft;
    warning: string | null;
  }> {
    return this.request("/jobs/import/read", page);
  }

  /** Adds a job to Job Ops (its manual import); Job Ops then tailors and scores it. */
  importJob(job: ImportJob): Promise<{ jobId: string; status: string }> {
    return this.request("/jobs/import", { job });
  }

  /** Why the job scored what it did (Job Ops' reason). */
  scoreReason(
    jobId: string,
  ): Promise<{ score: number | null; reason: string | null }> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/score`);
  }

  plan(jobId: string): Promise<unknown> {
    return this.request(`/plans/${encodeURIComponent(jobId)}`);
  }

  /** Workday: a plan for the wizard page you're on, from its fields. */
  planPage(jobId: string, page: unknown): Promise<unknown> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/page`, page);
  }

  /** Workday: Claude picks the closest of a field's choices to your answer. */
  choose(
    jobId: string,
    ask: { label: string; wanted: string; options: readonly string[] },
  ): Promise<{ value: string | readonly string[]; why: string }> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/choose`, ask);
  }

  /** The list pick made before for this question and your answer (no Claude call); null when none. */
  rememberedPick(
    jobId: string,
    ask: { label: string; wanted: string },
  ): Promise<{ value: string | null }> {
    return this.request(
      `/plans/${encodeURIComponent(jobId)}/choose/remembered`,
      ask,
    );
  }

  /** What a field took on the page, when it wasn't what was planned: the next visit starts from it. */
  settled(
    jobId: string,
    field: {
      ref: string;
      label: string;
      planned: string | readonly string[] | null;
      value: string | readonly string[];
    },
  ): Promise<unknown> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/settled`, field);
  }

  /** You corrected a field a list pick filled: the pick is forgotten (never reused). */
  forgetPick(
    jobId: string,
    ask: { label: string; value: string },
  ): Promise<{ forgotten: number }> {
    return this.request(
      `/plans/${encodeURIComponent(jobId)}/choose/forget`,
      ask,
    );
  }

  /** Workday: broader words to search a list for when your answer's own words found nothing. */
  searchTerms(
    jobId: string,
    ask: { label: string; wanted: string },
  ): Promise<{ terms: readonly string[] }> {
    return this.request(
      `/plans/${encodeURIComponent(jobId)}/search-terms`,
      ask,
    );
  }

  /** Any company's form: Claude's steps for a field the extension couldn't fill. */
  act(
    jobId: string,
    ask: { label: string; wanted: string; html: string; failure: string },
  ): Promise<{
    steps: readonly {
      action: "click" | "type" | "press" | "pick" | "wait";
      value: string;
    }[];
    why: string;
  }> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/act`, ask);
  }

  /** The site refused the page: the fields Claude says to set, and to what. */
  repair(jobId: string, page: RepairPage): Promise<RepairFixes> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/repair`, page);
  }

  /** "Let Claude do it": starts Claude on one field, or sends its last actions' results. */
  operate(jobId: string, body: OperateRequest): Promise<OperateTurn> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/operate`, body);
  }

  stopOperate(jobId: string, session: string): Promise<unknown> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/operate/stop`, {
      session,
    });
  }

  /** Autopilot: Claude's next step from the job's link to its form. */
  navigate(jobId: string, page: NavigateRequest): Promise<NavigateAnswer> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/navigate`, page);
  }

  /** What Claude has cost on this job since a time (ISO): autopilot's bar. */
  jobCost(
    jobId: string,
    since: string,
  ): Promise<{ cost: number; calls: number; unpriced: number }> {
    return this.request(
      `/trace/jobs/${encodeURIComponent(jobId)}/cost?since=${encodeURIComponent(since)}`,
    );
  }

  /** Unattended: saved per job; refused (409) when another run may have sent it already. */
  attempt(
    jobId: string,
    attempt: { runId: string; status: AttemptStatus; reason: string },
  ): Promise<unknown> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/attempt`, attempt);
  }

  attempts(): Promise<Attempt[]> {
    return this.request("/attempts");
  }

  /** Your account on an application site, made the first time one is needed. */
  siteAccount(
    jobId: string,
    host: string,
  ): Promise<{ host: string; email: string; password: string; ready: boolean; country?: string | null; firstName?: string | null; lastName?: string | null; phone?: string | null }> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/account`, { host });
  }

  /** A new password for the site, after its "Forgot your password?". */
  siteAccountRenew(
    jobId: string,
    host: string,
  ): Promise<{ host: string; email: string; password: string; ready: boolean }> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/account/renew`, { host });
  }

  siteAccountReady(jobId: string, host: string): Promise<unknown> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/account/ready`, {
      host,
    });
  }

  /** Sign-ins you shared for auto-apply, without their cookies. */
  siteLogins(): Promise<{ host: string; until: string | null; savedAt: string }[]> {
    return this.request("/site-logins");
  }

  saveSiteLogin(login: {
    host: string;
    cookies: readonly chrome.cookies.Cookie[];
    until: string | null;
  }): Promise<unknown> {
    return this.request("/site-logins", login);
  }

  siteLoginCookies(): Promise<{ host: string; savedAt: string; cookies: chrome.cookies.Cookie[] }[]> {
    return this.request("/site-logins/cookies");
  }

  removeSiteLogin(host: string): Promise<unknown> {
    return this.request(`/site-logins/${encodeURIComponent(host)}`, undefined, "DELETE");
  }

  /** The code or link the site emailed you since then (read from your Gmail). */
  verification(
    jobId: string,
    host: string,
    since: string,
    /** An older email's confirmation link, never opened before. */
    older = false,
  ): Promise<{ code: string | null; link: string | null }> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/verification`, {
      host,
      since,
      older,
    });
  }

  /** A posting you agreed is closed (or its link broken): expired in Job Ops. */
  expireJob(jobId: string, reason: string): Promise<unknown> {
    return this.request(`/jobs/${encodeURIComponent(jobId)}/expire`, {
      reason,
    });
  }

  /** The job's form is this Greenhouse, Ashby or Lever posting (reached from a job board). */
  saveApplicationLink(jobId: string, url: string): Promise<unknown> {
    return this.request(
      `/jobs/${encodeURIComponent(jobId)}/application-link`,
      { url },
    );
  }

  /** A site's saved steps, by question. */
  recipes(host: string): Promise<
    readonly {
      labelKey: string;
      steps: readonly {
        action: "click" | "type" | "press" | "pick" | "wait";
        value: string;
      }[];
      worked: number;
      failed: number;
    }[]
  > {
    return this.request(`/recipes?host=${encodeURIComponent(host)}`);
  }

  /** How a site's steps did (Claude's steps that worked become its recipe). */
  recordRecipe(result: {
    host: string;
    label: string;
    steps: readonly { action: string; value: string }[];
    ok: boolean;
    jobId: string;
  }): Promise<unknown> {
    return this.request("/recipes", result);
  }

  startRun(jobId: string): Promise<{ id: string }> {
    return this.request("/runs", { jobId });
  }

  logAction(runId: string, action: Record<string, unknown>): Promise<unknown> {
    return this.request(`/runs/${encodeURIComponent(runId)}/actions`, action);
  }

  completeRun(
    runId: string,
    outcome: "submitted" | "aborted",
  ): Promise<unknown> {
    return this.request(`/runs/${encodeURIComponent(runId)}/complete`, {
      outcome,
    });
  }

  traceEvents(events: readonly TraceEvent[]): Promise<unknown> {
    return this.request("/trace/events", { events });
  }

  traceSnapshot(snapshot: TraceSnapshot): Promise<unknown> {
    return this.request("/trace/snapshots", snapshot);
  }

  kit(jobId: string): Promise<Kit> {
    return this.request(`/kit/${encodeURIComponent(jobId)}`);
  }

  /** "Tell agent": Claude's proposal for one field from your instruction (nothing is filled). */
  tellAgent(
    jobId: string,
    body: {
      ref: string;
      instruction: string;
      field?: { label: string; type: string; options: readonly string[] };
    },
  ): Promise<{ value: string | readonly string[]; why: string }> {
    return this.request(`/plans/${encodeURIComponent(jobId)}/tell`, body);
  }

  /** Remembers your answer to a form question for the next form that asks it. */
  learn(answer: {
    jobId: string;
    label: string;
    type: string;
    value: string | readonly string[];
    how: "edited" | "typed" | "accepted";
  }): Promise<unknown> {
    return this.request("/learned", answer);
  }

  /** You applied by hand, or skipped the job: Job Ops' own apply/skip actions. */
  kitOutcome(
    jobId: string,
    outcome: "applied" | "skipped",
  ): Promise<{ status: string }> {
    return this.request(`/kit/${encodeURIComponent(jobId)}/outcome`, {
      outcome,
    });
  }

  kitAnswer(
    jobId: string,
    question: {
      question: string;
      options?: string[];
      long?: boolean;
      /** How you want it written ("comma-separated skills"); outranks the usual rules. */
      instruction?: string;
    },
  ): Promise<KitAnswer> {
    return this.request(`/kit/${encodeURIComponent(jobId)}/answer`, question);
  }

  /** The job's tailored PDF, as base64 plus the file name the server chose. */
  async resumePdf(jobId: string): Promise<{ base64: string; name: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl.replace(/\/+$/, "")}/jobs/${encodeURIComponent(jobId)}/resume.pdf`,
      { headers: this.token ? { authorization: `Bearer ${this.token}` } : {} },
    );
    if (!res.ok)
      throw new ApiError(
        res.status,
        "RESUME_UNAVAILABLE",
        "The tailored PDF isn't available from Job Ops",
      );
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const name =
      res.headers
        .get("content-disposition")
        ?.match(/filename="([^"]+)"/)?.[1] ?? "Resume.pdf";
    return { base64: btoa(binary), name };
  }

  private async request<T>(
    path: string,
    body?: unknown,
    method?: "PUT" | "DELETE",
  ): Promise<T> {
    const res = await this.fetchImpl(
      `${this.baseUrl.replace(/\/+$/, "")}${path}`,
      {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // A dropped connection can leave a request unanswered for good, and the run with it.
        signal: AbortSignal.timeout(path.startsWith("/trace") ? TRACE_WAIT_MS : ANSWER_WAIT_MS),
      },
    );
    const payload = (await res.json().catch(() => null)) as {
      ok: boolean;
      data: T;
      error?: { code: string; message: string };
    } | null;
    if (!res.ok || !payload?.ok)
      throw new ApiError(
        res.status,
        payload?.error?.code ?? "ERROR",
        payload?.error?.message ?? `apply-assistant answered ${res.status}`,
      );
    return payload.data;
  }
}
