import {
  type Browser,
  connect,
  ExtensionTransport,
  type Frame,
  type Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { waitForTabSettled } from "../fill/controller";
import { keepDrawn } from "../fill/run-tab";
import { answerDialogs } from "../unattended/dialogs";
import { readSignupHints, type SignupHint } from "../unattended/page-parts";
import { labelKey, recipeHost } from "../fill/site-help";
import { endedOnHomePage, notOurs } from "../../../server/src/links";
import type { ApplyClient, NavJob } from "../lib/api";
import { captureDom, MAX_DOM_CHARS } from "../trace/dom";
import { type Capture, errorText, type TraceRecorder } from "../trace/recorder";
import { isWorkdayApply } from "../track/job-match";
import type { WallResult } from "../unattended/wall";
import {
  CLOSED,
  CLOSED_ELSEWHERE,
  findQuotesOnPage,
  MISSING,
  NEVER,
  type NavPage,
  NOT_ACCEPTING,
  PAGE_GONE,
  pastDeadline,
  readNavPage,
  SECURITY_CHECK,
  SOUGHT_GONE,
} from "./nav-page";
import { type PageMakeup, readPageMakeup } from "./nav-makeup";
import { clickFacts, clickFactsLine } from "./nav-click-facts";

/**
 * Autopilot (AUTOPILOT_PLAN.md §C): from a job's link to its application form, in your visible
 * tab. Each page is read by plain code first (closed? form here? sign-in? one clear Apply
 * button?); only when that can't tell does Claude get the page's screenshot, its clickable
 * elements and every step so far. Never clicks LinkedIn, Indeed or anything that sends. A
 * click that opens a new tab is followed there. At most MAX_HOPS clicks.
 */

export type NavOutcome =
  | { readonly kind: "form"; readonly tabId: number; readonly url: string }
  | {
      readonly kind: "closed" | "login" | "stuck";
      readonly tabId: number;
      readonly url: string;
      readonly reason: string;
      /** The browser's own error page, which says nothing about the posting. */
      readonly unreachable?: boolean;
      /** The site's server error page ("504 Gateway Timeout") stayed after every load again: its words. */
      readonly serverError?: string;
      /**
       * A known system's posting whose link redirected to a page with nothing on it (no form, Apply
       * or sign-in), looked at like any job's page: its run isn't started on what was found.
       */
      readonly elsewhere?: boolean;
    };

/** How a closed posting's reason starts when the page itself said so. */
export const PAGE_SAYS = "The page says";
const MAX_HOPS = 8;
const CLICK_SETTLE_MS = 2_500;
/** A page still drawing itself (Workday's) or checking your browser is read again this often. */
const DRAW_TRIES = 8;
const DRAW_WAIT_MS = 2_500;
/**
 * Claude stuck on a page with nothing to click yet (a single-page app's spinner, read moments
 * after its route changed, which never sets the tab loading): watched this many times more, once per page.
 */
const LOADING_TRIES = 4;
const LOADING_PAGES = 3;
/** Where Workday sends you once the account is made, and from where back to the form. */
const WORKDAY_LOGIN = /^https:\/\/[^/]+\.myworkday(jobs|site)\.com[^?#]*\/login\b/i;
/** Below this, a screenshot is too small to read; above, it costs more than it tells. */
const SHOT_QUALITY = 55;
const BROKEN = /^chrome-error:|^edge-error:|^about:neterror/i;
/** The browser's own error codes on its error page ("DNS_PROBE_FINISHED_NXDOMAIN"). */
const BROKEN_CODE = /\b(DNS_PROBE_[A-Z_]+|ERR_[A-Z_]{4,})\b/;
const BROKEN_TITLE = /can'?t be reached|isn'?t working|took too long to respond|err_name_not_resolved|404 not found|page not found/i;

/** Errors on your side (offline, a proxy or tunnel down): never the posting's fault. */
const OFFLINE =
  /ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|PROXY_\w+|TUNNEL_\w+|SOCKS_\w+|ADDRESS_UNREACHABLE|NETWORK_ACCESS_DENIED)/;

/**
 * The site's server, or the CDN in front of it, answered with its own error page ("504 Gateway
 * Timeout", "The request could not be satisfied"): a moment's failure that says nothing about the
 * posting. Only in the title or at the top of a page with no form, Apply or closed wording.
 */
export const SERVER_ERROR =
  /\b50[234]\b[\s:–-]*(?:bad gateway|service (?:temporarily )?unavailable|gateway time-?out)|\b(?:bad gateway|gateway time-?out)\b|the request could not be satisfied/i;
/** Such a page is loaded again this many times, waiting this long more each time (a CDN keeps its error ~10s). */
const SERVER_ERROR_TRIES = 3;
const SERVER_ERROR_WAIT_MS = 15_000;
/** How the hold starts when it stayed. Its "couldn't be reached" makes release-holds --temporary put the job back a day later. */
export const SERVER_ERROR_HELD = "The site kept answering with its error page, so it couldn't be reached";

/** The page's words that make it the server's error page, or null. */
export function serverErrorOf(info: Pick<NavPage, "title" | "text" | "form" | "closed" | "apply">): string | null {
  if (info.form || info.closed || info.apply.length) return null;
  // The page's top first: it usually gives the status ("504 Gateway Timeout"), the title only words.
  return (info.text.slice(0, 300).match(SERVER_ERROR) ?? info.title.match(SERVER_ERROR))?.[0] ?? null;
}

/**
 * What a server error page that stayed tells about why: its status and how long the server took
 * to answer (a CDN that couldn't reach the site waits ~10s; a kept error comes at once), and the
 * cookies the browser sends to that address, counted only (never their names or values), with
 * those set for the whole domain, which every site on it gets. Each is null when it can't be read.
 */
export interface ServerErrorFacts {
  readonly status: number | null;
  readonly waitMs: number | null;
  readonly loadMs: number | null;
  readonly cookies: { readonly count: number; readonly bytes: number; readonly largest: number; readonly shared: number } | null;
}

export async function serverErrorFacts(page: Pick<Page, "evaluate" | "cookies">, url: string): Promise<ServerErrorFacts> {
  const timing = await atMost(
    Promise.resolve().then(() =>
      page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
        if (!nav) return null;
        return {
          status: nav.responseStatus || null,
          waitMs: Math.round(nav.responseStart - nav.requestStart),
          loadMs: Math.round(nav.responseEnd - nav.startTime),
        };
      }),
    ),
    HELD_READ_MS,
  );
  // The page's own cookie read (the tab's debugger), not the browser's: nothing is sent anywhere.
  const jar = await atMost(Promise.resolve().then(() => page.cookies(url)), HELD_READ_MS);
  const sizes = (jar ?? []).map((c) => c.name.length + c.value.length);
  return {
    status: timing?.status ?? null,
    waitMs: timing?.waitMs ?? null,
    loadMs: timing?.loadMs ?? null,
    cookies: jar
      ? {
          count: jar.length,
          bytes: sizes.reduce((a, b) => a + b, 0),
          largest: Math.max(0, ...sizes),
          shared: jar.filter((c) => c.domain.startsWith(".")).length,
        }
      : null,
  };
}

/**
 * The careers site itself says it's down for now, often still showing the posting and its Apply
 * (a notice after Apply: "the career site is currently unavailable"; an "Unplanned Outage" page;
 * maintenance). It says nothing about the posting.
 */
export const SITE_DOWN =
  /\b(?:career ?site|site|website|service|system|portal|server|workday)s? (?:is |are )?(?:currently |temporarily )+(?:unavailable|down|offline)\b|\b(?:unplanned|planned|scheduled) (?:outage|maintenance)\b|\b(?:under|down for) maintenance\b|\bexperiencing (?:an? )?(?:service interruption|technical (?:difficulties|issues))\b|\bproblem with the service\b/i;
/** How such a hold starts. Its "couldn't be reached" makes release-holds --temporary put the job back a day later. */
export const SITE_DOWN_HELD = "The site says it's down for now, so it couldn't be reached";

/** How long a frame or the tab's picture is waited for when keeping the page a sign-in held on. */
const HELD_READ_MS = 5_000;
const HELD_SNAPSHOT_MS = 20_000;

/** Waits at most `ms`; null when it didn't answer or failed. */
const atMost = <T>(work: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work.catch(() => null), new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))]).finally(() =>
    clearTimeout(timer),
  );
};

/**
 * The page a sign-in held on, for the trace (nothing else shows what it offered, such as a way to
 * make an account): the frame with the password box, since a sign-in often sits in another site's
 * frame, else the page itself; and the tab's picture.
 */
export function heldSignInCapture(page: Pick<Page, "mainFrame" | "url" | "screenshot">): () => Promise<Capture> {
  return async () => {
    const main = page.mainFrame();
    let kept: { html: string; url: string } | null = null;
    for (const frame of [main, ...main.childFrames()].slice(0, 6)) {
      const dom = await atMost(frame.evaluate(captureDom, MAX_DOM_CHARS), HELD_READ_MS);
      if (!dom?.html) continue;
      const signIn = /<input[^>]*type="password"/i.test(dom.html);
      if (!kept || signIn) kept = { html: dom.html, url: dom.url };
      if (signIn) break;
    }
    const screenshot = await atMost(page.screenshot({ type: "jpeg", quality: SHOT_QUALITY, encoding: "base64" }), HELD_READ_MS);
    return {
      html: kept?.html ?? null,
      url: kept?.url ?? page.url(),
      screenshot: typeof screenshot === "string" ? screenshot : null,
    };
  };
}

/** The hold that found a sign-in but nothing it reads as a way to make an account (wall.ts). */
const NO_SIGNUP = /shows no way to make an account$/;

/** The hold of a sign-up that typed your email and password but found no button of its own (wall.ts). */
const NO_ONWARD = /^No button to go on with\b/;
/** The most boxes an account alone asks for: email and password, each typed twice. */
const ACCOUNT_BOXES = 4;

/**
 * The account is made on the application form itself: its email and two password boxes sit among
 * the questions, with one Apply button for all. The sign-up typed the email and password, found no
 * button worded like making an account, and held. Tried only after that hold, on a page read as a
 * sign-in that has an Apply button and more boxes than an account needs: the form's run fills the
 * rest (it never touches a password box) and clicks Apply once, like any form.
 */
export function accountInForm(info: NavPage, reason: string): boolean {
  return NO_ONWARD.test(reason) && info.login && !info.closed && info.apply.length > 0 && (info.fields ?? 0) > ACCOUNT_BOXES;
}

/**
 * For that hold, one event with what each frame shows worded like a way to make an account, and
 * why it wasn't taken: the page's snapshot doesn't always reach the recordings, events do.
 */
export async function traceSignupHints(page: Pick<Page, "mainFrame">, trace: Pick<TraceRecorder, "event">): Promise<void> {
  const main = page.mainFrame();
  const frames: { url: string; passwords: number; hints: readonly SignupHint[] }[] = [];
  for (const frame of [main, ...main.childFrames()].slice(0, 6)) {
    const read = await atMost(frame.evaluate(readSignupHints), HELD_READ_MS);
    if (read) frames.push({ url: frame.url().slice(0, 200), ...read });
  }
  const said = frames.flatMap((f) =>
    f.hints.map(
      (h) => `"${h.words}" (${h.tag}${h.link ? " link" : ""}${h.role ? ` role=${h.role}` : ""}${h.switches ? " switches" : ""}${h.shown ? "" : " hidden"}${h.read ? " read" : ""})`,
    ),
  );
  trace.event(
    "navigate",
    `Ways to make an account on the sign-in it held on: ${said.length ? said.slice(0, 8).join(", ") : "nothing worded as one"}`.slice(0, 600),
    { data: { frames } },
  );
}

/** What the tab was like when it was held as a security check. Self-contained: runs inside the page. */
export async function securityCheckState(): Promise<{
  visibility: string;
  focused: boolean;
  readyState: string;
  /** ms since the page's load event ended (null: it never did). */
  sinceLoadMs: number | null;
  /** A frame was drawn within a second (false: the page isn't being drawn). */
  drawn: boolean;
  /** Where its frames come from (a check for robots runs in its own site's frame). */
  frames: string[];
}> {
  const drawn = await new Promise<boolean>((done) => {
    const timer = setTimeout(() => done(false), 1_000);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done(true);
    });
  });
  const load = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const hostOfFrame = (src: string) => {
    try {
      return new URL(src, location.href).host;
    } catch {
      return "";
    }
  };
  return {
    visibility: document.visibilityState,
    focused: document.hasFocus(),
    readyState: document.readyState,
    sinceLoadMs: load && load.loadEventEnd > 0 ? Math.round(performance.now() - load.loadEventEnd) : null,
    drawn,
    frames: [...document.querySelectorAll("iframe")].map((f) => hostOfFrame(f.src)).filter(Boolean).slice(0, 6),
  };
}

/**
 * Held as a security check: one event with what tells a check for robots from a page that never
 * finished drawing (the words that matched, whether the page changed while it was read again, the
 * tab's visibility, focus and loading, whether it's drawn, its frames' sites), and the page's
 * snapshot, since nothing else shows what it was. Only recorded; the hold is unchanged.
 */
export async function traceSecurityCheck(
  page: Pick<Page, "mainFrame" | "url" | "screenshot">,
  info: NavPage,
  reads: readonly string[],
  trace: Pick<TraceRecorder, "event" | "snapshot">,
): Promise<void> {
  const where = SECURITY_CHECK.test(info.title) ? "title" : "text";
  const matched = (SECURITY_CHECK.exec(where === "title" ? info.title : info.text)?.[0] ?? "").replace(/^\W+/, "");
  const changes = Math.max(0, new Set(reads).size - 1);
  const state = await atMost(page.mainFrame().evaluate(securityCheckState), HELD_READ_MS);
  const tab = state
    ? `${state.visibility}${state.focused ? ", focused" : ""}, ${state.drawn ? "drawn" : "not drawn within 1s"}, ${state.readyState}, ${state.sinceLoadMs === null ? "its load never ended" : `loaded ${(state.sinceLoadMs / 1000).toFixed(1)}s before`}, ${state.frames.length ? `frames from ${state.frames.join(", ")}` : "no frames"}`
    : "the tab's state couldn't be read";
  trace.event(
    "navigate",
    `Held as a security check: "${matched}" in its ${where}; read ${reads.length} times, it ${changes ? `changed ${changes} times` : "stayed the same"}; ${tab}`.slice(0, 600),
    { data: { url: info.url, matched, where, reads: reads.length, changes, textLength: info.text.length, state } },
  );
  await atMost(trace.snapshot(`security check held: ${matched}`.slice(0, 200), heldSignInCapture(page)), HELD_SNAPSHOT_MS);
}

/** Frames looked into for that (readFrames reads the first 6 only: one past them is a cause too). */
const MAKEUP_FRAMES = 12;

/**
 * Nothing read as clickable on a page where Claude still saw something to click (an "Apply Now"
 * named by its words, no ref): one event with what each frame is made of, so the next such hold
 * shows why (shadow roots, a canvas, a div with a handler, frames past those read). Nothing else
 * changes.
 */
export async function traceNothingClickable(
  page: Pick<Page, "mainFrame">,
  url: string,
  answer: { readonly action: string; readonly ref: string; readonly why: string },
  trace: Pick<TraceRecorder, "event">,
): Promise<void> {
  const words = /^(\d+:)?e\d+$/.test(answer.ref) ? "" : answer.ref;
  const main = page.mainFrame();
  const all = [main, ...main.childFrames()];
  const frames: ({ url: string } & PageMakeup)[] = [];
  for (const frame of all.slice(0, MAKEUP_FRAMES)) {
    const read = await atMost(frame.evaluate(readPageMakeup, words), HELD_READ_MS);
    if (read) frames.push({ url: frame.url().slice(0, 200), ...read });
  }
  const said = frames.map(
    (f, i) =>
      `frame ${i}: ${f.shownClickables}/${f.clickables} clickables shown, ${f.openShadowRoots} open shadow roots with ${f.shadowClickables}, ${f.hostsWithoutRoot} custom elements without one, ${f.canvases} canvases, ${f.iframes} frames, text ${f.textLength}${f.worded.length ? `, "${words}": ${f.worded.map((w) => `${w.tag}${w.shadow ? " in shadow" : ""}${w.clickable ? " clickable" : ""}${w.pointer ? " pointer" : ""}${w.handler ? " onclick" : ""}${w.shown ? "" : " hidden"}`).join(", ")}` : ""}`,
  );
  trace.event(
    "navigate",
    `Nothing read as clickable on ${url.slice(0, 120)}, Claude said ${answer.action}${words ? ` "${words}"` : ""}: ${all.length} frame(s); ${said.join("; ")}`.slice(0, 600),
    { data: { url, action: answer.action, words, why: answer.why, frameCount: all.length, frames } },
  );
}

/**
 * Claude called a page closed in words the page doesn't show (a careers list the job's link
 * redirected to): what the page offered, so the next such hold tells a removed posting from a list
 * that showed this job's title, or one still drawing (few clickables, little text). Nothing changes the hold.
 */
export function closedPageFacts(
  info: Pick<NavPage, "url" | "outline" | "text">,
  forJob: NavJob | undefined,
  redirected: boolean,
) {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = forJob?.title ? plain(forJob.title) : "";
  const lines = info.outline.split("\n").filter(Boolean);
  const matching = title ? lines.filter((l) => plain(l.split(" | ")[2] ?? "").includes(title)) : [];
  return {
    url: info.url,
    redirected,
    title: forJob?.title ?? null,
    clickables: lines.length,
    textLength: info.text.length,
    titleInText: title ? plain(info.text).includes(title) : null,
    matching: matching.slice(0, 3).map((l) => l.slice(0, 200)),
  };
}

interface Deps {
  readonly client: ApplyClient;
  readonly jobId: string;
  readonly trace: TraceRecorder;
  /** You stopped autopilot or skipped this job. */
  readonly stopped: () => boolean;
  /** Only check the page (closed? broken?), never click: a known system's posting. */
  readonly checkOnly?: boolean;
  /** With checkOnly: the run fills the page as it is (Greenhouse), so a form not on show is opened by its Apply first. */
  readonly openApply?: boolean;
  /** The job's link as opened: a page elsewhere means it redirected (a removed posting). */
  readonly link?: string;
  /** A look run's emailed link: any page with a field to fill (not a sign-in) is the form. */
  readonly anyForm?: boolean;
  /** Unattended: gets past a sign-up, sign-in or emailed code for you. */
  readonly passWall?: (page: Page, since: Date) => Promise<WallResult>;
  /** The job looked for: told to Claude, so a careers page listing several roles has one to pick. */
  readonly forJob?: NavJob;
}

/** The address without its query or fragment, to compare pages. */
const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`.replace(/\/$/, "");
  } catch {
    return url;
  }
};

async function attach(tabId: number, deps: Pick<Deps, "passWall" | "trace">): Promise<{ browser: Browser; page: Page | null }> {
  const browser = await connect({
    transport: await ExtensionTransport.connectTab(tabId),
    defaultViewport: null,
  });
  const [page] = await browser.pages();
  if (page && deps.passWall) answerDialogs(page, (what) => deps.trace.event("navigate", what));
  if (page) await keepDrawn(page);
  return { browser, page: page ?? null };
}

/** A tab this tab opened since `before` (the Apply button opened the form in a new tab). */
async function openedBy(tabId: number, before: ReadonlySet<number>): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({});
  return tabs.find((t) => t.id !== undefined && !before.has(t.id) && t.openerTabId === tabId) ?? null;
}

const allTabIds = async () =>
  new Set((await chrome.tabs.query({})).flatMap((t) => (t.id === undefined ? [] : [t.id])));

/**
 * The page and every frame in it, read as one: careers pages often put the application
 * (iCIMS, Greenhouse) in a frame. Refs are "<frame>:<mark>" ("0:e3" in the page itself).
 */
/** Reads of a page still being drawn (Oracle's) before giving up, and the wait between them. */
const READ_TRIES = 3;
const READ_RETRY_MS = 1_500;

async function readAll(page: Page): Promise<{ info: NavPage; frames: readonly Frame[] }> {
  for (let tries = 1; ; tries++) {
    const read = await readFrames(page);
    if (read) return read;
    if (tries >= READ_TRIES) throw new Error("Couldn't read the page");
    await new Promise((r) => setTimeout(r, READ_RETRY_MS));
  }
}

export async function readFrames(
  page: Pick<Page, "mainFrame">,
): Promise<{ info: NavPage; frames: readonly Frame[] } | null> {
  const frames = [page.mainFrame(), ...page.mainFrame().childFrames()].slice(0, 6);
  const read = await Promise.all(
    frames.map((f) => f.evaluate(readNavPage).catch(() => null) as Promise<NavPage | null>),
  );
  const main = read[0];
  if (!main) return null;
  const prefix = (i: number, line: string) => `${i}:${line}`;
  const parts = read.flatMap((r, i) => (r ? [{ r, i }] : []));
  const apply = parts.flatMap(({ r, i }) => r.apply.map((a) => ({ ...a, ref: prefix(i, a.ref) })));
  return {
    frames,
    info: {
      ...main,
      form: parts.some(({ r }) => r.form),
      widgetsOnly: parts.some(({ r }) => r.form) && parts.every(({ r }) => !r.form || r.widgetsOnly === true),
      fields: parts.reduce((n, { r }) => n + (r.fields ?? 0), 0),
      login: parts.some(({ r }) => r.login),
      // The company's page says nothing and nothing anywhere looks like Apply: the posting's
      // own frame (a hosted careers widget embedded in the company's page) may say it's gone.
      // Still nothing: an application deadline the page states as already past ("Apply By …").
      closed:
        main.closed ??
        (apply.length
          ? null
          : (parts.find(({ r }) => r.closed)?.r.closed ?? pastDeadline(parts.map(({ r }) => r.text).join(" · ")))),
      apply,
      outline: parts
        .flatMap(({ r, i }) =>
          r.outline
            .split("\n")
            .filter(Boolean)
            .map((l) => prefix(i, l)),
        )
        .join("\n")
        .slice(0, 12_000),
      text: parts
        .map(({ r }) => r.text)
        .join("\n")
        .slice(0, 3_000),
      fingerprint: parts.map(({ r }) => r.fingerprint).join("#"),
      embeds: parts.flatMap(({ r }) => r.embeds ?? []),
    },
  };
}

/** How long until the page read differently from `fingerprint` (ms); null when it didn't within LOADING_TRIES. */
async function changedAfter(page: Pick<Page, "mainFrame">, fingerprint: string, stopped: () => boolean): Promise<number | null> {
  for (let i = 1; i <= LOADING_TRIES && !stopped(); i++) {
    await new Promise((r) => setTimeout(r, DRAW_WAIT_MS));
    const now = await readFrames(page).catch(() => null);
    if (now && now.info.fingerprint !== fingerprint) return i * DRAW_WAIT_MS;
    // The same fingerprint, yet what was missing appeared: a long posting drawn under a spinner
    // keeps its cut text's length and first words when its Apply button (or a form, a sign-in, a
    // closed notice) shows up further down.
    if (now && (now.info.apply.length > 0 || now.info.form || now.info.login || now.info.closed)) return i * DRAW_WAIT_MS;
  }
  return null;
}

/** "1:e4" → the frame and its mark; a bare "e4" is in the page itself. */
function locate(frames: readonly Frame[], ref: string): { frame: Frame; mark: string } | null {
  const [index, mark] = ref.includes(":") ? ref.split(":") : ["0", ref];
  const frame = frames[Number(index)];
  return frame && mark && /^e\d+$/.test(mark) ? { frame, mark } : null;
}

/** The element's own words and link, to refuse LinkedIn, Indeed and anything that sends. */
function describe(ref: string): { text: string; href: string } | null {
  const el = document.querySelector<HTMLElement>(`[data-ac-nav="${ref}"]`);
  if (!el) return null;
  return {
    text: (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 80),
    href: (el as HTMLAnchorElement).href ?? "",
  };
}

/** A job search that found nothing ("No results found", "0 jobs found"). */
export const NO_RESULTS =
  /\bno (matching )?(search )?(results|jobs|job openings|positions|openings|opportunities|vacancies) (were |was )?found\b|\b0 (results|jobs|positions|openings|opportunities) found\b|\bno (jobs|positions|openings|results) match(es|ed)? your (search|criteria|filters)\b|\byour search (returned|produced) no (results|jobs|matches)\b/i;

/**
 * A hosted careers site sends a removed posting's link to its job search, filtered by the
 * posting's id, which finds nothing ("No results found"). Before anything was clicked, on a page
 * the link redirected to, with no closed wording, no Apply, form or sign-in: the search's words,
 * when they still show after one more wait (a list still loading says it for a moment); else null.
 */
export async function emptySearchAfterRedirect(
  page: Pick<Page, "mainFrame">,
  info: NavPage,
  deps: Pick<Deps, "link" | "trace" | "stopped">,
): Promise<string | null> {
  if (!deps.link || pathOf(deps.link) === pathOf(info.url) || info.closed || info.form || info.login || info.apply.length)
    return null;
  const said = info.text.match(NO_RESULTS)?.[0];
  if (!said || deps.stopped()) return null;
  await new Promise((r) => setTimeout(r, DRAW_WAIT_MS));
  const again = (await readFrames(page).catch(() => null))?.info;
  const still = again && !again.form && !again.login && !again.apply.length ? (again.text.match(NO_RESULTS)?.[0] ?? null) : null;
  deps.trace.event(
    "navigate",
    still
      ? `The job's link redirected to a job search that found nothing ("${still}"): the posting was taken down`
      : `The job's link redirected to a job search that said "${said}", but not ${DRAW_WAIT_MS / 1000}s later: read as before`,
    { data: { link: deps.link, url: info.url, said, still } },
  );
  return still;
}

/** The page shows a box for your email and none for a password. */
async function asksEmailOnly(page: Page): Promise<boolean> {
  const main = page.mainFrame();
  const found = await Promise.all(
    [main, ...main.childFrames()].map((f) =>
      f
        .evaluate(() => {
          const boxes = [...document.querySelectorAll<HTMLInputElement>("input")].filter(
            (i) => i.getBoundingClientRect().width > 1 && !i.closest("header, footer, nav"),
          );
          const named = (i: HTMLInputElement) =>
            [i.type, i.name, i.id, i.autocomplete, i.placeholder, i.getAttribute("aria-label"), ...[...(i.labels ?? [])].map((l) => l.textContent)].join(" ");
          return !boxes.some((i) => i.type === "password") && boxes.some((i) => /e-?mail/i.test(named(i)));
        })
        .catch(() => false),
    ),
  );
  return found.some(Boolean);
}

/** The saved steps' name for a site's way to its form (one per site). */
export const WAY_LABEL = "Way to the application form (autopilot)";

interface Click {
  readonly host: string;
  readonly text: string;
  /** Clicked because it was this site's saved way. */
  readonly saved: boolean;
}

const hostOf = (url: string) => {
  try {
    return recipeHost(url);
  } catch {
    return "";
  }
};

/** Each site's saved way to its form: the texts clicked, in order (loaded once per site). */
function savedWays(client: ApplyClient) {
  const known = new Map<string, Promise<string[]>>();
  return (host: string): Promise<string[]> => {
    if (!host) return Promise.resolve([]);
    let way = known.get(host);
    if (!way) {
      way = client
        .recipes(host)
        .then((recipes) => {
          const found = recipes.find((r) => r.labelKey === labelKey(WAY_LABEL));
          return found && found.worked > found.failed
            ? found.steps.filter((s) => s.action === "pick").map((s) => s.value)
            : [];
        })
        .catch(() => []);
      known.set(host, way);
    }
    return way;
  };
}

/** The element worded like a saved step, not tried yet: its ref from the outline. */
export function savedRef(outline: string, saved: readonly string[], tried: ReadonlySet<string>): string {
  const lines = outline.split("\n").map((line) => line.split(" | "));
  for (const text of saved) {
    const wanted = text.trim().toLowerCase();
    if (tried.has(wanted)) continue;
    const line = lines.find((parts) => (parts[2] ?? "").trim().toLowerCase() === wanted);
    if (line?.[0]) return line[0];
  }
  return "";
}

/**
 * The clicks that reached the form are kept as each site's way there (the next job on that site
 * needs no Claude); a saved way that led nowhere counts against it, so a stale one stops being used.
 */
async function remember(outcome: NavOutcome, clicks: readonly Click[], deps: Deps): Promise<void> {
  const hosts = [...new Set(clicks.map((c) => c.host))].filter(Boolean);
  for (const host of hosts) {
    const mine = clicks.filter((c) => c.host === host);
    const ok = outcome.kind === "form";
    if (!ok && (outcome.kind !== "stuck" || !mine.some((c) => c.saved))) continue;
    await deps.client
      .recordRecipe({
        host,
        label: WAY_LABEL,
        steps: mine.map((c) => ({ action: "pick", value: c.text.slice(0, 300) })),
        ok,
        jobId: deps.jobId,
      })
      .catch(() => {});
  }
}

/**
 * A link held as broken by its tab's title alone ("404 Page not found") left only that title: a
 * removed posting couldn't be told from a page still drawing itself or a link that went elsewhere.
 * One event with where the tab ended and what the page says (events reach the recordings), then
 * the page's snapshot. Nothing here changes the hold.
 */
async function traceBrokenTitle(tabId: number, title: string, url: string, deps: Deps): Promise<void> {
  // Not cut short: one let go of before it connected would stay on the tab.
  const attached = await attach(tabId, deps).catch(() => null);
  try {
    const page = attached?.page ?? null;
    const text = page
      ? await atMost(
          page.evaluate(() => (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 400)),
          HELD_READ_MS,
        )
      : null;
    deps.trace.event("navigate", `Held as a broken link by its title "${title.slice(0, 80)}" on ${url.slice(0, 140)}`, {
      data: {
        url,
        link: deps.link ?? null,
        redirected: Boolean(deps.link) && pathOf(deps.link ?? "") !== pathOf(url),
        title,
        text: typeof text === "string" ? text : null,
      },
    });
    if (page) await deps.trace.snapshot(`broken link: ${title}`.slice(0, 200), heldSignInCapture(page));
  } finally {
    await attached?.browser.disconnect().catch(() => {});
  }
}

/**
 * A click-through link held as leading to a job board left only that reason: which board the
 * tab ended on, and whether its address carried the employer's own link (a ?url= redirect),
 * couldn't be told. One event with them; nothing here changes the hold.
 */
function traceBoardLanding(url: string, title: string, hop: number, deps: Deps): void {
  const at = new URL(url);
  const carried = at.searchParams.get("url");
  deps.trace.event("navigate", `Held at a job board: the tab ended on ${at.hostname} (${url.slice(0, 140)})`, {
    data: {
      url,
      link: deps.link ?? null,
      host: at.hostname,
      title: title.slice(0, 200),
      hop,
      carried: carried && URL.canParse(carried) ? carried : null,
    },
  });
}

/** Words Claude quotes in its reason ("The page says \"…\""). */
const QUOTED = /["“”«»]([^"“”«»]{3,200})["“”«»]/g;

/**
 * Claude called the posting closed, quoting the page, where plain code read no closed wording: a
 * notice inside a web component's shadow root, or below the top of the page, which the reader
 * leaves out. A quote that is known closed wording and that the page itself shows (any frame read,
 * its whole text and open shadow roots) is the page's own words; else null. One event either way.
 */
export async function closedQuoteOnPage(
  page: Pick<Page, "mainFrame">,
  url: string,
  why: string,
  trace: Pick<TraceRecorder, "event">,
): Promise<string | null> {
  const quotes = [...why.matchAll(QUOTED)]
    .map((m) => m[1]!.trim().replace(/[.!]+$/, ""))
    .filter((q) => [CLOSED, MISSING, CLOSED_ELSEWHERE, SOUGHT_GONE, PAGE_GONE].some((p) => p.test(q)) ||
      // The same wording with a typographic apostrophe ("can’t"): findQuotesOnPage reads both alike.
      [CLOSED, MISSING].some((p) => p.test(q.replace(/[‘’]/g, "'"))) ||
      // Not taking applications "currently" (CLOSED spells it without): tried after all of those.
      NOT_ACCEPTING.test(q.replace(/[‘’]/g, "'")));
  if (!quotes.length) return null;
  const main = page.mainFrame();
  const frames = [main, ...main.childFrames()].slice(0, 6);
  for (const [frame, i] of frames.map((f, n) => [f, n] as const)) {
    const found = (await atMost(frame.evaluate(findQuotesOnPage, quotes), HELD_READ_MS))?.[0];
    if (!found) continue;
    trace.event(
      "navigate",
      `Claude called it closed quoting "${found.quote}", which the page shows (${found.shadow ? "inside a web component's shadow root" : `${found.at} characters into its text`}): expired in the page's own words`,
      { data: { url, quote: found.quote, frame: i, shadow: found.shadow, at: found.at } },
    );
    return found.quote;
  }
  trace.event("navigate", `Claude called it closed quoting ${quotes.map((q) => `"${q}"`).join(", ")}, which no frame's text shows: held`, {
    data: { url, quotes, frames: frames.length },
  });
  return null;
}

export async function findForm(startTabId: number, deps: Deps): Promise<NavOutcome> {
  const clicks: Click[] = [];
  const seen = { elsewhere: false };
  const outcome = await walk(startTabId, deps, clicks, savedWays(deps.client), seen);
  await remember(outcome, clicks, deps);
  return seen.elsewhere && outcome.kind !== "form" ? { ...outcome, elsewhere: true } : outcome;
}

/**
 * A known system's posting (checkOnly) whose link, before anything was clicked, redirected to a
 * page with no form, no Apply, no sign-in, no embedded form and no closed wording (the company's
 * home page with the posting's id left in its query): nothing there for its run to fill.
 */
export function emptyAfterRedirect(info: NavPage, deps: Pick<Deps, "checkOnly" | "link">, hop: number): boolean {
  return (
    deps.checkOnly === true &&
    hop === 0 &&
    deps.link !== undefined &&
    pathOf(deps.link) !== pathOf(info.url) &&
    !info.form &&
    !info.closed &&
    !info.login &&
    info.apply.length === 0 &&
    info.embeds.length === 0
  );
}

async function walk(
  startTabId: number,
  deps: Deps,
  clicks: Click[],
  waysFor: (host: string) => Promise<string[]>,
  seen: { elsewhere: boolean } = { elsewhere: false },
): Promise<NavOutcome> {
  let tabId = startTabId;
  const history: string[] = [];
  const triedTexts = new Set<string>();
  /** Each text clicked, with the pages (pathOf) it was clicked on. */
  const clickedOn = new Map<string, Set<string>>();
  /** The last click changed nothing. */
  let nothingHappened = false;
  let clickedAt = new Date();
  let drawing = 0;
  /** The page's fingerprint at each read that showed a security check. */
  const securityReads: string[] = [];
  /** Pages (pathOf) watched for still drawing after Claude was stuck on them. */
  const watched = new Set<string>();
  /** Pages (pathOf) whose makeup was traced when nothing on them read as clickable. */
  const madeUp = new Set<string>();
  /** Times the server's error page was loaded again. */
  let serverReloads = 0;
  /** The server's error page that was still there after the last load again. */
  let serverStayed: string | null = null;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (deps.stopped()) return { kind: "stuck", tabId, url: "", reason: "You stopped it" };
    await waitForTabSettled(tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.url ?? "";
    if (!tab) return { kind: "stuck", tabId, url, reason: "The tab was closed" };
    if (notOurs(url)) {
      traceBoardLanding(url, tab.title ?? "", hop, deps);
      return { kind: "stuck", tabId, url, reason: "It leads to LinkedIn or a job board: not opened automatically" };
    }
    if (BROKEN.test(url) || BROKEN_TITLE.test(tab.title ?? "")) {
      if (!BROKEN.test(url)) await atMost(traceBrokenTitle(tabId, tab.title ?? "", url, deps), HELD_SNAPSHOT_MS);
      return {
        kind: "closed",
        tabId,
        url,
        reason: `The link is broken (${(tab.title ?? url).slice(0, 80)})`,
        ...(BROKEN.test(url) ? { unreachable: true } : {}),
      };
    }
    const { browser, page } = await attach(tabId, deps);
    try {
      if (!page) return { kind: "stuck", tabId, url, reason: "No page in the tab" };
      const all = await readAll(page);
      const { frames } = all;
      const info = deps.anyForm && !all.info.form && !all.info.login && (all.info.fields ?? 0) > 0 ? { ...all.info, form: true } : all.info;
      // The job's link went elsewhere before anything was clicked (Atlassian's closed iCIMS
      // posting lands on its all-jobs list): Claude is told, so a general list reads as closed.
      if (hop === 0 && deps.link && pathOf(deps.link) !== pathOf(info.url))
        history.push(`the job's link ${deps.link.slice(0, 150)} redirected to this page`);
      deps.trace.event("navigate", `On ${info.url.slice(0, 140)}: ${summary(info)}`, {
        data: { url: info.url, closed: info.closed, form: info.form, login: info.login, apply: info.apply.slice(0, 3) },
      });
      // A dead link shows the browser's error page; the tab still reports the address asked for.
      if (BROKEN.test(info.url) || BROKEN_CODE.test(info.text.slice(0, 600))) {
        const offline = OFFLINE.test(info.text.slice(0, 600));
        return {
          kind: offline ? "stuck" : "closed",
          tabId,
          url,
          reason: `${offline ? "No internet connection" : "The link is broken"} (${info.text.match(BROKEN_CODE)?.[0] ?? info.title.slice(0, 80)})`,
          unreachable: true,
        };
      }
      // The server's error page: loaded again (its address, never a form sent again) after a wait.
      // Still there after the last try: on as before.
      const serverError = serverErrorOf(info);
      if (serverError && serverReloads < SERVER_ERROR_TRIES && !deps.stopped()) {
        serverReloads++;
        const wait = SERVER_ERROR_WAIT_MS * serverReloads;
        deps.trace.event(
          "navigate",
          `The site answered with its error page ("${serverError}"): loading it again in ${wait / 1000}s (${serverReloads} of ${SERVER_ERROR_TRIES})`,
          { data: { url: info.url, title: info.title, error: serverError, reload: serverReloads } },
        );
        history.push(`the site showed its error page "${serverError}", so the page was loaded again`);
        await new Promise((r) => setTimeout(r, wait));
        await chrome.tabs.update(tabId, { url: info.url });
        hop--;
        continue;
      }
      if (serverError && serverReloads === SERVER_ERROR_TRIES) {
        serverReloads++;
        serverStayed = serverError;
        // What tells a site down for everyone from one that turns only this browser away.
        const facts = await serverErrorFacts(page, info.url).catch(() => null);
        deps.trace.event("navigate", `Still the site's error page ("${serverError}") after ${SERVER_ERROR_TRIES} loads again`, {
          data: { url: info.url, title: info.title, error: serverError, ...(facts ? { facts } : {}) },
        });
      }
      if (hop === 0 && deps.link && endedOnHomePage(deps.link, info.url))
        return { kind: "closed", tabId, url: info.url, reason: "The job's link ends on the company's home page: the posting is gone" };
      // Its only fields are the posting's own boxes (email the job to someone, job alerts) and an
      // Apply isn't tried yet: that's clicked first. Once every Apply was tried, it's the form as before.
      const behindApply =
        info.form &&
        info.widgetsOnly === true &&
        !info.login &&
        hop < MAX_HOPS &&
        info.apply.some((a) => !triedTexts.has(a.text.toLowerCase()));
      if (behindApply)
        deps.trace.event("navigate", "Its fields are the posting's own boxes (sending the job, job alerts), not the application: Apply first", {
          data: { url: info.url, fields: info.fields, apply: info.apply.slice(0, 3) },
        });
      if (info.form && !behindApply) return { kind: "form", tabId, url: info.url };
      if (info.closed)
        return { kind: "closed", tabId, url: info.url, reason: `${PAGE_SAYS} "${info.closed}"` };
      // No closed wording, but the job's link sent you to a job search that found nothing.
      const emptySearch = hop === 0 ? await emptySearchAfterRedirect(page, info, deps) : null;
      if (emptySearch)
        return { kind: "closed", tabId, url: info.url, reason: `${PAGE_SAYS} "${emptySearch}" on the job search the job's link redirected to` };
      // A known system's posting, open: its run finds the form itself. Unless its link redirected to
      // a page with nothing on it: looked at from here like any job's page (Claude: closed, the way
      // on, or the form), never handed to the run as the form.
      if (!seen.elsewhere && emptyAfterRedirect(info, deps, hop)) {
        seen.elsewhere = true;
        deps.trace.event(
          "navigate",
          `The posting's link redirected to ${info.url.slice(0, 140)}, which shows no form, no Apply and no sign-in: looked at like any job's page, not handed to the run`,
          { data: { link: deps.link, url: info.url } },
        );
      }
      if (deps.checkOnly && !seen.elsewhere && !applyBeforeRun(info, deps, hop)) return { kind: "form", tabId, url: info.url };
      // With an Apply button not tried yet, an email box is the header's sign-in or job alerts (Cisco), not in the way.
      const applyFirst =
        !info.login && info.apply.length > 0 && (nothingHappened || info.apply.some((a) => !triedTexts.has(a.text.toLowerCase())));
      const wall = applyFirst ? undefined : await deps.passWall?.(page, clickedAt);
      if (wall?.kind === "held" && accountInForm(info, wall.reason)) {
        deps.trace.event(
          "navigate",
          `The account is made on the application form itself (${info.fields} fields, "${info.apply[0]?.text}"): its email and password are typed, the form's run fills the rest`,
          { data: { url: info.url, reason: wall.reason, fields: info.fields, apply: info.apply.slice(0, 3) } },
        );
        return { kind: "form", tabId, url: info.url };
      }
      if (wall?.kind === "held") {
        // Kept before the tab is let go: the only record of what the sign-in showed.
        await atMost(deps.trace.snapshot(`sign-in held: ${wall.reason}`.slice(0, 200), heldSignInCapture(page)), HELD_SNAPSHOT_MS);
        if (NO_SIGNUP.test(wall.reason)) await atMost(traceSignupHints(page, deps.trace), HELD_SNAPSHOT_MS);
        return { kind: "login", tabId, url: info.url, reason: wall.reason };
      }
      if (wall?.kind === "passed") {
        history.push("got past the site's sign-in");
        // It may put you back on the job's page: Apply again.
        triedTexts.clear();
        continue;
      }
      if (info.login)
        return { kind: "login", tabId, url: info.url, reason: "The site asks you to sign in or create an account" };
      const checking = SECURITY_CHECK.test(`${info.title} ${info.text}`) || SECURITY_CHECK.test(info.text);
      if (checking || ((isWorkdayApply(info.url) || WORKDAY_LOGIN.test(info.url)) && !info.apply.length)) {
        if (checking) securityReads.push(info.fingerprint);
        if (drawing++ < DRAW_TRIES) {
          hop--;
          await new Promise((r) => setTimeout(r, DRAW_WAIT_MS));
          continue;
        }
        if (checking) {
          // Kept before the tab is let go: nothing else tells a check for robots from a page still drawing.
          await atMost(traceSecurityCheck(page, info, securityReads, deps.trace), HELD_SNAPSHOT_MS);
          return { kind: "login", tabId, url: info.url, reason: "The site shows a security check (a captcha)" };
        }
      }
      if (hop === MAX_HOPS) break;

      // This site's saved way first, then the best Apply button not tried yet, then Claude.
      const host = hostOf(info.url);
      const known = savedRef(info.outline, await waysFor(host), triedTexts);
      let ref = known || (info.apply.find((a) => !triedTexts.has(a.text.toLowerCase()))?.ref ?? "");
      let by = known ? "this site's saved way" : "plain code";
      // Nothing to click, but the form is embedded from another site (Greenhouse's frame on
      // Avathon's page), which can't be read here: open the frame's own address instead.
      const embed = ref ? undefined : info.embeds.find((e) => !triedTexts.has(e));
      if (embed) {
        triedTexts.add(embed);
        await chrome.tabs.update(tabId, { url: embed });
        history.push(`opened the embedded application form ${embed.slice(0, 150)}`);
        deps.trace.event("navigate", `The form is embedded from ${hostOf(embed)}: opened it (${embed.slice(0, 150)})`, {
          data: { embed },
        });
        continue;
      }
      if (!ref) {
        const shot = await page.screenshot({ type: "jpeg", quality: SHOT_QUALITY, encoding: "base64" });
        const answer = await deps.client
          .navigate(deps.jobId, {
            url: info.url,
            title: info.title,
            outline: info.outline,
            text: info.text,
            history,
            screenshot: { data: String(shot), mediaType: "image/jpeg" },
            ...(deps.forJob?.title ? { forJob: deps.forJob } : {}),
          })
          .catch((error: unknown) => ({ action: "stuck" as const, ref: "", why: errorText(error), cost: 0, spent: 0 }));
        // Nothing read as clickable, yet Claude sees something to click or is stuck: what the
        // page is made of is kept (once per page), so the cause shows next time.
        if (!info.outline && (answer.action === "click" || answer.action === "stuck") && !madeUp.has(pathOf(info.url))) {
          madeUp.add(pathOf(info.url));
          await atMost(traceNothingClickable(page, info.url, answer, deps.trace), HELD_SNAPSHOT_MS);
        }
        if (answer.action === "form") return { kind: "form", tabId, url: info.url };
        // Only an email to start with, no password: the form's first page, and its code comes after (Oracle).
        // Unless the Apply already clicked still shows: the email box is then a sign-in its Apply
        // drew over the job's page, whose run would take that Apply for Submit. Claude's answer stands.
        if (answer.action === "login" && !info.login && (await asksEmailOnly(page))) {
          const clicked = info.apply.find((a) => triedTexts.has(a.text.toLowerCase()));
          if (!clicked) return { kind: "form", tabId, url: info.url };
          deps.trace.event(
            "navigate",
            `Only an email is asked, but "${clicked.text}", already clicked, still shows: a sign-in over the job's page, not the form's first page`,
            { data: { url: info.url, apply: clicked.text, why: answer.why } },
          );
        }
        // Unattended: the sign-in it opens is got past like any other (passWall, next page).
        const toSignIn = answer.action === "login" && answer.ref !== "" && deps.passWall !== undefined;
        // Claude is stuck, but this page's Apply was never clicked: only the same words, on another
        // page (a careers list's "Apply now" opened this posting, which has its own). Clicked once here.
        const here = pathOf(info.url);
        const retry =
          answer.action === "stuck"
            ? info.apply.find((a) => {
                const pages = clickedOn.get(a.text.toLowerCase());
                return pages !== undefined && !pages.has(here);
              })
            : undefined;
        // Once per page, even when it turns out it can't be clicked.
        if (retry) clickedOn.get(retry.text.toLowerCase())?.add(here);
        const again = retry?.ref ?? "";
        if (answer.action !== "click" && !toSignIn && !again) {
          // Nothing to click yet: the page may still be drawing. Read again once it changed.
          if (answer.action === "stuck" && !info.apply.length && !watched.has(here) && watched.size < LOADING_PAGES) {
            watched.add(here);
            const waited = await changedAfter(page, info.fingerprint, deps.stopped);
            deps.trace.event(
              "navigate",
              waited === null
                ? `Claude was stuck on a page with nothing to click; it stayed the same for ${(LOADING_TRIES * DRAW_WAIT_MS) / 1000}s`
                : `Claude was stuck on a page with nothing to click; it changed after ${waited / 1000}s, so it's read again`,
              { data: { url: info.url, changedAfterMs: waited } },
            );
            if (waited !== null) {
              history.push(`the page was still loading: it changed after ${waited / 1000}s`);
              hop--;
              continue;
            }
          }
          // Kept before the tab is let go: nothing else shows what Claude was stuck on (a blank
          // page, a spinner, a notice), so a slow page can be told from a removed posting.
          if (answer.action === "stuck")
            await atMost(
              Promise.resolve().then(() =>
                deps.trace.snapshot(`Claude stuck: ${answer.why}`.slice(0, 200), heldSignInCapture(page)),
              ),
              HELD_SNAPSHOT_MS,
            );
          // Claude's sign-in answer with nothing to click (a job board's own "Log in to apply"): kept
          // the same way, since nothing else showed the page it was held on. The hold is unchanged.
          if (answer.action !== "stuck" && answer.action !== "closed")
            await atMost(
              Promise.resolve().then(() =>
                deps.trace.snapshot(`Claude: sign-in held: ${answer.why}`.slice(0, 200), heldSignInCapture(page)),
              ),
              HELD_SNAPSHOT_MS,
            );
          // Stuck or "closed" because the site says it's down for now: held as a site that couldn't
          // be reached, so it's tried again a day later instead of waiting for a person.
          const down =
            answer.action === "stuck" || answer.action === "closed"
              ? `${info.title} · ${info.text} · ${answer.why}`.match(SITE_DOWN)?.[0]
              : undefined;
          if (down) {
            deps.trace.event("navigate", `The site says it's down for now ("${down}"): held to be tried again a day later`, {
              data: { url: info.url, down, action: answer.action },
            });
            return { kind: "stuck", tabId, url: info.url, reason: `${SITE_DOWN_HELD} ("${down}"). Claude: ${answer.why}` };
          }
          // Closed in words plain code didn't read (a web component's shadow root, below the top):
          // the page's own words when the page shows Claude's quote.
          const quoted =
            answer.action === "closed" ? await closedQuoteOnPage(page, info.url, answer.why, deps.trace) : null;
          if (quoted) return { kind: "closed", tabId, url: info.url, reason: `${PAGE_SAYS} "${quoted}"` };
          // Held on Claude's word alone: what the page listed and its snapshot are kept (nothing else
          // shows whether this job was on a list the link redirected to). The hold is unchanged.
          if (answer.action === "closed") {
            const redirected = clicks.length === 0 && history.some((h) => h.startsWith("the job's link ") && h.endsWith(" redirected to this page"));
            const facts = closedPageFacts(info, deps.forJob, redirected);
            const listed =
              facts.title === null
                ? "no job title to look for"
                : `"${facts.title}" in ${facts.matching.length} of them${!facts.matching.length && facts.titleInText ? " (only in its text)" : ""}`;
            deps.trace.event(
              "navigate",
              `Claude called it closed in words the page doesn't show${redirected ? ", on the page the job's link redirected to" : ""}: ${facts.clickables} clickable elements, ${facts.textLength} characters of text, ${listed}`.slice(0, 600),
              { data: { ...facts, why: answer.why } },
            );
            await atMost(
              Promise.resolve().then(() =>
                deps.trace.snapshot(`Claude closed: ${answer.why}`.slice(0, 200), heldSignInCapture(page)),
              ),
              HELD_SNAPSHOT_MS,
            );
          }
          // Still the server's error page after every load again: Claude's answer as before, with
          // the page's words, so the run holds it as a site that couldn't be reached.
          if (serverStayed && serverErrorOf(info))
            return { kind: answer.action, tabId, url: info.url, reason: `Claude: ${answer.why}`, serverError: serverStayed };
          return { kind: answer.action, tabId, url: info.url, reason: `Claude: ${answer.why}` };
        }
        ref = again || answer.ref;
        by = again
          ? "plain code: its words were clicked on another page only"
          : toSignIn
            ? `Claude, to sign in (${answer.why})`
            : `Claude (${answer.why})`;
      }
      const at = locate(frames, ref);
      const target = at ? await at.frame.evaluate(describe, at.mark).catch(() => null) : null;
      if (!at || !target || NEVER.test(`${target.text} ${target.href.split(/[?#]/)[0]}`)) {
        history.push(`${ref} can't be clicked (${target ? `"${target.text}" isn't allowed` : "not on the page"})`);
        continue;
      }
      triedTexts.add(target.text.toLowerCase());
      clickedOn.set(target.text.toLowerCase(), (clickedOn.get(target.text.toLowerCase()) ?? new Set<string>()).add(pathOf(info.url)));
      clicks.push({ host, text: target.text, saved: Boolean(known) && ref === known });
      const before = await allTabIds();
      clickedAt = new Date();
      // What the element and the page were like, kept in case the click changes nothing.
      const factsBefore = await atMost(Promise.resolve().then(() => at.frame.evaluate(clickFacts, at.mark, "before" as const)), HELD_READ_MS);
      await at.frame.click(`[data-ac-nav="${at.mark}"]`).catch(() =>
        at.frame.evaluate(
          (m) => document.querySelector<HTMLElement>(`[data-ac-nav="${m}"]`)?.click(),
          at.mark,
        ),
      );
      await new Promise((r) => setTimeout(r, CLICK_SETTLE_MS));
      const opened = await openedBy(tabId, before);
      let result: string;
      if (opened?.id !== undefined) {
        tabId = opened.id;
        await chrome.tabs.update(tabId, { active: true });
        result = `opened a new tab (${(opened.pendingUrl ?? opened.url ?? "").slice(0, 120)})`;
      } else {
        const after = await readAll(page).then((r) => r.info).catch(() => null);
        result = !after
          ? "the page moved on"
          : after.fingerprint === info.fingerprint
            ? "nothing changed"
            : `now on ${after.url.slice(0, 120)}`;
      }
      nothingHappened = result === "nothing changed";
      // Its click did nothing (a banner over it, a script that didn't load): a link still says where it goes.
      const [link] = target.href.split("#");
      if (nothingHappened && /^https?:/.test(link ?? "") && link !== info.url.split("#")[0]) {
        await chrome.tabs.update(tabId, { url: link });
        await new Promise((r) => setTimeout(r, CLICK_SETTLE_MS));
        nothingHappened = false;
        result = `nothing changed, so its link was opened: ${link?.slice(0, 120)}`;
      }
      history.push(`clicked ${ref} "${target.text}" (by ${by.slice(0, 80)}) → ${result}`);
      deps.trace.event("navigate", `Clicked "${target.text}" (${by.slice(0, 120)}) → ${result}`, {
        data: { ref, text: target.text, href: target.href, by, result },
      });
      // Changed nothing and no link to open: what tells a page not ready yet from a dialog the
      // fingerprint missed or a site that did nothing. Only recorded; what follows is unchanged.
      if (nothingHappened && factsBefore) {
        const factsAfter = await atMost(Promise.resolve().then(() => at.frame.evaluate(clickFacts, at.mark, "after" as const)), HELD_READ_MS);
        if (factsAfter)
          deps.trace.event("navigate", `"${target.text}" changed nothing: ${clickFactsLine(factsBefore, factsAfter)}`, {
            data: { url: info.url, text: target.text, before: factsBefore, after: factsAfter },
          });
      }
    } finally {
      await browser.disconnect().catch(() => {});
    }
  }
  return {
    kind: "stuck",
    tabId,
    url: (await chrome.tabs.get(tabId).catch(() => null))?.url ?? "",
    reason: `No form after ${MAX_HOPS} clicks: ${history.slice(-2).join("; ")}`,
  };
}

/**
 * A known system's posting on the company's own page, its form not on show (in a closed
 * "Application" tab, or a frame its Apply loads): a run that fills the page as it is would find
 * no field and no Submit there. So its Apply is clicked once first, only on the posting's page as
 * linked (never a page it redirected to, whose Apply may be another job's), and never past a sign-in.
 */
export function applyBeforeRun(
  info: NavPage,
  deps: Pick<Deps, "checkOnly" | "openApply" | "link">,
  hop: number,
): boolean {
  return (
    deps.checkOnly === true &&
    deps.openApply === true &&
    hop === 0 &&
    !info.form &&
    !info.closed &&
    !info.login &&
    info.apply.length > 0 &&
    deps.link !== undefined &&
    pathOf(deps.link) === pathOf(info.url)
  );
}

function summary(info: NavPage): string {
  if (info.form) return "the form is here";
  if (info.closed) return `looks closed ("${info.closed}")`;
  if (info.login) return "a sign-in is in the way";
  return info.apply.length
    ? `Apply buttons: ${info.apply.slice(0, 3).map((a) => `"${a.text}"`).join(", ")}`
    : "no Apply button found";
}
