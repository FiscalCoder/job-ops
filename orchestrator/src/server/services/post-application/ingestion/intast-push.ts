/**
 * Fork-only: after each Gmail sync, sends the owner's open interviews (company,
 * role, job description) to Intast, whose start screen lists them. Each push
 * replaces the whole list, so closed applications disappear by themselves.
 * Off unless the server has INTAST_URL, INTAST_IMPORT_TOKEN and INTAST_USER_ID.
 */

import { getUserId } from "@infra/request-context";
import { getAllJobs } from "@server/repositories/jobs";
import { listPostApplicationMessagesForJob } from "@server/repositories/post-application-messages";
import { getStageEvents } from "@server/services/applicationTracking";
import {
  type ApplicationStage,
  type Job,
  type PostApplicationMessage,
  STAGE_LABELS,
} from "@shared/types";
import { stripHtmlTags } from "@shared/utils/string";

// Intast rejects anything over these (int-ast-proj server/src/protocol.js).
const MAX_INTERVIEWS = 50;
const MAX_NAME_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 20_000;

const PUSH_TIMEOUT_MS = 15_000;
// An interview that began recently still counts as upcoming.
const STILL_UPCOMING_MS = 3 * 60 * 60 * 1000;

// Live conversations only: online assessments aren't interviews to sit through.
const INTERVIEW_STAGES = new Set<string>([
  "recruiter_screen",
  "hiring_manager_screen",
  "technical_interview",
  "onsite",
] satisfies ApplicationStage[]);

type InterviewEmail = PostApplicationMessage & {
  stageTarget: ApplicationStage;
};

export interface IntastConfig {
  url: string;
  token: string;
  userId: string;
}

interface IntastInterview {
  id: string;
  company: string;
  role: string;
  jobDescription: string;
  stage: string;
  interviewAt: string | null;
  confirmed: boolean;
}

export function getIntastConfig(
  env: NodeJS.ProcessEnv = process.env,
): IntastConfig | null {
  const url = env.INTAST_URL?.trim().replace(/\/+$/, "");
  const token = env.INTAST_IMPORT_TOKEN?.trim();
  const userId = env.INTAST_USER_ID?.trim();
  return url && token && userId ? { url, token, userId } : null;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[\d:.]*(?:Z|[+-]\d{2}:\d{2})?$/;

/** The job's interview emails, newest first, from every connected account. */
async function interviewEmails(jobId: string): Promise<InterviewEmail[]> {
  const { items } = await listPostApplicationMessagesForJob(jobId);
  return items
    .map((item) => item.message)
    .filter(
      (message): message is InterviewEmail =>
        message.processingStatus !== "ignored" &&
        message.stageTarget !== null &&
        INTERVIEW_STAGES.has(message.stageTarget),
    );
}

/** Only the newest interview email counts: an older one's time may be for another round. */
function statedTime(emails: readonly InterviewEmail[]): string | null {
  const value = emails[0]?.stageEventPayload?.interviewAt;
  return typeof value === "string" &&
    value.length <= 40 &&
    ISO_TIME.test(value) &&
    Number.isFinite(Date.parse(value))
    ? value
    : null;
}

function descriptionText(html: string | null): string {
  const raw = html ?? "";
  const text = /<\/?[a-z][^>]*>/i.test(raw) ? stripHtmlTags(raw) : raw.trim();
  return text.slice(0, MAX_DESCRIPTION_CHARS);
}

function toInterview(
  job: Job,
  stage: ApplicationStage,
  emails: readonly InterviewEmail[],
  confirmed: boolean,
): IntastInterview {
  return {
    id: job.id,
    company: job.employer.slice(0, MAX_NAME_CHARS),
    role: job.title.slice(0, MAX_NAME_CHARS),
    jobDescription: descriptionText(job.jobDescription),
    stage: STAGE_LABELS[stage],
    interviewAt: statedTime(emails),
    confirmed,
  };
}

/** Upcoming soonest first, then undated, then past (latest first). */
function byTime(now: number) {
  const key = ({ interviewAt }: IntastInterview): [number, number] => {
    if (!interviewAt) return [1, 0];
    // shortcut: a time without an offset sorts as server time; the phone shows it as local time.
    const at = Date.parse(interviewAt);
    return at >= now - STILL_UPCOMING_MS ? [0, at] : [2, -at];
  };
  return (a: IntastInterview, b: IntastInterview): number => {
    const [groupA, timeA] = key(a);
    const [groupB, timeB] = key(b);
    return groupA - groupB || timeA - timeB;
  };
}

async function interviewFor(job: Job): Promise<IntastInterview | null> {
  const stage = (await getStageEvents(job.id)).at(-1)?.toStage;
  if (stage === "closed" || stage === "offer") return null;
  const emails = await interviewEmails(job.id);
  if (stage && INTERVIEW_STAGES.has(stage))
    return toInterview(job, stage, emails, true);
  const guess = emails.find(
    (email) => email.processingStatus === "pending_user",
  );
  return guess ? toInterview(job, guess.stageTarget, emails, false) : null;
}

async function listInterviews(): Promise<IntastInterview[]> {
  const jobs = await getAllJobs(["applied", "in_progress"]);
  const found = await Promise.all(
    jobs.filter((job) => !job.outcome).map(interviewFor),
  );
  return found.filter((interview) => interview !== null);
}

/**
 * Replace Intast's interview list with the current user's. Returns how many
 * were sent, or null when this server or user doesn't push.
 */
export async function pushInterviews(
  deps: {
    env?: NodeJS.ProcessEnv;
    now?: number;
    fetch?: typeof fetch;
  } = {},
): Promise<number | null> {
  const config = getIntastConfig(deps.env);
  if (!config || getUserId() !== config.userId) return null;

  const interviews = [...(await listInterviews())]
    .sort(byTime(deps.now ?? Date.now()))
    .slice(0, MAX_INTERVIEWS);
  const response = await (deps.fetch ?? fetch)(`${config.url}/api/interviews`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${config.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ interviews }),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`Intast refused the interview list: HTTP ${response.status}`);
  return interviews.length;
}
