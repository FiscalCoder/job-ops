/** The links of a queued job. No imports here: the server's scheduler (auto-apply/pick.ts) uses this too. */
export interface Linked {
  readonly jobUrl?: string;
  readonly applicationLink?: string | null;
  readonly target: { readonly ats?: string; readonly postingUrl?: string | null };
}

/** Hosts autopilot never opens a job on: their apply flows aren't automated. */
const NOT_OURS =
  /(^|\.)(linkedin|indeed|naukri|glassdoor|monster|foundit|shine|instahyre)\.(com|co\.in|in)$/i;

function allowed(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !NOT_OURS.test(u.hostname);
  } catch {
    return false;
  }
}

/** Where the job is opened: its application link, else the job's page; never LinkedIn or Indeed. */
export function startLink(item: Linked): string | null {
  if (allowed(item.applicationLink)) return item.applicationLink;
  if (allowed(item.jobUrl)) return item.jobUrl;
  return null;
}

/** Where autopilot opens the job: its known system's posting, else its link; null if neither. */
export function openLink(item: Linked): string | null {
  return item.target.postingUrl && item.target.ats
    ? item.target.postingUrl
    : startLink(item);
}
