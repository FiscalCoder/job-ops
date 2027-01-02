import type {
  ConsoleMessage,
  Frame,
  HTTPRequest,
  HTTPResponse,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { captureDom, MAX_DOM_CHARS } from "../trace/dom";
import type { Capture, TraceRecorder } from "../trace/recorder";
import type { RunEvent, Step } from "./supervisor";
import { type FormDriver, within } from "./trusted";

/**
 * What a supervised run adds to the trace besides its steps: the page's navigations, console
 * errors and failed requests, and snapshots (form DOM + screenshot) at the moments that matter.
 */

/** Per run, so a noisy page can't flood the trace. */
const MAX_PAGE_EVENTS = 60;
const IGNORED_TYPES = new Set(["image", "font", "media", "stylesheet", "ping"]);
const API_TYPES = new Set(["xhr", "fetch", "document"]);

/** Address without query or fragment (they can carry tokens). */
export function plainUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.slice(0, 200);
  }
}

const REFUSAL_WAIT_MS = 5_000;
/** Why the site's own server refused what was sent, without what was sent: no emails, numbers or tokens. */
export function refusalText(body: string): string {
  return body
    .replace(/<(script|style)\b[\s\S]*?<\/\1>|<[^>]+>/gi, " ")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\b[\w-]{32,}\b/g, "[token]")
    .replace(/\+?\d[\d\s()-]{5,}\d/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}
/** The names of what was sent, never the values. */
function sentNames(body: string | undefined): string[] {
  try {
    return Object.keys(JSON.parse(body ?? "") as object).slice(0, 40);
  } catch {
    return [];
  }
}
const siteOf = (url: string): string => {
  try {
    return new URL(url).hostname.split(".").slice(-2).join(".");
  } catch {
    return "";
  }
};

/** Listens to the page for the run's trace; returns a function that stops listening. */
export function watchPage(page: Page, recorder: TraceRecorder): () => void {
  let count = 0;
  const pageEvent = (kind: string, message: string, data: unknown) => {
    if (count >= MAX_PAGE_EVENTS) return;
    count += 1;
    recorder.event(kind, message, { source: "page", data });
    if (count === MAX_PAGE_EVENTS)
      recorder.event(
        "trace-problem",
        `Page events capped at ${MAX_PAGE_EVENTS} for this run`,
      );
  };
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame())
      recorder.event("navigation", `Page is now ${plainUrl(frame.url())}`, {
        source: "page",
      });
  };
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() !== "error") return;
    pageEvent("console-error", message.text().slice(0, 500), {
      at: plainUrl(message.location().url ?? ""),
    });
  };
  const onRequestFailed = (request: HTTPRequest) => {
    const reason = request.failure()?.errorText ?? "failed";
    if (
      IGNORED_TYPES.has(request.resourceType()) ||
      reason === "net::ERR_ABORTED"
    )
      return;
    pageEvent(
      "request-failed",
      `${request.method()} ${plainUrl(request.url())}: ${reason}`,
      {
        type: request.resourceType(),
      },
    );
  };
  const onResponse = (response: HTTPResponse) => {
    const request = response.request();
    if (response.status() < 400 || !API_TYPES.has(request.resourceType()))
      return;
    const line = `${request.method()} ${plainUrl(response.url())} → ${response.status()}`;
    const data = { status: response.status(), type: request.resourceType() };
    // A save the application's own site refused (Oracle's education entries, 400): its words say why.
    if (request.method() === "GET" || response.status() >= 500 || siteOf(response.url()) !== siteOf(page.url()))
      return pageEvent("http-error", line, data);
    void within(() => response.text(), REFUSAL_WAIT_MS)
      .catch(() => "")
      .then((body) => {
        const said = refusalText(body);
        pageEvent("http-error", said ? `${line}: ${said}` : line, { ...data, sent: sentNames(request.postData()) });
      });
  };
  // "Page is now" is also said for a change of the page's history alone (pushState): a new
  // document (a reload, whose fields start again empty and lose an attached file) is said apart.
  const onLoaded = () => {
    recorder.event(
      "page-loaded",
      `Page loaded anew: ${plainUrl(page.url())} (a new document; what was typed or attached before is gone)`,
      { source: "page" },
    );
  };
  page.on("framenavigated", onNavigated);
  page.on("domcontentloaded", onLoaded);
  page.on("console", onConsole);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  return () => {
    page.off("domcontentloaded", onLoaded);
    page.off("framenavigated", onNavigated);
    page.off("console", onConsole);
    page.off("requestfailed", onRequestFailed);
    page.off("response", onResponse);
  };
}

/** Form DOM (from the driver's frame when there is one) plus a JPEG of the tab. */
export function pageCapture(page: Page, driver: FormDriver | null) {
  return async (): Promise<Capture> => {
    const dom = await (driver
      ? driver.dom()
      : page.mainFrame().evaluate(captureDom, MAX_DOM_CHARS)
    ).catch(() => null);
    const screenshot = await page
      .screenshot({ type: "jpeg", quality: 55, encoding: "base64" })
      .catch(() => null);
    return {
      html: dom?.html ?? null,
      url: dom?.url ?? page.url(),
      screenshot: typeof screenshot === "string" ? screenshot : null,
    };
  };
}

const VERB: Partial<Record<RunEvent["type"], string>> = {
  approve: "approved",
  "approve-remaining-auto": "approved all remaining automatic steps from",
  edit: "edited",
  skip: "skipped",
  "i-did-it": "filled it yourself on",
  "let-claude": "asked Claude to work",
  pause: "paused at",
  resume: "resumed at",
  abort: "stopped the run at",
};

/** Your decisions from the side panel, as trace events (null for internal events). */
export function decisionEvent(
  event: RunEvent,
  step: Step | undefined,
): { message: string; data: unknown; stepSeq?: number } | null {
  const verb = VERB[event.type];
  if (!verb) return null;
  const where = step ? `step ${step.seq} (${step.entry.label})` : "review";
  return {
    message: `You ${verb} ${where}`,
    // What the plan proposed, so the Progress page can tell a real change from a re-confirm.
    data: step
      ? {
          ...event,
          planned: step.value,
          actionClass: step.entry.actionClass,
          source: step.entry.source,
        }
      : event,
    ...(step ? { stepSeq: step.seq } : {}),
  };
}
