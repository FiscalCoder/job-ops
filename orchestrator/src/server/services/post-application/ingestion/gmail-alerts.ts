/**
 * Fork-only: every hour, Claude (or whichever model the user picked) reads the
 * new emails in the user's Primary inbox and the ones that need the user to do
 * something are pushed to their phone through ntfy. Opt-in per user
 * (Settings → Automatic runs); the server needs NTFY_URL and NTFY_TOKEN.
 */

import { logger } from "@infra/logger";
import { getTenantId, getUserId } from "@infra/request-context";
import { db, schema } from "@server/db/index";
import { getPostApplicationIntegration } from "@server/repositories/post-application-integrations";
import {
  isAutomationEnabled,
  readPrivateSetting,
  writePrivateSetting,
} from "@server/services/automation/automation-settings";
import type { JsonSchemaDefinition } from "@server/services/llm/types";
import {
  createConfiguredLlmService,
  resolveLlmModel,
} from "@server/services/modelSelection";
import { eq } from "drizzle-orm";
import {
  extractBodyText,
  type GmailHeader,
  gmailApi,
  getMessageFull,
  getMessageMetadata,
  resolveGmailAccessToken,
} from "./gmail-api";

const CHECKED_AT_KEY = "gmailAlertsCheckedAt";
const MAX_EMAILS_PER_RUN = 50;
const FIRST_LOOKBACK_SECONDS = 24 * 60 * 60;
// The model reads each email whole up to this size; only huge newsletters or
// long reply chains get cut, and quoted history sits at the bottom.
const EMAIL_CHAR_LIMIT = 20_000;
const BATCH_CHAR_LIMIT = 150_000;
// ntfy's default message limit is 4 KB; the full email is one tap away in Gmail.
const NTFY_MESSAGE_BYTES = 3_900;
// Two short lines on a phone; the model is asked for less, this is the backstop.
const SUMMARY_CHARS = 220;

export interface NtfyConfig {
  url: string;
  token: string;
}

export interface AlertEmail {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  date: string;
  body: string;
}

export interface EmailVerdict {
  index: number;
  urgent: boolean;
  summary: string;
}

export interface NtfyMessage {
  topic: string;
  title: string;
  message: string;
  priority: number;
  tags: string[];
  // No `click`: tapping the notification opens it in the ntfy app (user's
  // choice); Gmail is a button.
  actions: Array<{ action: "view"; label: string; url: string }>;
}

export function getNtfyConfig(env: NodeJS.ProcessEnv = process.env): NtfyConfig | null {
  const url = env.NTFY_URL?.trim().replace(/\/+$/, "");
  const token = env.NTFY_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

/** ntfy topic names allow letters, digits, - and _ (max 64). */
export function alertTopicFor(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 57);
  return `gmail-${slug || "inbox"}`;
}

/** The current user's ntfy topic: gmail-<username>. */
export async function currentAlertTopic(): Promise<string> {
  const userId = getUserId();
  if (userId) {
    const [user] = await db
      .select({ username: schema.users.username })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    if (user) return alertTopicFor(user.username);
  }
  return alertTopicFor(getTenantId() ?? "inbox");
}

export function buildAlertQuery(afterEpochSeconds: number): string {
  return `in:inbox category:primary -from:me after:${afterEpochSeconds}`;
}

/** Cut text to at most `maxBytes` of UTF-8 without splitting a character. */
export function fitBytes(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  const cut = new TextDecoder().decode(bytes.slice(0, maxBytes - 3));
  return `${cut.replace(/�$/, "")}...`;
}

export function buildPrompt(emails: readonly AlertEmail[]): string {
  const perEmail = Math.min(
    EMAIL_CHAR_LIMIT,
    Math.floor(BATCH_CHAR_LIMIT / Math.max(1, emails.length)),
  );
  const listed = emails
    .map(
      (email, i) => `=== Email ${i + 1} ===
From: ${email.from}
Subject: ${email.subject}
Date: ${email.date}

${email.body.slice(0, perEmail)}`,
    )
    .join("\n\n");

  return `You triage a personal Gmail inbox. The owner is job hunting and wants a phone notification only for emails that need them to do something.

NOTIFY:
- a real person writing to them: recruiters, people reaching out, replies to their emails
- interview invites, scheduling requests, assessments or tests with a deadline
- anything with a deadline or a request: forms to fill, documents to send, college or visa emails
- bills or payments due, account problems they must fix (payment failed, account locked)

DO NOT NOTIFY:
- newsletters, promotions, job-alert digests, LinkedIn or social-network notifications
- automatic "we received your application" confirmations
- receipts, order or shipping updates
- OTPs, login or verification codes, sign-in links, password resets (they asked for those themselves)
When unsure whether a real person needs a reply, notify.

For each email to notify, return its number, urgent (true when there is a deadline within about 2 days, an interview to schedule, or someone waiting on a reply about a job), and a summary of at most 2 short sentences and under 200 characters in total: what the email says, then what the owner needs to do and by when. Plain text, no markdown. Leave out emails that don't need notifying.

${listed}`;
}

const VERDICT_SCHEMA: JsonSchemaDefinition = {
  name: "gmail_alerts",
  schema: {
    type: "object",
    properties: {
      alerts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "integer", description: "1-based email number." },
            urgent: { type: "boolean" },
            summary: {
              type: "string",
              description: "At most 2 short sentences, under 200 characters: what it says, then what to do and by when.",
            },
          },
          required: ["index", "urgent", "summary"],
          additionalProperties: false,
        },
      },
    },
    required: ["alerts"],
    additionalProperties: false,
  },
};

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3).trimEnd()}...`;
}

function senderName(from: string): string {
  const name = from.replace(/<[^>]*>/, "").replace(/"/g, "").trim();
  return name || from.trim();
}

export function toNtfyMessage(
  email: AlertEmail,
  verdict: EmailVerdict,
  topic: string,
  accountEmail: string | null,
): NtfyMessage {
  const body = email.body.replace(/\n{3,}/g, "\n\n").trim();
  const account = accountEmail ? `?authuser=${encodeURIComponent(accountEmail)}` : "";
  // Collapsed, the phone shows the subject and the summary; expanding the
  // notification (or opening it in the ntfy app) shows the email below it.
  return {
    topic,
    title: (email.subject.trim() || "(no subject)").slice(0, 200),
    message: fitBytes(
      `${clip(verdict.summary.trim(), SUMMARY_CHARS)}\n\n——— From ${senderName(email.from)} ———\n${body}`,
      NTFY_MESSAGE_BYTES,
    ),
    priority: verdict.urgent ? 5 : 3,
    tags: [verdict.urgent ? "rotating_light" : "envelope"],
    actions: [
      {
        action: "view",
        label: "Open in Gmail",
        url: `https://mail.google.com/mail/${account}#all/${email.threadId}`,
      },
    ],
  };
}

export async function sendNtfy(config: NtfyConfig, message: NtfyMessage): Promise<void> {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`ntfy rejected the alert (${response.status}) ${detail.slice(0, 200)}`);
  }
}

function header(headers: GmailHeader[], name: string): string {
  const found = headers.find((h) => (h.name ?? "").toLowerCase() === name.toLowerCase());
  return found?.value ?? "";
}

async function fetchNewEmails(token: string, afterEpochSeconds: number): Promise<AlertEmail[]> {
  const q = encodeURIComponent(buildAlertQuery(afterEpochSeconds));
  // shortcut: one page of 50 per run; more than 50 new primary emails in an hour drops the oldest.
  const page = await gmailApi<{ messages?: Array<{ id?: string }> }>(
    token,
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${MAX_EMAILS_PER_RUN}`,
  );
  const emails: AlertEmail[] = [];
  for (const { id } of page.messages ?? []) {
    if (!id) continue;
    const metadata = await getMessageMetadata(token, id);
    const full = await getMessageFull(token, id);
    emails.push({
      id,
      threadId: metadata.threadId || id,
      from: header(metadata.headers, "From"),
      subject: header(metadata.headers, "Subject"),
      date: header(metadata.headers, "Date"),
      body: extractBodyText(full.payload) || metadata.snippet,
    });
  }
  return emails;
}

async function askModel(emails: readonly AlertEmail[]): Promise<EmailVerdict[]> {
  const llm = await createConfiguredLlmService();
  const result = await llm.callJson<{ alerts: EmailVerdict[] }>({
    model: await resolveLlmModel(),
    messages: [{ role: "user", content: buildPrompt(emails) }],
    jsonSchema: VERDICT_SCHEMA,
    maxRetries: 1,
  });
  if (!result.success) throw new Error(`Email triage failed: ${result.error}`);
  return result.data.alerts.filter(
    (alert) => Number.isInteger(alert.index) && alert.index >= 1 && alert.index <= emails.length,
  );
}

async function gmailAccess(accountKey: string): Promise<{ token: string; email: string | null }> {
  const integration = await getPostApplicationIntegration("gmail", accountKey);
  const creds = integration?.credentials ?? null;
  const refreshToken = typeof creds?.refreshToken === "string" ? creds.refreshToken : "";
  if (!refreshToken) throw new Error(`Gmail account '${accountKey}' is not connected.`);
  // shortcut: a refreshed token isn't saved here; the hourly sync saves its own.
  const resolved = await resolveGmailAccessToken({
    refreshToken,
    accessToken: typeof creds?.accessToken === "string" ? creds.accessToken : undefined,
    expiryDate: typeof creds?.expiryDate === "number" ? creds.expiryDate : undefined,
  });
  if (!resolved.accessToken) throw new Error("Gmail alerts could not get an access token.");
  const token = resolved.accessToken;
  // The Gmail link needs the address so it opens the right account; older
  // connections don't store it, so ask Gmail.
  const email =
    typeof creds?.email === "string"
      ? creds.email
      : ((
          await gmailApi<{ emailAddress?: string }>(
            token,
            "https://gmail.googleapis.com/gmail/v1/users/me/profile",
          )
        ).emailAddress ?? null);
  return { token, email };
}

export interface AlertRun {
  emails: number;
  alerts: number;
}

/**
 * Send the new emails that need action to the user's phone. Returns what was
 * checked and sent, or null when alerts are off for this user or the server.
 */
export async function runGmailAlerts(
  accountKey: string,
  now: () => number = Date.now,
): Promise<AlertRun | null> {
  const ntfy = getNtfyConfig();
  if (!ntfy || !(await isAutomationEnabled("gmailAlerts"))) return null;

  const startedAt = Math.floor(now() / 1000);
  const saved = Number(await readPrivateSetting(CHECKED_AT_KEY));
  // The first check looks back a day, so switching alerts on catches today's mail.
  const after =
    Number.isFinite(saved) && saved > 0 ? saved : startedAt - FIRST_LOOKBACK_SECONDS;

  const { token, email } = await gmailAccess(accountKey);
  const emails = await fetchNewEmails(token, after);
  const verdicts = emails.length > 0 ? await askModel(emails) : [];
  const topic = await currentAlertTopic();
  for (const verdict of verdicts) {
    const target = emails[verdict.index - 1];
    if (target) await sendNtfy(ntfy, toNtfyMessage(target, verdict, topic, email));
  }
  // Only after every alert went out, so a failed hour is retried (an alert sent
  // before the failure may then arrive twice).
  await writePrivateSetting(CHECKED_AT_KEY, String(startedAt));
  logger.info("Gmail alerts checked", {
    accountKey,
    emails: emails.length,
    alerts: verdicts.length,
  });
  return { emails: emails.length, alerts: verdicts.length };
}
