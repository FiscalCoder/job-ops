/** The links of a queued job. No imports here: the server's scheduler (auto-apply/pick.ts) uses this too. */
export interface Linked {
  readonly jobUrl?: string;
  readonly applicationLink?: string | null;
  /** Where freehire found the job ("aggregator:linkedin", "ats:workday"); its links don't say. */
  readonly listingType?: string | null;
  readonly target: { readonly ats?: string; readonly status?: string; readonly postingUrl?: string | null };
}

/**
 * Hosts autopilot never opens a job on: their apply flows aren't automated. The second half are
 * boards a click-through link (freehire) lands on: a bot check or their own sign-up stands before
 * the employer's link, every time (15 Dec log).
 */
const NOT_OURS =
  /(^|\.)((linkedin|indeed|naukri|glassdoor|monster|foundit|shine|instahyre)\.(com|co\.in|in)|himalayas\.app|startup\.jobs|jobgether\.com|hirist\.(com|tech)|cutshort\.io|jobmesh\.in|naukrigulf\.com|unstop\.com|whatjobs\.com|cake\.me)$/i;

function allowed(url: string | null | undefined): url is string {
  return Boolean(url && URL.canParse(url) && new URL(url).protocol === "https:" && !notOurs(url));
}

/** A posting's link that ended on a bare home page: the posting is gone; a form there is a newsletter's. */
export function endedOnHomePage(link: string, landed: string): boolean {
  if (!URL.canParse(link) || !URL.canParse(landed)) return false;
  const to = new URL(landed);
  return new URL(link).pathname.length > 1 && to.pathname === "/" && !to.search && !to.hash;
}

/** LinkedIn, Indeed and the like: also where a redirect or a button led. */
export function notOurs(url: string): boolean {
  return URL.canParse(url) && NOT_OURS.test(new URL(url).hostname);
}

/** A freehire link whose posting is on a job board. In step with leadsToBoard in Job Ops' board-only.ts. */
const leadsToBoard = (url: string, listingType: string | null | undefined): boolean =>
  /(^|\.)freehire\.me$/i.test(new URL(url).hostname) && /^(aggregator|social):/.test(listingType ?? "");

/** Where the job is opened: its application link, else the job's page; never LinkedIn or Indeed. */
export function startLink(item: Linked): string | null {
  for (const url of [item.applicationLink, item.jobUrl])
    if (allowed(url) && !leadsToBoard(url, item.listingType)) return url;
  return null;
}

/** Where autopilot opens the job: its known system's posting, else its link; null if neither. */
export function openLink(item: Linked): string | null {
  return item.target.postingUrl && item.target.ats
    ? item.target.postingUrl
    : startLink(item);
}
