import {
  type Browser,
  connect,
  ExtensionTransport,
  type Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { samePosting } from "../lib/tab-match";
import { setSupervised } from "../track/tabs";
import type { FormDriver } from "./trusted";

/** Opening, waiting on and attaching to the tab a run fills. */

const TAB_LOAD_TIMEOUT_MS = 30_000;

const shownUrl = async (tabId: number): Promise<string> =>
  (await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null))?.url ?? "";

/**
 * The tab shows a page, though Chrome still calls it loading (one script or image hangs): what
 * reads it next says whether it's any use. `before`: the page it was moved away from.
 */
async function readable(tabId: number, before: string): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return false;
  if (tab.status === "complete") return true;
  // On its way to another address: what's on screen is the page before.
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) return false;
  const url = await shownUrl(tabId);
  return /^https?:/.test(url) && url !== before;
}

/**
 * What a tab showed when its load was given up on, kept on the error: a server that hadn't
 * answered (no `url`, a `pendingUrl`), a page sending you on to one that hadn't (both), or a
 * download Chrome closed the tab for (`closed`) all end in the same "took too long".
 */
export interface StuckTab {
  readonly closed: boolean;
  readonly status?: string;
  readonly url?: string;
  readonly pendingUrl?: string;
  readonly shown?: string;
  readonly title?: string;
}

async function stuckTab(tabId: number): Promise<StuckTab> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return { closed: true };
  const { status, url, pendingUrl, title } = tab;
  return { closed: false, status, url, pendingUrl, shown: await shownUrl(tabId), title };
}

/** The tab's state kept on a "took too long to load" error; undefined on any other. */
export const stuckTabOf = (error: unknown): StuckTab | undefined =>
  (error as { stuckTab?: StuckTab } | null)?.stuckTab;

/** What a tab shows now (or that it's gone), for a trace. */
export const tabStateOf = (tabId: number): Promise<StuckTab> => stuckTab(tabId);

function waitForTabLoad(tabId: number, before = ""): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      void readable(tabId, before).then(async (ok) =>
        ok
          ? resolve()
          : reject(Object.assign(new Error("The posting took too long to load"), { stuckTab: await stuckTab(tabId) })),
      );
    }, TAB_LOAD_TIMEOUT_MS);
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/** A careers page may send you on (to the job's own page) right after loading. */
const REDIRECT_SETTLE_MS = 1_500;
const MAX_REDIRECTS = 3;

/** Waits for the tab's load and any redirect right after it. */
export async function waitForTabSettled(tabId: number): Promise<void> {
  for (let i = 0; i < MAX_REDIRECTS; i++) {
    await new Promise((resolve) => setTimeout(resolve, REDIRECT_SETTLE_MS));
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.status !== "loading") return;
    await waitForTabLoad(tabId);
    // Still loading after the full wait, but usable: waiting again won't finish it.
    const after = await chrome.tabs.get(tabId).catch(() => null);
    if (after?.status === "loading") return;
  }
}

/**
 * The tab to fill: a new one on the form, or the tab you're on (moved to the form only when
 * it shows something else, so nothing you already typed there is reloaded away).
 */
export async function openForm(
  url: string,
  tabId?: number,
): Promise<chrome.tabs.Tab> {
  if (tabId === undefined) {
    const tab = await chrome.tabs.create({ url, active: true });
    if (tab.id !== undefined) {
      await waitForTabLoad(tab.id);
      await waitForTabSettled(tab.id);
    }
    return tab;
  }
  const current = await chrome.tabs.get(tabId);
  if (current.url && samePosting(current.url, url)) {
    if (current.status !== "complete") await waitForTabLoad(tabId);
    return (await chrome.tabs.update(tabId, { active: true })) ?? current;
  }
  const loading = waitForTabLoad(tabId, await shownUrl(tabId));
  const moved = await chrome.tabs.update(tabId, { url, active: true });
  await loading;
  await waitForTabSettled(tabId);
  return moved ?? current;
}

/**
 * Lets go of the form's tab. Puppeteer detaches Chrome's debugger without handling errors, so
 * on a tab you already closed it logged "No tab with given id"; Chrome detaches by itself then.
 */
export async function release(browser: Browser, tabId: number): Promise<void> {
  await setSupervised(tabId, false);
  const open = await chrome.tabs.get(tabId).then(
    () => true,
    () => false,
  );
  if (open) await browser.disconnect().catch(() => {});
}

/** Puppeteer's error for a frame the page replaced (it navigated) while being read. */
export const DETACHED = /detached frame/i;

export interface Attached {
  readonly browser: Browser;
  readonly page: Page | undefined;
  readonly driver: FormDriver | null;
}

/**
 * Chrome draws no page that's in another tab or behind a window, and a click waits for the page to
 * be drawn, without end: the page is told it's in front. Ends with the connection.
 */
export async function keepDrawn(page: Page): Promise<void> {
  await page.emulateFocusedPage(true).catch(() => undefined);
}

/** Connects to the tab and finds the form; lets go of the tab if that fails. */
export async function attachTab(
  tabId: number,
  attach: (page: Page) => Promise<FormDriver | null>,
  /** Unattended: what's set on the page before it's read. */
  prepare?: (page: Page) => void,
): Promise<Attached> {
  const browser = await connect({
    transport: await ExtensionTransport.connectTab(tabId),
    defaultViewport: null,
  });
  try {
    const [page] = await browser.pages();
    if (page) prepare?.(page);
    if (page) await keepDrawn(page);
    return { browser, page, driver: page ? await attach(page) : null };
  } catch (error) {
    await release(browser, tabId);
    throw error;
  }
}

/** Only the job's own site and Greenhouse; anything else pauses the run. */
export function allowedHost(host: string, startHost: string): boolean {
  return (
    host === startHost ||
    host === "greenhouse.io" ||
    host.endsWith(".greenhouse.io")
  );
}
