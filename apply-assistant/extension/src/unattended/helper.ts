import type { Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { waitForTabSettled } from "../fill/run-tab";
import type { ApplyClient, AttemptStatus } from "../lib/api";
import { errorText, type TraceRecorder } from "../trace/recorder";
import { passWall, type WallApi, type WallResult } from "./wall";

/** What a run without you needs from the server, for one job. */
export interface UnattendedHelp {
  /** False when another run may already have sent this application: then nothing is sent. */
  attempt(runId: string, status: AttemptStatus, reason?: string): Promise<boolean>;
  pass(
    page: Page,
    trace: TraceRecorder,
    options: { since: Date; stopped: () => boolean; codeOnly?: boolean; accountExists?: boolean },
  ): Promise<WallResult>;
  /** The link `host` emailed since then (JOIN's to finish an application), or null after a while. */
  emailedLink(host: string, since: Date, stopped: () => boolean): Promise<string | null>;
  /** The password kept for an account of yours on this site, made on first use. */
  sitePassword(host: string): Promise<string>;
  /** A look run (self-heal): every step is filled and recorded, the final Submit never clicked. */
  readonly looking?: boolean;
  /** A stuck form is left to you in this browser instead of ending the run (hand-over.ts). */
  readonly stays?: boolean;
}

/**
 * For a look run on an application already sent: nothing it does is saved as the job's outcome
 * (that stays "submitted"), and the controller stops before Submit.
 */
export function lookingHelp(help: UnattendedHelp): UnattendedHelp {
  return { ...help, looking: true, attempt: async () => true };
}

const LINK_SETTLE_MS = 3_000;
const LINK_POLL_MS = 5_000;
const LINK_WAIT_MS = 120_000;

/** The emailed link in a tab of its own; the application's tab stays in front. */
async function openLink(url: string): Promise<void> {
  const tab = await chrome.tabs.create({ url, active: false });
  if (tab.id === undefined) return;
  await waitForTabSettled(tab.id);
  await new Promise((r) => setTimeout(r, LINK_SETTLE_MS));
  await chrome.tabs.remove(tab.id).catch(() => {});
}

export function unattendedHelp(client: ApplyClient, jobId: string, stays = false): UnattendedHelp {
  return {
    stays,
    async attempt(runId, status, reason = "") {
      try {
        await client.attempt(jobId, { runId, status, reason: reason.slice(0, 500) });
        return true;
      } catch (error) {
        if ((error as { status?: number }).status === 409) return false;
        throw error;
      }
    },
    async pass(page, trace, options) {
      const note = (message: string) => trace.event("account", message);
      const api: WallApi = {
        account: (host) => client.siteAccount(jobId, host),
        accountReady: (host) => client.siteAccountReady(jobId, host),
        renew: (host) => client.siteAccountRenew(jobId, host),
        // Gmail failing once is like no email yet: asked again until the wait is over.
        verification: (host, since, older) =>
          client.verification(jobId, host, since, older).catch((error: unknown) => {
            note(`Couldn't check your email: ${errorText(error)}`);
            return { code: null, link: null };
          }),
        openLink,
        note,
      };
      try {
        return await passWall(page, api, options);
      } catch (error) {
        return { kind: "held", reason: `Couldn't get past the sign-in: ${errorText(error)}` };
      }
    },
    sitePassword: async (host) => (await client.siteAccount(jobId, host)).password,
    async emailedLink(host, since, stopped) {
      const deadline = Date.now() + LINK_WAIT_MS;
      while (!stopped() && Date.now() < deadline) {
        // Gmail failing once is like no email yet.
        const found = await client
          .verification(jobId, host, since.toISOString())
          .catch(() => ({ link: null }));
        if (found.link) return found.link;
        await new Promise((r) => setTimeout(r, LINK_POLL_MS));
      }
      return null;
    },
  };
}
