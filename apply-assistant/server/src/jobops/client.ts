import { z } from "zod";
import type { ClaudeRoom } from "../claude/daily-limit.js";

/**
 * Thin client for the existing Job Ops HTTP API. apply-assistant never touches Job Ops'
 * database or code; everything goes through these endpoints (covered by contract tests).
 */

export class JobOpsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "JobOpsError";
  }
}

export interface JobOpsUser {
  readonly id: string;
  readonly username: string;
  /** Job Ops' admin: the one person apply-assistant's data belonged to before it had users. */
  readonly isSystemAdmin?: boolean;
}

export interface JobOpsJob {
  readonly id: string;
  readonly title: string;
  readonly employer: string;
  readonly status: string;
  readonly jobUrl: string;
  readonly applicationLink: string | null;
  readonly suitabilityScore: number | null;
  /** Where freehire found the job (links.ts). */
  readonly listingType?: string | null;
  /** When the posting went up (as the job board said), if known. */
  readonly datePosted?: string | null;
  /** When you applied (Job Ops sets it on "applied"). */
  readonly appliedAt?: string | null;
  /** When Job Ops found it. */
  readonly discoveredAt?: string | null;
  /** Where the job is ("Chennai, Tamil Nadu, India", "Remote"), as the job board said. */
  readonly location?: string | null;
  /** Pay as the listing states it ("INR 30-45 LPA"), if it does. */
  readonly salary?: string | null;
}

export interface JobOpsJobDetail extends JobOpsJob {
  readonly location: string | null;
  readonly jobDescription: string | null;
  /** The summary Job Ops wrote for this job's tailored resume (absent in older fakes). */
  readonly tailoredSummary?: string | null;
  /** The tailored resume's headline. */
  readonly tailoredHeadline?: string | null;
  /** The tailored resume's skills: JSON of [{ name, keywords }]. */
  readonly tailoredSkills?: string | null;
  /** Projects picked for this job's resume: comma-separated design-resume ids. */
  readonly selectedProjectIds?: string | null;
  /** Why it scored what it did ("Skills 42/50 · Experience 30/30 · … — reason"). */
  readonly suitabilityReason?: string | null;
}

export interface JobUpdate {
  readonly applicationLink?: string | null;
  /** ready / discovered: putting back a job that blocking a company skipped. */
  readonly status?: "applied" | "expired" | "ready" | "discovered";
}

/** Job Ops' manual import: what its model read from a job's page (any field may be missing). */
export const importDraftSchema = z.object({
  title: z.string().nullish(),
  employer: z.string().nullish(),
  location: z.string().nullish(),
  salary: z.string().nullish(),
  deadline: z.string().nullish(),
  jobType: z.string().nullish(),
  jobLevel: z.string().nullish(),
});
export type ImportDraft = z.infer<typeof importDraftSchema>;

/** A job to add to Job Ops (its manual import). */
export interface ImportJob {
  readonly title: string;
  readonly employer: string;
  readonly jobUrl: string;
  readonly applicationLink?: string;
  readonly location?: string;
  readonly salary?: string;
  readonly deadline?: string;
  readonly jobType?: string;
  readonly jobLevel?: string;
  readonly jobDescription: string;
}

export interface JobNote {
  readonly title: string;
  readonly content: string;
}

/** The subset of Job Ops that apply-assistant depends on (also what tests fake). */
export interface JobOpsApi {
  /** Absent in tests: the daily Claude cap is then the setting alone. */
  claudePace?(token: string): Promise<ClaudeRoom>;
  login(
    username: string,
    password: string,
  ): Promise<{ token: string; expiresIn: number }>;
  me(token: string): Promise<JobOpsUser>;
  listJobs(
    token: string,
    statuses: readonly string[],
  ): Promise<{ jobs: JobOpsJob[]; total: number; revision: string }>;
  getJob(token: string, jobId: string): Promise<JobOpsJobDetail>;
  updateJob(token: string, jobId: string, update: JobUpdate): Promise<void>;
  /** Job Ops' own "Applied" action: status, applied date and the Applied stage event. */
  markApplied(token: string, jobId: string): Promise<void>;
  /** Job Ops' own "Skip" action. */
  skipJob(token: string, jobId: string): Promise<void>;
  /**
   * Job Ops' blocked company keywords (Settings): discovery drops any company whose name
   * contains one. Absent in fakes that don't need it.
   */
  getBlockedCompanies?(token: string): Promise<string[]>;
  setBlockedCompanies?(
    token: string,
    keywords: readonly string[],
  ): Promise<void>;
  addNote(token: string, jobId: string, note: JobNote): Promise<void>;
  getPdf(token: string, jobId: string): Promise<Uint8Array>;
  /** Resume Studio document (Reactive Resume JSON): the source the tailored PDFs are built from. */
  getDesignResume(token: string): Promise<unknown>;
  /** Manual import: Job Ops' model reads a job's description into its details (absent in fakes). */
  inferJob?(
    token: string,
    jobDescription: string,
  ): Promise<{ job: ImportDraft; warning: string | null }>;
  /** Manual import: adds the job (Job Ops then tailors and scores it, per your settings). */
  importJob?(
    token: string,
    job: ImportJob,
  ): Promise<{ id: string; status: string }>;
  /** Job Ops' own model spend (DeepSeek scoring) and DeepSeek's balance (absent in fakes). */
  getAiSpend?(token: string): Promise<JobOpsAiSpend>;
  /** The code or confirmation link a site just emailed you, from your Gmail (absent in fakes). */
  findVerification?(
    token: string,
    ask: { host: string; employer: string; since: string; older?: boolean; opened?: readonly string[] },
  ): Promise<SiteVerification>;
}

const siteVerification = z.object({
  code: z.string().nullable(),
  link: z.string().nullable(),
});
export type SiteVerification = z.infer<typeof siteVerification>;

const deepSeekSpend = z.object({
  trackedUsd: z.number(),
  monthUsd: z.number(),
  todayUsd: z.number(),
  calls: z.number(),
  since: z.string().nullable(),
  byFeature: z.array(
    z.object({ feature: z.string().nullable(), usd: z.number(), calls: z.number() }),
  ),
  balance: z
    .object({ currency: z.string(), total: z.number() })
    .passthrough()
    .nullable(),
  balanceError: z.string().optional(),
});
const aiSpendData = z.object({ deepseek: deepSeekSpend });
export type JobOpsAiSpend = z.infer<typeof aiSpendData>;

export interface SubscriptionCallBody {
  readonly model: string;
  readonly purpose?: string;
  readonly effort?: "low" | "medium" | "high";
  /** Today's Claude share is used up: only the ChatGPT login or API fallback may answer. */
  readonly skipClaude?: boolean;
  readonly system?: string;
  readonly messages: readonly {
    readonly role: "user" | "assistant";
    readonly content:
      | string
      | readonly (
          | { readonly type: "text"; readonly text: string }
          | {
              readonly type: "image";
              readonly mediaType: string;
              readonly data: string;
            }
        )[];
  }[];
  readonly schema: Record<string, unknown>;
}
const count = z.number().int().nonnegative().nullish();
const claudeRoom = z.object({
  weight: z.number().nonnegative().optional(),
  pace: z.object({ go: z.boolean().optional() }).passthrough().optional(),
});
const subscriptionReply = z.object({
  /** "fallback": Claude couldn't, so the user's ChatGPT login or API fallback answered. */
  provider: z.enum(["claude_cli", "fallback"]).optional(),
  text: z.string(),
  usage: z
    .object({
      input_tokens: count,
      output_tokens: count,
      cache_read_input_tokens: count,
      cache_creation_input_tokens: count,
    })
    .passthrough()
    .nullable(),
});
export type SubscriptionReply = z.infer<typeof subscriptionReply>;

const errorEnvelope = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
});

const loginData = z.object({ token: z.string().min(1), expiresIn: z.number() });
const meData = z.object({
  user: z.object({
    id: z.string(),
    username: z.string(),
    isSystemAdmin: z.boolean().optional(),
  }),
});
const designResumeData = z.object({ resumeJson: z.unknown() });
const blockedSettingData = z
  .object({
    blockedCompanyKeywords: z
      .object({ value: z.array(z.string()) })
      .passthrough()
      .optional(),
  })
  .passthrough();
const jobShape = z
  .object({
    id: z.string(),
    title: z.string(),
    employer: z.string(),
    status: z.string(),
    jobUrl: z.string(),
    applicationLink: z.string().nullable().optional(),
    suitabilityScore: z.number().nullable().optional(),
    listingType: z.string().nullable().optional(),
    datePosted: z.string().nullable().optional(),
    appliedAt: z.string().nullable().optional(),
    discoveredAt: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    salary: z.string().nullable().optional(),
  })
  .passthrough();
const jobsData = z.object({
  jobs: z.array(jobShape),
  total: z.number(),
  revision: z.string(),
});
const jobDetailData = jobShape.extend({
  location: z.string().nullable().optional(),
  jobDescription: z.string().nullable().optional(),
  tailoredSummary: z.string().nullable().optional(),
  tailoredHeadline: z.string().nullable().optional(),
  tailoredSkills: z.string().nullable().optional(),
  selectedProjectIds: z.string().nullable().optional(),
  suitabilityReason: z.string().nullable().optional(),
});

/**
 * Naukri's "apply on company site" click tracker, saved as the application link by older
 * Naukri scrapes: it errors unless clicked from a signed-in Naukri page, so the listing is used.
 */
const NAUKRI_TRACKER = /^https:\/\/www\.naukri\.com\/.*\/saveCompanyApply/i;

const toJob = (job: z.infer<typeof jobShape>): JobOpsJob => ({
  id: job.id,
  title: job.title,
  employer: job.employer,
  status: job.status,
  jobUrl: job.jobUrl,
  applicationLink:
    job.applicationLink && !NAUKRI_TRACKER.test(job.applicationLink)
      ? job.applicationLink
      : null,
  suitabilityScore: job.suitabilityScore ?? null,
  listingType: job.listingType ?? null,
  datePosted: job.datePosted ?? null,
  appliedAt: job.appliedAt ?? null,
  discoveredAt: job.discoveredAt ?? null,
  location: job.location ?? null,
  salary: job.salary ?? null,
});

export class JobOpsClient implements JobOpsApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async login(username: string, password: string) {
    return this.request("/api/auth/login", loginData, {
      method: "POST",
      body: { username, password },
    });
  }

  async me(token: string): Promise<JobOpsUser> {
    const data = await this.request("/api/auth/me", meData, { token });
    return {
      id: data.user.id,
      username: data.user.username,
      isSystemAdmin: data.user.isSystemAdmin === true,
    };
  }

  async listJobs(token: string, statuses: readonly string[]) {
    const query = new URLSearchParams({
      status: statuses.join(","),
      view: "list",
    });
    const data = await this.request(`/api/jobs?${query}`, jobsData, { token });
    return {
      total: data.total,
      revision: data.revision,
      jobs: data.jobs.map(toJob),
    };
  }

  async getJob(token: string, jobId: string): Promise<JobOpsJobDetail> {
    const job = await this.request(
      `/api/jobs/${encodeURIComponent(jobId)}`,
      jobDetailData,
      { token },
    );
    return {
      ...toJob(job),
      location: job.location ?? null,
      jobDescription: job.jobDescription ?? null,
      tailoredSummary: job.tailoredSummary ?? null,
      tailoredHeadline: job.tailoredHeadline ?? null,
      tailoredSkills: job.tailoredSkills ?? null,
      selectedProjectIds: job.selectedProjectIds ?? null,
      suitabilityReason: job.suitabilityReason ?? null,
    };
  }

  async updateJob(
    token: string,
    jobId: string,
    update: JobUpdate,
  ): Promise<void> {
    await this.request(`/api/jobs/${encodeURIComponent(jobId)}`, z.unknown(), {
      method: "PATCH",
      token,
      body: update,
    });
  }

  async markApplied(token: string, jobId: string): Promise<void> {
    await this.request(
      `/api/jobs/${encodeURIComponent(jobId)}/apply`,
      z.unknown(),
      { method: "POST", token, body: {} },
    );
  }

  async getBlockedCompanies(token: string): Promise<string[]> {
    const data = await this.request("/api/settings", blockedSettingData, {
      token,
    });
    return data.blockedCompanyKeywords?.value ?? [];
  }

  async setBlockedCompanies(
    token: string,
    keywords: readonly string[],
  ): Promise<void> {
    await this.request("/api/settings", z.unknown(), {
      method: "PATCH",
      token,
      body: { blockedCompanyKeywords: keywords },
    });
  }

  async skipJob(token: string, jobId: string): Promise<void> {
    await this.request(
      `/api/jobs/${encodeURIComponent(jobId)}/skip`,
      z.unknown(),
      { method: "POST", token, body: {} },
    );
  }

  async addNote(token: string, jobId: string, note: JobNote): Promise<void> {
    await this.request(
      `/api/jobs/${encodeURIComponent(jobId)}/notes`,
      z.unknown(),
      { method: "POST", token, body: note },
    );
  }

  async getPdf(token: string, jobId: string): Promise<Uint8Array> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/jobs/${encodeURIComponent(jobId)}/pdf`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    );
    if (!res.ok) throw await toJobOpsError(res);
    return new Uint8Array(await res.arrayBuffer());
  }

  async getDesignResume(token: string): Promise<unknown> {
    const data = await this.request("/api/design-resume", designResumeData, {
      token,
    });
    return data.resumeJson;
  }

  async inferJob(
    token: string,
    jobDescription: string,
  ): Promise<{ job: ImportDraft; warning: string | null }> {
    const data = await this.request(
      "/api/manual-jobs/infer",
      z.object({ job: importDraftSchema, warning: z.string().nullish() }),
      { method: "POST", token, body: { jobDescription } },
    );
    return { job: data.job, warning: data.warning ?? null };
  }

  async importJob(
    token: string,
    job: ImportJob,
  ): Promise<{ id: string; status: string }> {
    return this.request(
      "/api/manual-jobs/import",
      z.object({ id: z.string(), status: z.string() }),
      { method: "POST", token, body: { job } },
    );
  }

  async getAiSpend(token: string): Promise<JobOpsAiSpend> {
    return this.request("/api/ai-spend", aiSpendData, { token });
  }

  async findVerification(
    token: string,
    ask: { host: string; employer: string; since: string; older?: boolean; opened?: readonly string[] },
  ): Promise<SiteVerification> {
    return this.request("/api/verification-mail", siteVerification, {
      method: "POST",
      token,
      body: ask,
    });
  }

  /** How much Claude the caller's accounts have room for now (see daily-limit.ts). */
  async claudePace(token: string): Promise<ClaudeRoom> {
    return this.request("/api/llm-auth/claude/pace", claudeRoom, { token });
  }

  /** One AI call through Job Ops: the caller's Claude login, then their other providers. */
  async claudeMessages(
    token: string,
    body: SubscriptionCallBody,
  ): Promise<SubscriptionReply> {
    return this.request("/api/llm/claude-messages", subscriptionReply, {
      method: "POST",
      token,
      body,
    });
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { method?: string; token?: string; body?: unknown } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.body !== undefined)
      headers["content-type"] = "application/json";
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
    if (!res.ok) throw await toJobOpsError(res);
    const payload: unknown = await res.json().catch(() => null);
    const envelope = z
      .object({ ok: z.literal(true), data: schema })
      .safeParse(payload);
    if (!envelope.success) {
      throw new JobOpsError(
        502,
        "UNEXPECTED_RESPONSE",
        `Job Ops returned an unexpected response for ${path}`,
      );
    }
    return envelope.data.data as T;
  }
}

async function toJobOpsError(res: Response): Promise<JobOpsError> {
  const payload: unknown = await res.json().catch(() => null);
  const parsed = errorEnvelope.safeParse(payload);
  return parsed.success
    ? new JobOpsError(
        res.status,
        parsed.data.error.code,
        parsed.data.error.message,
      )
    : new JobOpsError(
        res.status,
        "HTTP_ERROR",
        `Job Ops responded with HTTP ${res.status}`,
      );
}
