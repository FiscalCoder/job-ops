/**
 * Fork: job boards auto-apply never opens a job on (LinkedIn, Indeed, Naukri and the like).
 * Kept in step with NOT_OURS in apply-assistant/server/src/links.ts.
 */
const BOARDS =
  /(^|\.)((linkedin|indeed|naukri|glassdoor|monster|foundit|shine|instahyre)\.(com|co\.in|in)|himalayas\.app|startup\.jobs|jobgether\.com|hirist\.(com|tech)|cutshort\.io|jobmesh\.in|naukrigulf\.com|unstop\.com|whatjobs\.com|cake\.me)$/i;

const hostOf = (url: string | null | undefined): string | null =>
  url && URL.canParse(url) ? new URL(url).hostname : null;

/** A freehire link whose posting freehire found on a job board or a social site (extractors/freehire). */
const leadsToBoard = (host: string, listingType: string | null | undefined): boolean =>
  /(^|\.)freehire\.me$/i.test(host) && /^(aggregator|social):/.test(listingType ?? "");

/** Every link the job has is a job board's: there's nothing to apply on without a person. */
export function onlyOnBoards(job: {
  jobUrl?: string | null;
  applicationLink?: string | null;
  listingType?: string | null;
}): boolean {
  const hosts = [job.applicationLink, job.jobUrl]
    .map(hostOf)
    .filter((host): host is string => host !== null);
  return hosts.length > 0 && hosts.every((host) => BOARDS.test(host) || leadsToBoard(host, job.listingType));
}
