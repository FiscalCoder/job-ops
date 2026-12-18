/**
 * Fork-only: the code or confirmation link an application site just emailed the
 * user (the apply-assistant's sign-ups). Reads Gmail with the user's own
 * read-only login; nothing found here is stored or logged.
 */

import { createHash } from "node:crypto";
import {
  extractBodyText,
  type GmailFullMessage,
  type GmailHeader,
  getMessageFull,
  getMessageMetadata,
  gmailApi,
} from "./gmail-api";

const MAX_EMAILS = 10;
const OLDER_EMAILS = 25;
/** Gmail's `after:` and a site's clock can disagree by a few seconds. */
const CLOCK_SLACK_SECONDS = 30;

export interface VerificationEmail {
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  readonly links: readonly string[];
}

export interface VerificationSite {
  /** The page asking for the code ("itron.wd5.myworkdayjobs.com"). */
  readonly host: string;
  readonly employer: string;
}

export interface Verification {
  readonly code: string | null;
  readonly link: string | null;
}

/** Words too common in a host or company name to tie an email to a site. */
const GENERIC = new Set(
  "www jobs job careers career apply boards board hire hiring recruiting recruit com org net app the and inc ltd llc pvt private limited india group technologies technology solutions software services global company corporation systems labs myworkdayjobs myworkdaysite oraclecloud icims greenhouse ashbyhq lever workable smartrecruiters".split(
    " ",
  ),
);
/** Where each shared application system sends its codes from. */
const SYSTEM_SENDERS: readonly (readonly [RegExp, RegExp])[] = [
  [/greenhouse\.io$/, /greenhouse(-mail)?\.io/],
  [/ashbyhq\.com$/, /ashbyhq\.com/],
  [/lever\.co$/, /lever\.co/],
  [/workable\.com$/, /workable(mail)?\.com/],
  [/smartrecruiters\.com$/, /smartrecruiters\.com/],
  [/myworkday(jobs|site)\.com$/, /(myworkday|workday|workdaymail)\.com/],
  [/oraclecloud\.com$/, /(oraclecloud|oracle)\.com/],
  [/icims\.com$/, /icims\.(com|eu)/],
];

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !GENERIC.has(word));

/** Sent by the site's system or by the employer: a code from anyone else is never used. */
export function isFromSite(
  email: Pick<VerificationEmail, "from" | "subject" | "text">,
  site: VerificationSite,
): boolean {
  const from = email.from.toLowerCase();
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const domain = address.split("@")[1]?.trim() ?? "";
  const named = [...words(site.employer), ...words(site.host)];
  const senderWords = new Set(words(from));
  if (named.some((word) => senderWords.has(word))) return true;
  const system = SYSTEM_SENDERS.find(([host]) => host.test(site.host));
  if (!system?.[1].test(domain)) return false;
  // A shared system writes for many employers: the email has to name this one.
  const said = new Set(words(`${email.subject} ${email.text}`));
  return named.length === 0 || named.some((word) => said.has(word));
}

const ASKS_FOR_CODE =
  /(verification|security|confirmation|one[- ]?time|access|login|sign[- ]?in|authentication|pass)\s*-?(code|passcode|password|pin)|\botp\b|\bcode\b/i;
// A lookahead, so "Security code\nCode: 123456" is read from its second "code" too.
const CODE_AFTER =
  /(?:code|passcode|password|pin|otp)\b(?=[^\n]{0,80}?(?:\bis\b|:|\n)\s*["']?([A-Z0-9]{4,10})\b)/gi;
const LONE_CODE = /^\s*([A-Z0-9]{4,10}|\d(?:\s\d){3,7})\s*$/gim;

/** A digit, or capitals past the first letter ("QjXkTrWz", Greenhouse's): "Required" isn't one. */
const looksLikeCode = (raw: string): boolean =>
  /\d/.test(raw) || /^(?=.+[A-Z])[A-Za-z]{6,10}$/.test(raw);

export function codeIn(email: VerificationEmail): string | null {
  const text = `${email.subject}\n${email.text}`;
  if (!ASKS_FOR_CODE.test(text)) return null;
  for (const pattern of [CODE_AFTER, LONE_CODE])
    for (const match of text.matchAll(pattern)) {
      const code = (match[1] ?? "").replace(/\s/g, "");
      if (looksLikeCode(code)) return code;
    }
  return null;
}

/** "careers.acme.com" → "acme.com"; "careers.acme.co.in" → "acme.co.in". */
const registrable = (host: string): string => {
  const parts = host.toLowerCase().split(".");
  const shared = /\.(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/.test(`.${host}`);
  return parts.slice(shared ? -3 : -2).join(".");
};
const WORKDAY = /^myworkday(jobs|site)?\.com$/;

/** "Your application ... will not be submitted until you finalize it" (JOIN's sign-in link to its last steps). */
const FINISH_APPLICATION = /complete your application|finali[sz]e (it|your application)/i;
const FINISH_LINK = /complete-application|\/auth\//i;

/** The "confirm your account" or "set a new password" link, only when it leads back to the site itself. */
export function confirmLinkIn(
  email: VerificationEmail,
  site: VerificationSite,
): string | null {
  const said = `${email.subject} ${email.text}`;
  const finishing = FINISH_APPLICATION.test(said);
  if (!finishing && !/verif|confirm|activat|reset|password/i.test(said))
    return null;
  const home = registrable(site.host);
  for (const link of email.links) {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    const domain = registrable(url.hostname);
    const same =
      domain === home || (WORKDAY.test(domain) && WORKDAY.test(home));
    const path = `${url.pathname}${url.search}`;
    if (
      url.protocol === "https:" &&
      same &&
      (/verif|confirm|activat|reset|password|passwd/i.test(path) ||
        (finishing && FINISH_LINK.test(url.pathname)))
    )
      return link;
  }
  return null;
}

/** What the apply-assistant keeps of a link it opened: never the link itself. */
export const linkMark = (link: string): string =>
  createHash("sha256").update(link).digest("hex").slice(0, 32);

export interface LookBack {
  /** An older email's confirmation link, not one opened before (`opened`); never a code. */
  readonly older?: boolean;
  readonly opened?: readonly string[];
}

/** The newest matching email's code or link (`emails` newest first, as Gmail lists them). */
export function pickVerification(
  emails: readonly VerificationEmail[],
  site: VerificationSite,
  lookBack: LookBack = {},
): Verification | null {
  for (const email of emails) {
    if (!isFromSite(email, site)) continue;
    // An older code is never the one: a site takes only its newest.
    const code = lookBack.older ? null : codeIn(email);
    const link = confirmLinkIn(email, site);
    if (link && lookBack.opened?.includes(linkMark(link))) continue;
    if (code || link) return { code, link };
  }
  return null;
}

type Payload = NonNullable<GmailFullMessage["payload"]>;

/** Every link in the email, also one only written out as text (Workday's activation link). */
export function linksIn(payload: GmailFullMessage["payload"]): string[] {
  if (!payload) return [];
  const own =
    /^text\//i.test(payload.mimeType ?? "") && payload.body?.data
      ? [
          ...Buffer.from(payload.body.data, "base64url")
            .toString("utf8")
            .matchAll(/https:\/\/[^\s"'<>]+/gi),
        ].map(([url]) => url.replace(/&amp;/g, "&").replace(/[).,;\]]+$/, ""))
      : [];
  return [
    ...new Set([
      ...own,
      ...(payload.parts ?? []).flatMap((part) => linksIn(part as Payload)),
    ]),
  ];
}

const header = (headers: readonly GmailHeader[], name: string): string =>
  headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ??
  "";

/** Looks in the mail that arrived since `since` (spam too: new senders often land there). */
export async function findVerification(
  token: string,
  site: VerificationSite,
  since: Date,
  lookBack: LookBack = {},
): Promise<Verification | null> {
  const after = Math.floor(since.getTime() / 1000) - CLOCK_SLACK_SECONDS;
  // Over days only confirmation emails, or a week of other mail would crowd them out.
  const q = encodeURIComponent(
    `in:anywhere -from:me after:${after}${lookBack.older ? " (verify OR verification OR confirm OR confirmation OR activate OR activation)" : ""}`,
  );
  const page = await gmailApi<{ messages?: Array<{ id?: string }> }>(
    token,
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${lookBack.older ? OLDER_EMAILS : MAX_EMAILS}&includeSpamTrash=true`,
  );
  const ids = (page.messages ?? []).flatMap(({ id }) => (id ? [id] : []));
  const emails = await Promise.all(
    ids.map(async (id): Promise<VerificationEmail> => {
      const [metadata, full] = await Promise.all([
        getMessageMetadata(token, id),
        getMessageFull(token, id),
      ]);
      return {
        from: header(metadata.headers, "From"),
        subject: header(metadata.headers, "Subject"),
        text: extractBodyText(full.payload) || metadata.snippet,
        links: linksIn(full.payload),
      };
    }),
  );
  return pickVerification(emails, site, lookBack);
}
